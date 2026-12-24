import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { declaredCurrencyFor } from '@/lib/constants/declared-currency';
import { prisma } from '@/lib/prisma';
import { canonicalPhone, normalizePhone } from '@/lib/utils/phone';
import { capitalize } from '@/lib/utils/format';
import { parseBody, clientOrderSchema } from '@/lib/validators';
import { isValidNpTtn } from '@/lib/parcels/ttn-reminder';
import { createParcel } from '@/lib/services/parcel-creation';
import { ensureJourneyNumbersWhere } from '@/lib/services/journey-numbering';
import { findNearestTrip, parcelEuCountry } from '@/lib/parcels/nearest-trip';
import { logger } from '@/lib/logger';
import { findOrCreateSenderAddress, findOrCreateReceiverAddress } from '@/lib/services/client-order-addresses';
import { handoverAnswerText } from '@/lib/parcels/handover-note';
import type { Country } from '@/generated/prisma/enums';
import { autoAdvanceTrips } from '@/lib/services/trip-status';
import { ukrainianNamesError } from '@/lib/utils/ukrainian-name';
import { isUuid } from '@/lib/validators/common';
import { clientVisibleParcelsWhere, findProfileClient, resolveOrderSender } from '@/lib/client-portal/order-access';

// GET /api/client-portal/orders — get client's orders
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  // ТЗ docx 27.11.26: статуси рейсів/поїздок (і каскад на посилки) — автоматично за розкладом.
  await autoAdvanceTrips();

  // Find client by profile phone
  const { client } = await findProfileClient(user.id);
  // ТЗ docx 10.12.26 (Різне, п.1): і замовлення, оформлені Клієнтом для іншого Відправника.
  const visible = clientVisibleParcelsWhere(client?.id ?? null, user.id);

  // ТЗ docx 12.10.26: номер у поїздці — замість старого порядкового.
  await ensureJourneyNumbersWhere({ deletedAt: null, ...visible });

  const parcels = await prisma.parcel.findMany({
    where: {
      deletedAt: null,
      ...visible,
    },
    // ТЗ docx 12.10.26: службова примітка для списку рейсу Клієнту не віддається.
    omit: { listNote: true },
    include: {
      sender: { select: { firstName: true, lastName: true, phone: true } },
      receiver: { select: { firstName: true, lastName: true, phone: true } },
      receiverAddress: { select: { country: true, city: true, street: true, building: true, postalCode: true, landmark: true, deliveryMethod: true, npWarehouseNum: true } },
      senderAddress: { select: { country: true, city: true, street: true, building: true, postalCode: true, landmark: true } },
      // ТЗ docx 04.10.26: «Створена клієнтом/водієм/…» — лише роль автора.
      createdBy: { select: { role: true } },
      // ТЗ docx 03.11.26 (п.5): країна рейсу — «Прийнято до перевезення в Нідерланди».
      // ТЗ docx 10.12.26: + напрямок і дата — «NL → UA · 12.12.2026» у списку замовлень.
      trip: { select: { country: true, direction: true, departureDate: true } },
      statusHistory: {
        orderBy: { changedAt: 'desc' },
        take: 1,
        select: { changedAt: true },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });

  return NextResponse.json(parcels);
}

// POST /api/client-portal/orders — create order by client
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const profile = await prisma.profile.findUnique({ where: { id: user.id } });
  if (!profile?.phone) {
    return NextResponse.json({ error: 'Профіль не знайдено' }, { status: 400 });
  }
  if (!profile.fullName || !profile.fullName.trim()) {
    return NextResponse.json(
      { error: 'Заповніть ПІБ у профілі, перш ніж створювати замовлення' },
      { status: 400 }
    );
  }

  // ТЗ docx 04.10.26 (п.3): нотатка Клієнта (до 150 знаків). Читаємо з копії
  // тіла запиту — спільна схема clientOrderSchema поле не описує і відкидає.
  // ТЗ docx 08.10.26: так само — підтвердження «вже передав посилку» (UA→EU).
  const raw: { clientNote?: unknown; handedOver?: unknown; draftId?: unknown } | null = await request.clone().json().catch(() => null);
  const rawNote = raw?.clientNote;
  const handedOver = raw?.handedOver === true;
  const clientNote = typeof rawNote === 'string' && rawNote.trim() ? rawNote.trim() : null;
  if (clientNote && clientNote.length > 150) {
    return NextResponse.json({ error: 'Нотатка — не більше 150 знаків' }, { status: 400 });
  }

  const parsed = await parseBody(request, clientOrderSchema);
  if (parsed instanceof NextResponse) return parsed;
  const body = parsed;

  // Per ТЗ: client must explicitly pick direction («Виберіть напрямок» — без
  // дефолту). Reject if missing instead of silently defaulting.
  if (!body.direction) {
    return NextResponse.json({ error: 'Виберіть напрямок' }, { status: 400 });
  }

  // ТЗ docx 08.10.26: «При створенні посилки Клієнт повинен ввести оголошену вартість».
  if (!(Number(body.declaredValue) > 0)) {
    return NextResponse.json({ error: 'Вкажіть оголошену вартість посилки' }, { status: 400 });
  }

  // ТЗ docx 27.11.26 — Україна→Європа: «чернетка посилки … перетворюється на повноцінне
  // відправлення лише після введення номеру ТТН». Без ТТН відправлення не створюється (Клієнт
  // зберігає чернетку в «Моїх чернетках»); посилка передається Новою поштою.
  if (body.direction === 'ua_to_eu') {
    if (!body.npTtn?.trim()) {
      return NextResponse.json({ error: 'Введіть номер ТТН Вашої посилки. Без нього відправлення не створюється — збережіть чернетку.' }, { status: 400 });
    }
    if (!isValidNpTtn(body.npTtn)) {
      return NextResponse.json({ error: 'Номер ТТН Нової пошти — 14 цифр' }, { status: 400 });
    }
  }

  // ТЗ docx 27.11.26: прізвище та ім'я — лише українською.
  const nameError = ukrainianNamesError(body);
  if (nameError) return NextResponse.json({ error: nameError }, { status: 400 });

  // ТЗ docx 10.12.26 (Різне, п.1): Відправник — за номером, введеним у формі (форма підставляє
  // номер власника акаунта, але його можна змінити: напр. Отримувач у Європі оформлює посилку
  // для Відправника в Україні). Раніше номер з форми відкидався і Відправником ставав власник
  // акаунта. Чужу наявну картку не перейменовуємо (allowRename: false).
  const { sender } = await resolveOrderSender(
    {
      phone: body.senderPhone,
      firstName: body.senderFirstName,
      lastName: body.senderLastName,
      middleName: body.senderMiddleName,
      country: (body.senderCountry ?? null) as Country | null,
    },
    { profilePhone: profile.phone, profileFullName: profile.fullName, userId: user.id, allowRename: false },
  );

  // Sender address: dedupe per client (див. findOrCreateSenderAddress).
  // Перевірка 22.09.26 (перші замовлення клієнта на проді): вулиця/будинок/орієнтир,
  // які клієнт вводить у блоці «Виклик курʼєра», раніше потрапляли ЛИШЕ у текстове
  // поле collectionAddress — картка посилки і Маршрутний лист (беруть адресу
  // відправника з client_addresses) показували місто без вулиці. Тепер ці поля
  // зберігаємо і в адресі відправника — так само, як робить форма Працівника.
  let senderAddressId: string | null = null;
  if (body.senderCity) {
    senderAddressId = await findOrCreateSenderAddress(sender.id, {
      country: (body.senderCountry ?? 'UA') as Country,
      city: body.senderCity,
      street: body.senderStreet,
      building: body.senderBuilding,
      landmark: body.senderLandmark,
      postalCode: body.senderPostalCode,
    });
  }

  // Find or create receiver — normalize the phone first so "+38 050…" and
  // "+380 50…" resolve to the same client.
  const canonicalReceiverPhone = canonicalPhone(body.receiverPhone);
  if (!canonicalReceiverPhone) {
    return NextResponse.json({ error: 'Невалідний номер телефону отримувача' }, { status: 400 });
  }
  let receiver = await prisma.client.findUnique({ where: { phone: canonicalReceiverPhone } });
  if (!receiver) {
    receiver = await prisma.client.create({
      data: {
        phone: canonicalReceiverPhone,
        phoneNormalized: normalizePhone(canonicalReceiverPhone),
        firstName: capitalize(body.receiverFirstName),
        lastName: capitalize(body.receiverLastName),
        middleName: body.receiverMiddleName ? capitalize(body.receiverMiddleName) : null,
        country: (body.receiverCountry ?? null) as Country | null,
      },
    });
  }

  // Receiver address: same dedupe strategy (див. findOrCreateReceiverAddress —
  // ТЗ docx 15.07.26 п.2: лише поля обраного способу доставки).
  let receiverAddressId: string | null = null;
  if (body.receiverCity) {
    receiverAddressId = await findOrCreateReceiverAddress(receiver.id, {
      country: (body.receiverCountry ?? 'UA') as Country,
      city: body.receiverCity,
      deliveryMethod: body.receiverDeliveryMethod || 'address',
      street: body.receiverStreet,
      building: body.receiverBuilding,
      landmark: body.receiverLandmark,
      postalCode: body.receiverPostalCode,
      npWarehouseNum: body.receiverNpWarehouse,
      pickupPointText: body.receiverPickupPointText,
    });
  }

  // ТЗ docx 04.10.26: посилка, створена Клієнтом, одразу прив'язується до
  // найближчого наявного рейсу (раніше — лише при «Прийнято до перевезення»).
  // Якщо рейсу до країни немає — лишається без рейсу, а картка посилки показує
  // «Повідомте оператора про відсутність рейсу…».
  const direction = body.direction ?? 'eu_to_ua';
  // ТЗ docx 27.11.26: посилка Клієнта — лише до рейсу «Запланований» (рейс «В дорозі» чи
  // «Завершений» пропускаємо — посилка йде на наступний запланований).
  await autoAdvanceTrips();
  const nearestTrip = await findNearestTrip(
    direction,
    parcelEuCountry(direction, body.senderCountry, body.receiverCountry),
    { forClient: true },
  );

  try {
    const created = await createParcel({
      senderId: sender.id,
      senderAddressId,
      receiverId: receiver.id,
      receiverAddressId,
      tripId: nearestTrip?.id ?? null,
      direction: body.direction ?? 'eu_to_ua',
      shipmentType: body.shipmentType,
      description: body.description ?? null,
      declaredValue: body.declaredValue ?? null,
      // Аудит 01.10.26: валюта оголошеної вартості — як у формі Працівника
      // (UA→EU: відправник в Україні → гривня). Без цього toEur() не конвертує.
      // ТЗ docx 19.11.26: валюта — завжди країни, звідки йде посилка (за напрямком).
      declaredValueCurrency: declaredCurrencyFor(body.direction ?? 'eu_to_ua'),
      // Per ТЗ: opt-in послуги. Тариф для напрямку визначає % і суми.
      insurance: body.insurance ?? false,
      // ТЗ docx 23.12.26 (п.3): Клієнт може зняти і автоматичну галочку.
      insuranceDeclined: body.insurance !== true && body.insuranceDeclined === true,
      needsPackaging: body.needsPackaging ?? false,
      doorstepDelivery: body.doorstepDelivery ?? false,
      parcelMoneyAmount: body.parcelMoneyAmount ?? null,
      payer: body.payer,
      paymentMethod: body.paymentMethod,
      paymentInUkraine: body.paymentInUkraine,
      // ТЗ docx 28.10.26: пряма «Об'ємна вага» — лише у формі Працівника;
      // від Клієнта її не приймаємо (рахуємо з розмірів/об'єму, як і раніше).
      places: body.places.map((p) => ({ ...p, volumetricWeight: undefined })),
      createdById: user.id,
      createdSource: 'client_web',
      status: 'draft',
      // ТЗ docx 26.10.26: відповідь «Ви вже передали…?» — в історію посилки, щоб Працівник
      // бачив, чи посилка вже в нас, чи її ще треба забрати / чекати з пошти.
      statusNote: body.direction === 'ua_to_eu' && raw?.handedOver !== undefined
        ? `Створено клієнтом на сайті. ${handoverAnswerText(handedOver, body.collectionMethod)}`
        : 'Створено клієнтом на сайті',
      // ТЗ docx 27.11.26: Україна→Європа — посилка передається Новою поштою (за номером ТТН).
      collectionMethod: body.direction === 'ua_to_eu' ? 'external_shipping' : (body.collectionMethod ?? null),
      collectionPointId: body.collectionPointId ?? null,
      collectionDate: body.collectionDate ? new Date(body.collectionDate) : null,
      collectionAddress: body.collectionAddress ?? null,
      // ТЗ docx 03.10.26 (п.2): ТТН Нової пошти від Клієнта.
      npTtn: body.npTtn ? body.npTtn.replace(/\s/g, '') : null,
    });

    if (clientNote) {
      await prisma.parcel.update({ where: { id: created.id }, data: { clientNote } });
    }
    // ТЗ docx 27.11.26: чернетка стала відправленням — з «Моїх чернеток» прибираємо.
    if (typeof raw?.draftId === 'string' && isUuid(raw.draftId)) {
      await prisma.clientOrderDraft.deleteMany({ where: { id: raw.draftId, profileId: user.id } }).catch(() => {});
    }

    // ТЗ docx 10.12.26: «у підсумковому повідомленні обов'язково має відображатись до якого рейсу
    // прив'язана посилка» — віддаємо рейс (напрямок, країна, дата) для екрана «Замовлення створено».
    const tripInfo = (await prisma.parcel.findUnique({
      where: { id: created.id },
      select: { trip: { select: { country: true, direction: true, departureDate: true } } },
    }))?.trip ?? null;
    return NextResponse.json({ ...created, trip: tripInfo }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.startsWith('TRIP_NOT_ACCEPTING:')) {
      const tripStatus = msg.split(':')[1];
      const label = tripStatus === 'completed' ? 'завершено' : 'скасовано';
      return NextResponse.json({ error: `Рейс уже ${label} — нові посилки додавати не можна.` }, { status: 409 });
    }
    const fkErrors: Record<string, string> = {
      SENDER_NOT_FOUND: 'Відправника не знайдено',
      RECEIVER_NOT_FOUND: 'Отримувача не знайдено',
      SENDER_ADDRESS_NOT_FOUND: 'Адресу відправника не знайдено',
      RECEIVER_ADDRESS_NOT_FOUND: 'Адресу отримувача не знайдено',
      TRIP_NOT_FOUND: 'Рейс не знайдено',
      COLLECTION_POINT_NOT_FOUND: 'Пункт збору не знайдено',
    };
    if (fkErrors[msg]) return NextResponse.json({ error: fkErrors[msg] }, { status: 404 });
    logger.error('client_portal.order.create_failed', err, { userId: user.id });
    return NextResponse.json(
      { error: 'Не вдалося створити замовлення. Спробуйте ще раз.' },
      { status: 500 }
    );
  }
}
