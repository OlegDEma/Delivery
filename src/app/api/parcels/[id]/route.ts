import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import type { ParcelStatus } from '@/generated/prisma/enums';
import type { Prisma } from '@/generated/prisma/client';
import { calculateParcelCost } from '@/lib/utils/pricing';
import { INSURANCE_AUTO_THRESHOLD_EUR } from '@/lib/constants/insurance';
import { placeVolumetricWeight, roundWeight } from '@/lib/utils/volumetric';
import { requireRole, requireStaff } from '@/lib/auth/guards';
import { ADMIN_ROLES } from '@/lib/constants/roles';
import { parseBody, updateParcelSchema } from '@/lib/validators';
import { buildPricingInput } from '@/lib/utils/pricing-input';
import { toEur } from '@/lib/utils/currency';
import { logger } from '@/lib/logger';
import { writeAuditLog } from '@/lib/audit';
import { isAllowedTransition, isTerminal } from '@/lib/parcels/status-transitions';
import { isUuid } from '@/lib/validators/common';
import { generatePlaceITN, withPlacesCount } from '@/lib/utils/itn';
import { canEditParcelData, canEditParcelParties, editLockReason } from '@/lib/parcels/edit-lock';
import { snapshotParcelParties } from '@/lib/parcels/party-snapshot';
import { isPickupPointPricing, isAddressDeliveryPricing } from '@/lib/utils/pricing-flags';
import { isNoTripForCountry } from '@/lib/parcels/nearest-trip';
import { ensureJourneyNumbersForTrip } from '@/lib/services/journey-numbering';
import { purgeParcelPhotos, PHOTO_PURGE_STATUSES } from '@/lib/services/parcel-photos';
import { declaredCurrencyFor } from '@/lib/constants/declared-currency';
import { isValidNpTtn } from '@/lib/parcels/ttn-reminder';
import { lockIfTripCompleted, isTripJourneyCompleted } from '@/lib/trips/completed-lock';
import { autoAdvanceTrips } from '@/lib/services/trip-status';

// GET /api/parcels/[id]
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });
  // ТЗ docx 27.11.26: статуси рейсів/поїздок (і каскад на посилки) — автоматично за розкладом.
  await autoAdvanceTrips();

  // ТЗ docx 11.10.26: номер посилки в поїздці (001…N) — добираємо перед показом.
  // ТЗ docx 12.10.26: і для «Створеної» — номер з моменту прив'язки до рейсу.
  const tripRef = await prisma.parcel.findUnique({ where: { id }, select: { tripId: true, journeyNumber: true } });
  if (tripRef?.tripId && tripRef.journeyNumber == null) {
    await ensureJourneyNumbersForTrip(tripRef.tripId);
  }

  const parcel = await prisma.parcel.findFirst({
    where: { id, deletedAt: null },
    include: {
      sender: {
        include: { addresses: { orderBy: { usageCount: 'desc' } } },
      },
      senderAddress: true,
      receiver: {
        include: { addresses: { orderBy: { usageCount: 'desc' } } },
      },
      receiverAddress: true,
      places: { orderBy: { placeNumber: 'asc' } },
      statusHistory: {
        orderBy: { changedAt: 'desc' },
        include: { changedBy: { select: { fullName: true } } },
      },
      // ТЗ docx 03.11.26 (п.3): статус рейсу — завершений рейс блокує всі зміни посилки.
      trip: {
        select: {
          id: true, departureDate: true, arrivalDate: true, country: true, direction: true, status: true,
          // ТЗ docx 27.11.26: блокування — за завершенням ПОЇЗДКИ (див. journeyLocked нижче).
          journey: {
            select: {
              status: true, country: true, departureDate: true, endDate: true, euReturnDate: true,
              trips: { select: { direction: true, country: true, departureDate: true, arrivalDate: true } },
            },
          },
        },
      },
      assignedCourier: { select: { id: true, fullName: true } },
      createdBy: { select: { fullName: true, role: true } },
      collectionPoint: {
        select: {
          id: true,
          name: true,
          country: true,
          city: true,
          address: true,
          postalCode: true,
          contactPhone: true,
          workingHours: true,
          workingDays: true,
        },
      },
      collectedBy: { select: { id: true, fullName: true } },
    },
  });

  if (!parcel) {
    return NextResponse.json({ error: 'Посилку не знайдено' }, { status: 404 });
  }

  // Pull audit-log rows that target this parcel. These capture operations
  // that aren't reflected in statusHistory (e.g. manual cost overrides,
  // deletions, un-deletions, PII edits) and round out the "journal" view.
  const auditEntries = await prisma.auditLog.findMany({
    where: { subjectType: 'parcel', subjectId: id },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });

  // Resolve actor names in one round-trip instead of joining per-row.
  const actorIds = Array.from(
    new Set(auditEntries.map((a) => a.actorId).filter((x): x is string => !!x))
  );
  const actors = actorIds.length
    ? await prisma.profile.findMany({
        where: { id: { in: actorIds } },
        select: { id: true, fullName: true },
      })
    : [];
  const actorMap = new Map(actors.map((a) => [a.id, a.fullName]));

  // ТЗ docx 04.10.26: попередження «Повідомте оператора…» — лише коли рейсу до
  // країни справді немає (а не просто посилка ще не прив'язана).
  const noTripForCountry = !parcel.tripId && await isNoTripForCountry(
    parcel.direction,
    parcel.senderAddress?.country ?? parcel.sender?.country,
    parcel.receiverAddress?.country ?? parcel.receiver?.country,
  );

  // ТЗ docx 08.10.26: поріг автострахування задається в Тарифах. Картка «Деталі»
  // блокує чекбокс «Страхування» за цим порогом — беремо його з того самого тарифу,
  // яким PATCH перераховує вартість (країна: рейс → пункт збору → адреса сторони).
  const tripCountryIfEu = parcel.trip?.country && parcel.trip.country !== 'UA' ? parcel.trip.country : null;
  const pricingCountry = parcel.direction === 'eu_to_ua'
    ? (tripCountryIfEu || parcel.collectionPoint?.country || parcel.senderAddress?.country)
    : (tripCountryIfEu || parcel.receiverAddress?.country);
  const pricingForThreshold = pricingCountry && pricingCountry !== 'UA'
    ? await prisma.pricingConfig.findFirst({
        where: { direction: parcel.direction, country: pricingCountry, isActive: true },
        orderBy: { createdAt: 'desc' },
        select: { insuranceThreshold: true },
      })
    : null;
  const insuranceThresholdEur = pricingForThreshold ? Number(pricingForThreshold.insuranceThreshold) : null;

  // ТЗ docx 27.11.26: поїздку завершено — зміни заблоковано (для всіх, крім Суперадміна;
  // сторінка ховає кнопки, сервер теж відмовить).
  const journeyCompleted = isTripJourneyCompleted(parcel.trip);
  return NextResponse.json({
    ...parcel,
    journeyCompleted,
    journeyLocked: journeyCompleted && guard.user.role !== 'super_admin',
    noTripForCountry,
    insuranceThresholdEur,
    auditLog: auditEntries.map((a) => ({
      id: a.id,
      event: a.event,
      actor: a.actorId ? actorMap.get(a.actorId) ?? null : null,
      payload: a.payload,
      createdAt: a.createdAt,
    })),
  });
}

// PATCH /api/parcels/[id] — update status or fields (staff only)
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const userId = guard.user.userId;
  const isSuperAdmin = guard.user.role === 'super_admin';

  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });
  const parsed = await parseBody(request, updateParcelSchema);
  if (parsed instanceof NextResponse) return parsed;
  const body = parsed;

  const parcel = await prisma.parcel.findFirst({
    where: { id, deletedAt: null },
    include: { places: { select: { id: true } } },
  });
  if (!parcel) {
    return NextResponse.json({ error: 'Посилку не знайдено' }, { status: 404 });
  }
  // ТЗ docx 27.11.26: після завершення ПОЇЗДКИ (не рейсу) її дані заблоковано для всіх, крім
  // Суперадміна. Будь-яке поле — дані, статус, нотатка, ТТН, оплата, перенесення на інший рейс.
  // ТЗ docx 23.12.26 (п.5): виняток — номер ТТН посилки в Україну: його отримують уже ПІСЛЯ
  // завершення рейсу, коли посилка «На складі у Львові».
  const changedKeys = Object.entries(body).filter(([, v]) => v !== undefined).map(([k]) => k);
  const onlyTtn = parcel.direction === 'eu_to_ua' && changedKeys.length === 1 && changedKeys[0] === 'npTtn';
  const lockedTrip = onlyTtn ? null : await lockIfTripCompleted(parcel.tripId, guard.user.role);
  if (lockedTrip) return lockedTrip;

  // ТЗ docx 26.07.26 (п.1): ДАНІ посилки (сторони/адреси/спосіб/послуги/місця/
  // «Пакет»/оплата тощо) редаговні ЛИШЕ поки статус «Створена» і лише автором
  // (super_admin — виняток). Операційні поля (статус, ТТН, рейс, кур'єр, isPaid,
  // оцінка доставки, маршрутні задачі) НЕ блокуємо — це логістичний стан.
  const DATA_FIELDS = [
    'description', 'declaredValue', 'insuranceApplied', 'needsPackaging', 'doorstepDelivery',
    'parcelMoneyAmount', 'payer', 'paymentMethod', 'paymentInUkraine', 'shipmentType',
    'collectionMethod', 'collectionPointId', 'collectionDate', 'collectionAddress', 'isMultiParcelPickup',
    'places', 'npSurcharge',
    // ТЗ docx 10.12.26 (п.7): перерахунок вартості — зміна даних посилки (ті самі права).
    'recalculate',
  ] as const;
  // ТЗ docx 25.08.26: дані Отримувача/Відправника (сторона + її адреса) редаговні
  // у ВСІХ посилках, незалежно від статусу — тож виносимо їх з-під заморозки.
  const PARTY_FIELDS = ['senderId', 'receiverId', 'senderAddressId', 'receiverAddressId'] as const;

  const touchesData = DATA_FIELDS.some((f) => body[f as keyof typeof body] !== undefined);
  if (touchesData && !canEditParcelData(parcel, guard.user)) {
    return NextResponse.json({ error: editLockReason() }, { status: 403 });
  }
  // ТЗ docx 10.12.26 (п.7): сплачену посилку не перераховуємо — сума вже прийнята в касу.
  if (body.recalculate === true && parcel.isPaid) {
    return NextResponse.json({ error: 'Посилку вже сплачено — перерахунок вартості неможливий' }, { status: 409 });
  }
  const touchesParties = PARTY_FIELDS.some((f) => body[f as keyof typeof body] !== undefined);
  if (touchesParties) {
    if (!canEditParcelParties(guard.user)) {
      return NextResponse.json({ error: 'Немає прав редагувати дані сторін' }, { status: 403 });
    }
    // Клієнт просив «фіксацію що і коли» для правок — пишемо в аудит.
    logger.audit('parcel.parties_edited', {
      parcelId: id, userId: guard.user.userId, status: parcel.status,
      changedFields: PARTY_FIELDS.filter((f) => body[f as keyof typeof body] !== undefined),
    });
  }

  // Status-only change path (doesn't touch places, can be simple update).
  if (body.status) {
    // ТЗ: після «Доставлено» жодних змін статусу — навіть super_admin.
    if (isTerminal(parcel.status)) {
      return NextResponse.json(
        { error: 'Посилка має статус «Доставлено» — зміна статусу неможлива.' },
        { status: 409 }
      );
    }

    // Валідація переходу — super_admin може обходити правила. Якщо поточний
    // статус === новий, пропускаємо (ідемпотентність).
    if (!isSuperAdmin && !isAllowedTransition(parcel.status, body.status as ParcelStatus)) {
      return NextResponse.json(
        {
          error: `Недопустимий перехід статусу: ${parcel.status} → ${body.status}. Дивіться «Статуси» в Адмініструванні.`,
        },
        { status: 400 }
      );
    }

    // ТЗ §E55–E61: статус «Доставлено» можна присвоїти ЛИШЕ після оплати.
    // Super_admin може обійти (виняткові ситуації), решта — ні.
    const deliveredStatuses: ParcelStatus[] = ['delivered_ua', 'delivered_eu'];
    if (deliveredStatuses.includes(body.status as ParcelStatus) && !parcel.isPaid && !isSuperAdmin) {
      return NextResponse.json(
        { error: 'Статус «Доставлено» можна присвоїти лише після прийняття оплати. Спершу прийміть оплату у блоці «Оплата».' },
        { status: 409 }
      );
    }
    // ТЗ docx 26.07.26 (п.1): при першому виході зі статусу «Створена» (draft →
    // «Прийнято до перевезення») заморожуємо знімок сторін (ПІБ/тел/адреса) —
    // далі accepted+ рендериться з нього незмінно, попри пізніші правки клієнта.
    const partySnapshot = parcel.status === 'draft'
      ? await snapshotParcelParties(prisma, id)
      : null;
    const statusUpdateData: Prisma.ParcelUpdateInput = {
      status: body.status as ParcelStatus,
      ...(partySnapshot ?? {}),
      statusHistory: {
        create: {
          status: body.status as ParcelStatus,
          changedById: userId,
          notes: body.statusNote || null,
          location: body.location || null,
          // ТЗ docx 26.10.26: «Додати нотатку» — запис без зміни статусу; саме такі
          // записи друкуються у «Примітках» списку рейсу.
          isNote: body.status === parcel.status && !!body.statusNote?.trim(),
        },
      },
    };

    // Auto-link to nearest trip when status becomes "Прийнято до перевезення"
    const acceptedStatuses: ParcelStatus[] = ['accepted_for_transport_to_ua', 'accepted_for_transport_to_eu'];
    if (acceptedStatuses.includes(body.status) && !parcel.tripId) {
      const direction = body.status === 'accepted_for_transport_to_ua' ? 'eu_to_ua' : 'ua_to_eu';

      const [receiverAddr, senderAddr] = await Promise.all([
        parcel.receiverAddressId
          ? prisma.clientAddress.findUnique({ where: { id: parcel.receiverAddressId } })
          : Promise.resolve(null),
        parcel.senderAddressId
          ? prisma.clientAddress.findUnique({ where: { id: parcel.senderAddressId } })
          : Promise.resolve(null),
      ]);

      const targetCountry = direction === 'eu_to_ua'
        ? senderAddr?.country
        : receiverAddr?.country;

      const nearestTrip = await prisma.trip.findFirst({
        where: {
          direction,
          status: 'planned',
          departureDate: { gte: new Date() },
          ...(targetCountry && targetCountry !== 'UA' ? { country: targetCountry } : {}),
        },
        orderBy: { departureDate: 'asc' },
      });

      if (nearestTrip) {
        statusUpdateData.trip = { connect: { id: nearestTrip.id } };
        const noteSuffix = `Автоматично прив'язано до рейсу ${nearestTrip.country} ${new Date(nearestTrip.departureDate).toLocaleDateString('uk-UA')}`;
        const sh = statusUpdateData.statusHistory as Prisma.ParcelStatusHistoryUncheckedCreateNestedManyWithoutParcelInput | undefined;
        if (sh && 'create' in sh && sh.create && !Array.isArray(sh.create)) {
          const create = sh.create as { notes?: string | null };
          create.notes = (body.statusNote ? body.statusNote + '. ' : '') + noteSuffix;
        }
      } else {
        logger.warn('parcel.auto_link.no_trip', {
          parcelId: id, direction, targetCountry,
        });
      }
    }

    const updated = await prisma.parcel.update({
      where: { id },
      data: statusUpdateData,
    });
    // ТЗ docx 26.10.26: «Після заміни статусу на „Доставлено“ фото посилки (лише саме фото)
    // автоматично видаляється». Нотатки лишаються.
    if (body.status !== parcel.status && PHOTO_PURGE_STATUSES.includes(body.status as ParcelStatus)) {
      await purgeParcelPhotos(prisma, [id], userId);
    }
    return NextResponse.json(updated);
  }

  // General field updates (non-status path). Дані-поля вже згейтовані вище
  // (ТЗ docx 26.07.26 п.1); операційні поля лишаються редагованими в будь-якому
  // статусі. Build once, execute in one tx if places present.
  const updateData: Prisma.ParcelUpdateInput = {};
  if (body.npTtn !== undefined) {
    updateData.npTtn = body.npTtn;
    // Auto-transition: за ТЗ «На Новій пошті» — автоматичний статус що
    // замінює «В дорозі до України» одразу після того, як посилка отримала
    // ТТН НП. Виконуємо тільки коли TTN щойно додали (раніше не було) і
    // поточний статус — у фазі eu_to_ua до НП.
    const autoEligible: ParcelStatus[] = ['in_transit_to_ua', 'at_lviv_warehouse'];
    // ТЗ docx 23.12.26 (п.5): трек Клієнта (не ТТН Нової пошти) заміну на справжню ТТН не заважає.
    const ttnAppeared = !!body.npTtn && (!parcel.npTtn || (!isValidNpTtn(parcel.npTtn) && isValidNpTtn(body.npTtn)));
    if (ttnAppeared && autoEligible.includes(parcel.status)) {
      updateData.status = 'at_nova_poshta';
      updateData.statusHistory = {
        create: {
          status: 'at_nova_poshta',
          changedById: userId,
          notes: 'Автоматично: отримано ТТН Нової Пошти',
        },
      };
    }
  }
  if (body.tripId !== undefined) {
    if (body.tripId) {
      // Reject re-assignment to a finished/cancelled trip — same logic as on create.
      const trip = await prisma.trip.findUnique({
        where: { id: body.tripId },
        select: { status: true },
      });
      if (!trip) {
        return NextResponse.json({ error: 'Рейс не знайдено' }, { status: 404 });
      }
      if (trip.status === 'completed' || trip.status === 'cancelled') {
        const label = trip.status === 'completed' ? 'завершено' : 'скасовано';
        return NextResponse.json(
          { error: `Рейс уже ${label} — посилку додавати не можна.` },
          { status: 409 }
        );
      }
      updateData.trip = { connect: { id: body.tripId } };
    } else {
      updateData.trip = { disconnect: true };
    }
    // ТЗ docx 11.10.26: посилка покидає рейс — її номер у поїздці лишається за рядком
    // «Перенесена до рейсу …», а в новій поїздці вона отримає наступний номер.
    if (parcel.tripId && parcel.tripId !== (body.tripId || null)) {
      await prisma.parcelTransfer.create({
        data: {
          parcelId: id, fromTripId: parcel.tripId, toTripId: body.tripId || null,
          journeyNumber: parcel.journeyNumber, createdById: userId,
        },
      });
      updateData.journeyNumber = null;
    }
  }
  if (body.assignedCourierId !== undefined) {
    if (body.assignedCourierId) {
      const courier = await prisma.profile.findUnique({
        where: { id: body.assignedCourierId },
        select: { id: true, role: true },
      });
      if (!courier) {
        return NextResponse.json({ error: 'Кур\'єра не знайдено' }, { status: 404 });
      }
      if (courier.role !== 'driver_courier' && courier.role !== 'super_admin' && courier.role !== 'admin') {
        return NextResponse.json({ error: 'Користувач не може бути кур\'єром (роль не дозволяє)' }, { status: 400 });
      }
      updateData.assignedCourier = { connect: { id: body.assignedCourierId } };
    } else {
      updateData.assignedCourier = { disconnect: true };
    }
  }
  // ТЗ docx 02.07.26 (D2): зміна адреси/міста при редагуванні — прив'язуємо
  // посилку до НОВОГО запису адреси (створеного клієнтом), не мутуючи спільну
  // адресу (щоб не зачепити інші посилки на цю ж адресу).
  if (body.senderAddressId !== undefined && body.senderAddressId) {
    updateData.senderAddress = { connect: { id: body.senderAddressId } };
  }
  if (body.receiverAddressId !== undefined && body.receiverAddressId) {
    updateData.receiverAddress = { connect: { id: body.receiverAddressId } };
  }
  // ТЗ docx 15.07.26 (п.1): resolve-to-owner — при редагуванні сторони, коли
  // введений номер належить іншому запису Client, посилку перелінковуємо на
  // власника номера. Чиста зміна relation (вартість залежить від адреси, не
  // від id клієнта), тож перерахунок не потрібен.
  if (body.senderId !== undefined && body.senderId) {
    updateData.sender = { connect: { id: body.senderId } };
  }
  if (body.receiverId !== undefined && body.receiverId) {
    updateData.receiver = { connect: { id: body.receiverId } };
  }
  if (body.isPaid !== undefined) {
    updateData.isPaid = body.isPaid;
    if (body.isPaid) updateData.paidAt = new Date();
  }
  if (body.estimatedDeliveryStart !== undefined) {
    updateData.estimatedDeliveryStart = body.estimatedDeliveryStart ? new Date(body.estimatedDeliveryStart) : null;
  }
  if (body.estimatedDeliveryEnd !== undefined) {
    updateData.estimatedDeliveryEnd = body.estimatedDeliveryEnd ? new Date(body.estimatedDeliveryEnd) : null;
  }
  if (body.shortNumber !== undefined) updateData.shortNumber = body.shortNumber;
  // ТЗ docx 12.10.26 (коментар клієнта): примітка для списку рейсу — операційне поле
  // (не під заморозкою даних), редагується в будь-якому статусі.
  if (body.description !== undefined) updateData.description = body.description;
  if (body.declaredValue !== undefined) {
    updateData.declaredValue = body.declaredValue ? Number(body.declaredValue) : null;
    // ТЗ docx 19.11.26: оголошена вартість — завжди у валюті країни, звідки йде посилка
    // (Україна → Європа — грн, Європа → Україна — євро). Нове значення вводиться саме в ній.
    updateData.declaredValueCurrency = declaredCurrencyFor(parcel.direction);
  }
  if (body.insuranceApplied !== undefined) updateData.insuranceApplied = body.insuranceApplied;
  if (body.needsPackaging !== undefined) updateData.needsPackaging = body.needsPackaging;
  if (body.doorstepDelivery !== undefined) updateData.doorstepDelivery = body.doorstepDelivery;
  if (body.parcelMoneyAmount !== undefined) {
    updateData.parcelMoneyAmount = body.parcelMoneyAmount && Number(body.parcelMoneyAmount) > 0
      ? Number(body.parcelMoneyAmount)
      : null;
  }
  // ТЗ docx 04.11.26 (п.5): «Доплата за НП» (EUR); 0/null — без доплати.
  if (body.npSurcharge !== undefined) {
    updateData.npSurcharge = body.npSurcharge && Number(body.npSurcharge) > 0 ? Number(body.npSurcharge) : null;
  }
  if (body.payer !== undefined) updateData.payer = body.payer;
  if (body.paymentMethod !== undefined) updateData.paymentMethod = body.paymentMethod;
  if (body.paymentInUkraine !== undefined) updateData.paymentInUkraine = body.paymentInUkraine;
  if (body.shipmentType !== undefined) updateData.shipmentType = body.shipmentType;
  if (body.collectionMethod !== undefined) updateData.collectionMethod = body.collectionMethod || null;
  if (body.collectionPointId !== undefined) {
    updateData.collectionPoint = body.collectionPointId
      ? { connect: { id: body.collectionPointId } }
      : { disconnect: true };
  }
  if (body.collectionDate !== undefined) {
    updateData.collectionDate = body.collectionDate ? new Date(body.collectionDate) : null;
  }
  if (body.collectionAddress !== undefined) updateData.collectionAddress = body.collectionAddress || null;
  if (body.isMultiParcelPickup !== undefined) updateData.isMultiParcelPickup = body.isMultiParcelPickup;
  if (body.routeTaskStatus !== undefined) updateData.routeTaskStatus = body.routeTaskStatus || null;
  if (body.routeTaskFailReason !== undefined) updateData.routeTaskFailReason = body.routeTaskFailReason || null;
  if (body.routeTaskReschedDate !== undefined) {
    updateData.routeTaskReschedDate = body.routeTaskReschedDate ? new Date(body.routeTaskReschedDate) : null;
  }

  // Places update — replaces dimensions/weight per place; delete missing ones.
  // Підготовляємо оновлення місць (якщо є в body) ТА паралельно завжди
  // перераховуємо вартість, бо клієнт міг змінити лише оголошену вартість,
  // страхування, Пакет, спосіб прийому — усе це впливає на ціну.
  //
  // ТЗ docx 04.11.26 (п.8, посилка 301): «додав ще три місця — програма їх не бачить».
  // Раніше тут бралися ЛИШЕ місця з id: нові (додані/скопійовані у формі редагування) мовчки
  // відкидались, а вага/кількість місць рахувались без них. Тепер кожне місце з форми — у
  // своєму порядку: з id → оновлення, без id → нове місце; усі перенумеровуються 1..N.
  let placeUpdates: Array<{ id: string | null; data: Record<string, unknown> }> = [];
  let placesToDelete: string[] = [];
  let totalWeight = parcel.totalWeight ? Number(parcel.totalWeight) : 0;
  let totalVolWeight = parcel.totalVolumetricWeight ? Number(parcel.totalVolumetricWeight) : 0;

  if (Array.isArray(body.places)) {
    const incomingIds = new Set(
      body.places.map(p => p.id).filter((x): x is string => typeof x === 'string')
    );
    const existingIds = parcel.places.map(p => p.id);
    placesToDelete = existingIds.filter(eid => !incomingIds.has(eid));

    let tw = 0;
    let tv = 0;
    const existingIdSet = new Set(existingIds);
    placeUpdates = body.places
      .map(p => {
        const w = Number(p.weight) || 0;
        const l = p.length != null ? Number(p.length) : null;
        const wd = p.width != null ? Number(p.width) : null;
        const h = p.height != null ? Number(p.height) : null;
        const vol = p.volume != null ? Number(p.volume) : null;
        // ТЗ (docx 13.06.26): при переході від Д/Ш/В до загального об'єму
        // береться ОСТАННЄ введене. Розміри мають пріоритет; коли їх стерли —
        // рахуємо з об'єму (× 250). Об'ємна вага ніколи не нульова коли є хоч
        // одне джерело.
        // ТЗ docx 28.10.26: між розмірами і об'ємом — об'ємна вага, введена
        // Працівником напряму (без неї 7,33 кг → об'єм 0,0293 → 7,325 кг).
        const volW = placeVolumetricWeight({
          length: l, width: wd, height: h, volume: vol, volumetricWeight: p.volumetricWeight,
        });
        tw += w;
        tv += volW;
        return {
          // id чужого/неіснуючого місця не довіряємо — таке місце створюється як нове.
          id: p.id && existingIdSet.has(p.id) ? p.id : null,
          data: {
            weight: roundWeight(w),
            length: l,
            width: wd,
            height: h,
            volume: vol,
            volumetricWeight: volW > 0 ? roundWeight(volW) : null,
            ...(p.needsPackaging !== undefined ? { needsPackaging: p.needsPackaging } : {}),
            // ТЗ docx 19.11.26: «Опис місця»; не передано — лишаємо як було.
            ...(p.description !== undefined ? { description: p.description?.trim() || null } : {}),
          },
        };
      });

    totalWeight = roundWeight(tw);
    totalVolWeight = roundWeight(tv);
    updateData.totalWeight = totalWeight;
    updateData.totalVolumetricWeight = totalVolWeight;
    // ТЗ docx 04.11.26 (п.8): кількість місць і «1/N» у внутрішньому номері — за фактом.
    updateData.totalPlacesCount = placeUpdates.length;
    updateData.internalNumber = withPlacesCount(parcel.internalNumber, placeUpdates.length);
  }

  // ВАЖЛИВО: recalc вартості — ВЖИВАЄТЬСЯ ЗАВЖДИ якщо в PATCH є хоча б одне
  // cost-affecting поле або зміна місць. До цього recalc стояв всередині
  // блоку `if (body.places)`, тож редагування лише `declaredValue` /
  // `insuranceApplied` / `parcelMoneyAmount` не оновлювало `totalCost`,
  // `insuranceCost` тощо — клієнт бачив один live-розрахунок, інший —
  // у блоці «Оплата». Це і був баг.
  const costAffectingTouched =
    // ТЗ docx 10.12.26 (п.7): явний перерахунок за чинним тарифом (кнопка в «Розрахунку вартості»).
    body.recalculate === true ||
    Array.isArray(body.places) ||
    body.declaredValue !== undefined ||
    body.insuranceApplied !== undefined ||
    body.needsPackaging !== undefined ||
    body.doorstepDelivery !== undefined ||
    body.parcelMoneyAmount !== undefined ||
    body.npSurcharge !== undefined ||
    body.collectionMethod !== undefined ||
    body.collectionPointId !== undefined ||
    body.isMultiParcelPickup !== undefined ||
    // ТЗ docx 02.07.26 (D2): зміна адреси впливає на країну тарифу/спосіб.
    body.senderAddressId !== undefined ||
    body.receiverAddressId !== undefined;

  if (costAffectingTouched) {
    try {
      // ТЗ docx 01.07.26 (C4-reopen): при зміні пункту збору перерахунок має
      // брати країну тарифу з НОВОГО пункту (свіже body), а не зі збереженого —
      // інакше зміна пункту на інший (наприклад іншої країни) рахує ціну за
      // старим тарифом. Fallback на збережений id, коли поле не торкалось.
      const effectiveCollectionPointId = body.collectionPointId !== undefined
        ? body.collectionPointId
        : parcel.collectionPointId;
      // ТЗ docx 02.07.26 (D2): при зміні адреси беремо НОВИЙ addressId зі свіжого
      // body, щоб перерахунок ішов за новим містом/країною.
      const effectiveSenderAddressId = body.senderAddressId !== undefined && body.senderAddressId
        ? body.senderAddressId : parcel.senderAddressId;
      const effectiveReceiverAddressId = body.receiverAddressId !== undefined && body.receiverAddressId
        ? body.receiverAddressId : parcel.receiverAddressId;
      const [trip, collectionPoint, senderAddr, receiverAddr] = await Promise.all([
        parcel.tripId
          ? prisma.trip.findUnique({ where: { id: parcel.tripId }, select: { country: true } })
          : Promise.resolve(null),
        effectiveCollectionPointId
          ? prisma.collectionPoint.findUnique({
              where: { id: effectiveCollectionPointId },
              select: { country: true },
            })
          : Promise.resolve(null),
        effectiveSenderAddressId
          ? prisma.clientAddress.findUnique({ where: { id: effectiveSenderAddressId } })
          : Promise.resolve(null),
        effectiveReceiverAddressId
          ? prisma.clientAddress.findUnique({ where: { id: effectiveReceiverAddressId } })
          : Promise.resolve(null),
      ]);

      const tripCountryIfEu = trip?.country && trip.country !== 'UA' ? trip.country : null;
      const country = parcel.direction === 'eu_to_ua'
        ? (tripCountryIfEu || collectionPoint?.country || senderAddr?.country)
        : (tripCountryIfEu || receiverAddr?.country);

      if (country && country !== 'UA') {
        const pricing = await prisma.pricingConfig.findFirst({
          where: { direction: parcel.direction, country, isActive: true },
          orderBy: { createdAt: 'desc' },
        });

        if (pricing) {
          // ТЗ docx 09.10.26: див. isAddressDeliveryPricing (UA→EU — усе, крім пункту видачі).
          const isAddressDelivery = isAddressDeliveryPricing({ direction: parcel.direction, receiverDeliveryMethod: receiverAddr?.deliveryMethod });
          // Recalc враховує СВІЖІ значення з body, з fallback на збережений
          // запис коли поле не торкалось у цьому PATCH.
          const declaredValue = body.declaredValue !== undefined
            ? (body.declaredValue ?? 0)
            : (parcel.declaredValue ?? 0);
          const insuranceApplied = body.insuranceApplied !== undefined
            ? body.insuranceApplied
            : parcel.insuranceApplied;
          const needsPackaging = body.needsPackaging !== undefined
            ? body.needsPackaging
            : parcel.needsPackaging;
          // ТЗ docx 01.07.26: doorstep — opt-in чекбокс.
          const doorstepDelivery = body.doorstepDelivery !== undefined
            ? body.doorstepDelivery
            : parcel.doorstepDelivery;
          const parcelMoneyAmount = body.parcelMoneyAmount !== undefined
            ? body.parcelMoneyAmount
            : parcel.parcelMoneyAmount;
          const collectionMethod = body.collectionMethod !== undefined
            ? body.collectionMethod
            : parcel.collectionMethod;
          // Конвертуємо declaredValue в EUR коли вказана UAH (per fix —
          // 2500 грн × 3% не повинні давати 75 EUR страхування).
          // ТЗ docx 19.11.26: нова сума — у валюті напрямку (див. вище); інакше — збережена.
          const declaredCurrency = body.declaredValue !== undefined
            ? declaredCurrencyFor(parcel.direction)
            : (parcel.declaredValueCurrency || 'EUR');
          const declaredValueEur = await toEur(Number(declaredValue) || 0, declaredCurrency);
          const pricingInput = buildPricingInput(pricing);
          // ТЗ docx 23.12.26 (п.3): Клієнт зняв автоматичну галочку «Страхування» — у посилці
          // лишається «без страхування» при вартості понад поріг. Перерахунок (вага, адреса,
          // правка Працівника) не вмикає його знову; увімкнути можна лише галочкою.
          const storedDeclaredEur = await toEur(Number(parcel.declaredValue) || 0, parcel.declaredValueCurrency || 'EUR');
          const insuranceDeclined = !insuranceApplied && !parcel.insuranceApplied
            && storedDeclaredEur > (pricingInput.insuranceAutoThresholdEur ?? INSURANCE_AUTO_THRESHOLD_EUR);
          const breakdown = calculateParcelCost(
            pricingInput,
            {
              actualWeight: totalWeight,
              volumetricWeight: totalVolWeight,
              declaredValue: declaredValueEur,
              insurance: !!insuranceApplied,
              insuranceDeclined,
              needsPackaging: !!needsPackaging,
              isDoorstepDelivery: !!doorstepDelivery,
              isAddressDelivery,
              // ТЗ docx 28.09.26: див. isPickupPointPricing — мінімум діє і для
              // «Пункту видачі» Отримувача.
              isPickupPoint: isPickupPointPricing({
                direction: parcel.direction,
                collectionMethod,
                receiverDeliveryMethod: receiverAddr?.deliveryMethod,
              }),
              isCourierPickup:
                parcel.direction === 'eu_to_ua' && collectionMethod === 'courier_pickup',
              isMultiParcelPickup: body.isMultiParcelPickup !== undefined
                ? !!body.isMultiParcelPickup
                : !!parcel.isMultiParcelPickup,
              isBothDirections: false,
              parcelMoneyAmount: parcelMoneyAmount ? Number(parcelMoneyAmount) : 0,
              // Per ТЗ §49/§50 — Львів-виняток на ціну за кг.
              receiverCity: receiverAddr?.city ?? null,
              // ТЗ docx 04.11.26 (п.5): свіже значення з body, інакше — збережене.
              npSurcharge: body.npSurcharge !== undefined
                ? (body.npSurcharge ? Number(body.npSurcharge) : 0)
                : (parcel.npSurcharge ? Number(parcel.npSurcharge) : 0),
            }
          );
          updateData.deliveryCost = breakdown.deliveryCost;
          updateData.insuranceCost = breakdown.insuranceCost;
          // Вартість стала понад поріг — страхування ввімкнулось саме; прапорець має це показувати.
          if (breakdown.insuranceAutoApplied) updateData.insuranceApplied = true;
          updateData.packagingCost = breakdown.packagingCost;
          updateData.doorstepCost = breakdown.doorstepCost;
          updateData.addressDeliveryCost = breakdown.addressDeliveryCost;
          updateData.pickupPointCost = breakdown.pickupPointCost;
          updateData.parcelMoneyCost = breakdown.parcelMoneyCost;
          updateData.totalCost = breakdown.totalCost;
        }
      }
    } catch (e) {
      logger.error('parcel.cost_recalc_failed', e, { parcelId: id });
      // Leave cost fields as-is; user can set manually.
    }
  }

  /**
   * ТЗ docx 25.08.26: «У ВСІХ посилках повинна бути можливість редагувати дані
   * Отримувача або Відправника. НЕЗАЛЕЖНО ВІД СТАТУСУ».
   *
   * Аудит 01.10.26: дозвіл був, але для статусів accepted+ усі екрани (детальна,
   * список, друк, Маршрути, текст підтвердження) читають ЗАМОРОЖЕНИЙ знімок
   * сторін (ТЗ docx 26.07.26), а знімок робився лише при draft → accepted.
   * Тому правка зберігалась у БД, але ніде не була видна. Після зміни сторін
   * перезнімаємо знімок — тоді заморозка далі захищає від змін КЛІЄНТА, але
   * свідома правка Працівника одразу видна.
   */
  const parcelStatusBefore = parcel.status;
  async function refreshPartySnapshotIfNeeded() {
    if (!touchesParties || parcelStatusBefore === 'draft') return;
    const snapshot = await snapshotParcelParties(prisma, id);
    if (snapshot) await prisma.parcel.update({ where: { id }, data: snapshot });
  }

  // Single transaction: places + parcel update.
  if (Array.isArray(body.places)) {
    const total = placeUpdates.length;
    await prisma.$transaction(async (tx) => {
      if (placesToDelete.length > 0) {
        await tx.parcelPlace.deleteMany({
          where: { id: { in: placesToDelete }, parcelId: id },
        });
      }
      // Номер місця і ІТН місця унікальні — спершу відсуваємо наявні місця на тимчасові
      // номери (без ІТН), щоб перенумерація 1..N не впиралась у старі значення.
      const kept = placeUpdates.filter((p) => p.id);
      for (const [i, p] of kept.entries()) {
        await tx.parcelPlace.update({
          where: { id: p.id! },
          data: { placeNumber: 10_000 + i, itnPlace: null },
        });
      }
      // ТЗ docx 04.11.26 (п.8): наявні місця оновлюємо (скани складу лишаються), нові —
      // створюємо; ІТН місця «…-2/4» — за новою кількістю місць.
      for (const [i, p] of placeUpdates.entries()) {
        const placeNumber = i + 1;
        const itnPlace = generatePlaceITN(parcel.itn, placeNumber, total);
        const data = { ...p.data, placeNumber, itnPlace, barcodeData: itnPlace };
        if (p.id) {
          await tx.parcelPlace.update({ where: { id: p.id }, data });
        } else {
          await tx.parcelPlace.create({ data: { ...data, parcelId: id } as Prisma.ParcelPlaceUncheckedCreateInput });
        }
      }
      await tx.parcel.update({ where: { id }, data: updateData });
    });
    await refreshPartySnapshotIfNeeded();
    const full = await prisma.parcel.findUnique({ where: { id } });
    return NextResponse.json(full);
  }

  // No places change — single update (recalc уже всередині updateData).
  const updated = await prisma.parcel.update({
    where: { id },
    data: updateData,
  });
  await refreshPartySnapshotIfNeeded();
  return NextResponse.json(updated);
}

// DELETE /api/parcels/[id] — soft delete (admin only)
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireRole(ADMIN_ROLES);
  if (!guard.ok) return guard.response;
  const userId = guard.user.userId;

  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });

  const parcel = await prisma.parcel.findFirst({ where: { id, deletedAt: null } });
  if (!parcel) {
    return NextResponse.json({ error: 'Посилку не знайдено' }, { status: 404 });
  }
  // ТЗ docx 27.11.26: завершена поїздка заблокована для всіх, крім Суперадміна.
  const locked = await lockIfTripCompleted(parcel.tripId, guard.user.role);
  if (locked) return locked;

  await prisma.parcel.update({
    where: { id },
    data: { deletedAt: new Date() },
  });

  logger.audit('parcel.deleted', {
    parcelId: id, itn: parcel.itn, userId,
  });
  await writeAuditLog({
    event: 'parcel.deleted',
    actorId: userId,
    subjectId: id,
    subjectType: 'parcel',
    payload: { itn: parcel.itn, internalNumber: parcel.internalNumber },
  });

  return NextResponse.json({ success: true });
}
