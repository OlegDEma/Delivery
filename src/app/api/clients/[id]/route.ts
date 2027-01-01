import { NextRequest, NextResponse } from 'next/server';
import { syncDraftTitlesCity } from '@/lib/parcels/sync-title-city';
import { prisma } from '@/lib/prisma';
import { normalizePhone, withCountryCode } from '@/lib/utils/phone';
import { capitalize } from '@/lib/utils/format';
import { requireRole, requireStaff } from '@/lib/auth/guards';
import { ADMIN_ROLES } from '@/lib/constants/roles';
import { logger } from '@/lib/logger';
import { writeAuditLog } from '@/lib/audit';

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// GET /api/clients/[id]
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });

  const client = await prisma.client.findFirst({
    where: { id, deletedAt: null },
    include: {
      addresses: { orderBy: { usageCount: 'desc' } },
      sentParcels: {
        where: { deletedAt: null },
        take: 10,
        orderBy: { createdAt: 'desc' },
        select: { id: true, internalNumber: true, journeyNumber: true, status: true, createdAt: true, createdSource: true, createdBy: { select: { role: true } } },
      },
      receivedParcels: {
        where: { deletedAt: null },
        take: 10,
        orderBy: { createdAt: 'desc' },
        select: { id: true, internalNumber: true, journeyNumber: true, status: true, createdAt: true, createdSource: true, createdBy: { select: { role: true } } },
      },
    },
  });

  if (!client) return NextResponse.json({ error: 'Клієнта не знайдено' }, { status: 404 });

  // The client is a "party" of a parcel either as sender or receiver, and pays
  // for it only when they are the `payer`. So the "owes" calculation is the
  // subset where this client is the responsible payer.
  const asPayerWhere = {
    deletedAt: null,
    OR: [
      { senderId: id, payer: 'sender' as const },
      { receiverId: id, payer: 'receiver' as const },
    ],
  };

  const [
    totalSent,
    totalReceived,
    totalPaidAgg,
    currentDebtAgg,
    unpaidCount,
    byDirectionEuUa,
    byDirectionUaEu,
    cashEntries,
  ] = await Promise.all([
    prisma.parcel.count({ where: { deletedAt: null, senderId: id } }),
    prisma.parcel.count({ where: { deletedAt: null, receiverId: id } }),
    // Lifetime paid — how much this client has already paid across all their parcels.
    prisma.parcel.aggregate({
      where: { ...asPayerWhere, isPaid: true },
      _sum: { totalCost: true },
    }),
    // Current debt — unpaid parcels where this client is the payer, excluding drafts/returned.
    prisma.parcel.aggregate({
      where: {
        ...asPayerWhere,
        isPaid: false,
        totalCost: { gt: 0 },
        status: { notIn: ['draft', 'returned'] },
      },
      _sum: { totalCost: true },
    }),
    prisma.parcel.count({
      where: {
        ...asPayerWhere,
        isPaid: false,
        totalCost: { gt: 0 },
        status: { notIn: ['draft', 'returned'] },
      },
    }),
    prisma.parcel.count({
      where: { deletedAt: null, direction: 'eu_to_ua', OR: [{ senderId: id }, { receiverId: id }] },
    }),
    prisma.parcel.count({
      where: { deletedAt: null, direction: 'ua_to_eu', OR: [{ senderId: id }, { receiverId: id }] },
    }),
    // Last 10 cash register entries linked to this client's parcels.
    prisma.cashRegister.findMany({
      where: {
        parcel: { OR: [{ senderId: id }, { receiverId: id }], deletedAt: null },
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        amount: true,
        currency: true,
        paymentMethod: true,
        paymentType: true,
        createdAt: true,
        parcel: { select: { id: true, internalNumber: true, journeyNumber: true } },
        receivedBy: { select: { fullName: true } },
      },
    }),
  ]);

  return NextResponse.json({
    ...client,
    stats: {
      totalSent,
      totalReceived,
      // Distinct parcels involving this client. byDirection sums equal this
      // because each parcel has exactly one direction. Using sum-of-roles
      // (totalSent + totalReceived) double-counted parcels where the same
      // client appears as both sender and receiver.
      totalParcels: byDirectionEuUa + byDirectionUaEu,
      totalPaid: Number(totalPaidAgg._sum.totalCost) || 0,
      currentDebt: Number(currentDebtAgg._sum.totalCost) || 0,
      unpaidCount,
      byDirection: {
        eu_to_ua: byDirectionEuUa,
        ua_to_eu: byDirectionUaEu,
      },
    },
    cashEntries: cashEntries.map((c) => ({
      id: c.id,
      amount: Number(c.amount),
      currency: c.currency,
      paymentMethod: c.paymentMethod,
      paymentType: c.paymentType,
      createdAt: c.createdAt,
      parcel: c.parcel,
      receivedBy: c.receivedBy?.fullName ?? null,
    })),
  });
}

// PATCH /api/clients/[id] — staff only
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: 'Очікується JSON body' }, { status: 400 }); }

  // Update client fields
  if (body.action === 'update') {
    const { firstName, lastName, middleName, country, notes } = body;
    const data: {
      phone?: string;
      phoneNormalized?: string;
      firstName?: string;
      lastName?: string;
      middleName?: string | null;
      country?: string | null;
      notes?: string | null;
    } = {};

    // Verify client exists before update.
    const exists = await prisma.client.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, phone: true, phoneNormalized: true, country: true },
    });
    if (!exists) return NextResponse.json({ error: 'Клієнта не знайдено' }, { status: 404 });

    // ТЗ docx 12.10.26: телефон зберігаємо лише з кодом країни (номер без «+» доповнюємо
    // кодом країни клієнта — так само, як його показує селектор у формі).
    const phone: string | undefined = typeof body.phone === 'string'
      ? withCountryCode(body.phone, country ?? exists.country)
      : body.phone;

    // Per ТЗ §E7: «При спробі редагувати лише телефон видає "Клієнт з таким
    // номером вже існує" і не дозволяє зберегти». Корінь — PhoneInput при
    // відкритті форми нормалізує відображення номера, тож `phone` приходить
    // у канонічному форматі, відмінному від збереженого рядка, навіть коли
    // оператор НІЧОГО не змінював. DB-unique на `phone` (raw) тоді бачить
    // «новий» рядок. Якщо в базі є клієнт-дублікат з тим самим номером в
    // іншому форматі — спрацьовує колізія.
    //
    // Фікс: явна перевірка по phoneNormalized, що ВИКЛЮЧАЄ самого клієнта.
    //  - якщо нормалізований номер не змінився → це косметичний reformat,
    //    жодної колізії бути не може;
    //  - якщо номер належить ІНШОМУ клієнту → чітка помилка з його іменем;
    //  - інакше зберігаємо канонічну (нормалізовану) форму в обидва поля.
    if (phone !== undefined) {
      const normalized = normalizePhone(phone);
      if (normalized !== exists.phoneNormalized) {
        const conflict = await prisma.client.findFirst({
          where: {
            id: { not: id },
            deletedAt: null,
            OR: [{ phone }, { phoneNormalized: normalized }],
          },
          select: { id: true, firstName: true, lastName: true },
        });
        // ТЗ docx 10.12.26 (Різне, п.1): картка зареєстрованого користувача кабінету (номер =
        // його логін) не змінює номер з форми сторони посилки — інакше власник акаунта втратив
        // би доступ до своїх замовлень (кабінет шукає клієнта за номером профілю). Посилку
        // прив'язуємо до окремої картки з новим номером (наявної або нової).
        if (!conflict && body.keepRegisteredPhone === true) {
          const registered = await prisma.profile.findFirst({ where: { phone: exists.phone }, select: { id: true } });
          if (registered) {
            const separate = await prisma.client.create({
              data: {
                phone,
                phoneNormalized: normalized,
                firstName: capitalize(firstName || ''),
                lastName: capitalize(lastName || ''),
                middleName: middleName ? capitalize(middleName) : null,
                country: country || exists.country || null,
              },
              select: { id: true, firstName: true, lastName: true },
            });
            return NextResponse.json(
              {
                error: 'Номер належить зареєстрованому користувачу — для посилки створено окрему картку',
                conflictClientId: separate.id,
                conflictName: `${separate.lastName} ${separate.firstName}`,
                createdSeparate: true,
              },
              { status: 409 },
            );
          }
        }
        if (conflict) {
          // ТЗ docx 15.07.26 (п.1): один номер = один запис Client (телефон
          // @unique — портал ідентифікує клієнта по ньому). Тож не мутуємо
          // поточний запис, а віддаємо id власника номера, щоб форма
          // прив'язала посилку саме до нього (resolve-to-owner). Це не хард-
          // блок, а вказівка «використай наявного клієнта з цим номером».
          return NextResponse.json(
            {
              error: `Цей номер вже належить клієнту: ${conflict.lastName} ${conflict.firstName}`,
              conflictClientId: conflict.id,
              conflictName: `${conflict.lastName} ${conflict.firstName}`,
            },
            { status: 409 },
          );
        }
      }
      data.phone = phone;
      data.phoneNormalized = normalized;
    }
    if (firstName !== undefined) data.firstName = capitalize(firstName);
    if (lastName !== undefined) data.lastName = capitalize(lastName);
    if (middleName !== undefined) data.middleName = middleName ? capitalize(middleName) : null;
    if (country !== undefined) data.country = country || null;
    // ТЗ docx 27.11.26: «службова примітка» Клієнта (поле notes; бачать лише Працівники) —
    // «таку примітку поки що може зробити лише Суперадмін».
    if (notes !== undefined) {
      if (guard.user.role !== 'super_admin') {
        return NextResponse.json({ error: 'Службову примітку може змінювати лише Суперадмін' }, { status: 403 });
      }
      data.notes = typeof notes === 'string' && notes.trim() ? notes.trim().slice(0, 2000) : null;
    }

    try {
      const updated = await prisma.client.update({
        where: { id },
        data: data as import('@/generated/prisma/client').Prisma.ClientUpdateInput,
      });
      return NextResponse.json(updated);
    } catch (err) {
      // P2002 backstop: race against a concurrent edit. The explicit check
      // above catches the normal case; this covers the narrow race window.
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'P2002') {
        return NextResponse.json({ error: 'Цей номер щойно зайняв інший клієнт' }, { status: 409 });
      }
      throw err;
    }
  }

  // Add address
  if (body.action === 'addAddress') {
    const addr = body.address;
    if (!addr || typeof addr !== 'object') {
      return NextResponse.json({ error: 'Адреса обов\'язкова' }, { status: 400 });
    }
    if (!addr.country || !['UA','NL','AT','DE'].includes(addr.country)) {
      return NextResponse.json({ error: 'Невалідна країна (UA/NL/AT/DE)' }, { status: 400 });
    }
    if (!addr.city || !String(addr.city).trim()) {
      return NextResponse.json({ error: 'Населений пункт обов\'язковий' }, { status: 400 });
    }
    const address = await prisma.clientAddress.create({
      data: {
        clientId: id,
        country: addr.country,
        city: addr.city,
        street: addr.street || null,
        building: addr.building || null,
        apartment: addr.apartment || null,
        postalCode: addr.postalCode || null,
        landmark: addr.landmark || null,
        npWarehouseNum: addr.npWarehouseNum || null,
        npPoshtamatNum: addr.npPoshtamatNum || null,
        pickupPointText: addr.pickupPointText || null,
        deliveryMethod: addr.deliveryMethod || 'address',
      },
    });
    return NextResponse.json(address, { status: 201 });
  }

  // Update address
  if (body.action === 'updateAddress') {
    if (!body.addressId || !UUID_RE.test(body.addressId)) {
      return NextResponse.json({ error: 'Невалідний addressId' }, { status: 400 });
    }
    // Verify address exists + belongs to this client (prevents cross-client edit)
    const exists = await prisma.clientAddress.findFirst({ where: { id: body.addressId, clientId: id } });
    if (!exists) return NextResponse.json({ error: 'Адресу не знайдено' }, { status: 404 });
    const addr = body.address;
    // Злиті значення: існуючі поля, перекриті переданими змінами.
    const merged = {
      country: addr.country !== undefined ? addr.country : exists.country,
      city: addr.city !== undefined ? addr.city : exists.city,
      street: addr.street !== undefined ? (addr.street || null) : exists.street,
      building: addr.building !== undefined ? (addr.building || null) : exists.building,
      apartment: addr.apartment !== undefined ? (addr.apartment || null) : exists.apartment,
      postalCode: addr.postalCode !== undefined ? (addr.postalCode || null) : exists.postalCode,
      landmark: addr.landmark !== undefined ? (addr.landmark || null) : exists.landmark,
      npWarehouseNum: addr.npWarehouseNum !== undefined ? (addr.npWarehouseNum || null) : exists.npWarehouseNum,
      pickupPointText: addr.pickupPointText !== undefined ? (addr.pickupPointText || null) : exists.pickupPointText,
      deliveryMethod: addr.deliveryMethod !== undefined ? addr.deliveryMethod : exists.deliveryMethod,
    };
    // ТЗ docx 26.07.26 (п.1): якщо цю адресу вже використовує ЗАМОРОЖЕНА посилка
    // (статус не «Створена») І дані реально змінюються — НЕ мутуємо спільний
    // запис, а створюємо НОВИЙ (стара посилка лишається з оригінальними даними;
    // викликач лінкує новий id). Якщо змін немає — повертаємо наявний (без
    // дубля). Для не-заморожених адрес оновлюємо на місці, як і раніше.
    const ADDR_KEYS = ['country', 'city', 'street', 'building', 'apartment',
      'postalCode', 'landmark', 'npWarehouseNum', 'pickupPointText', 'deliveryMethod'] as const;
    const changed = ADDR_KEYS.some(k => merged[k] !== (exists as Record<string, unknown>)[k]);
    const usedByFrozen = await prisma.parcel.count({
      where: {
        deletedAt: null, status: { not: 'draft' },
        OR: [{ senderAddressId: body.addressId }, { receiverAddressId: body.addressId }],
      },
    });
    let saved;
    if (usedByFrozen > 0) {
      saved = changed
        ? await prisma.clientAddress.create({ data: { clientId: id, ...merged, isDefault: false } })
        : exists;
    } else {
      saved = await prisma.clientAddress.update({ where: { id: body.addressId }, data: merged });
      // ТЗ docx 30.12.26 (п.1): змінене місто Отримувача — і в назвах посилок на цю адресу.
      if (merged.city !== exists.city) await syncDraftTitlesCity(prisma, body.addressId, merged.city);
    }
    return NextResponse.json(saved);
  }

  // Delete address
  if (body.action === 'deleteAddress') {
    if (!body.addressId || !UUID_RE.test(body.addressId)) {
      return NextResponse.json({ error: 'Невалідний addressId' }, { status: 400 });
    }
    const exists = await prisma.clientAddress.findFirst({ where: { id: body.addressId, clientId: id } });
    if (!exists) return NextResponse.json({ error: 'Адресу не знайдено' }, { status: 404 });
    // Block deletion if used in active (non-final) parcels — otherwise we lose
    // delivery info on shipments still in transit.
    const usedIn = await prisma.parcel.count({
      where: {
        deletedAt: null,
        status: { notIn: ['delivered_ua', 'delivered_eu', 'returned'] },
        OR: [{ senderAddressId: body.addressId }, { receiverAddressId: body.addressId }],
      },
    });
    if (usedIn > 0) {
      return NextResponse.json(
        { error: `Адреса використовується в ${usedIn} активних посилках. Спочатку завершіть або переприв'яжіть їх.` },
        { status: 409 }
      );
    }
    await prisma.clientAddress.delete({ where: { id: body.addressId } });
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'Невідома дія' }, { status: 400 });
}

// DELETE /api/clients/[id] — soft delete (admin only)
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireRole(ADMIN_ROLES);
  if (!guard.ok) return guard.response;
  const userId = guard.user.userId;

  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });

  const client = await prisma.client.findFirst({ where: { id, deletedAt: null } });
  if (!client) {
    return NextResponse.json({ error: 'Клієнта не знайдено' }, { status: 404 });
  }

  await prisma.client.update({
    where: { id },
    data: { deletedAt: new Date() },
  });

  logger.audit('client.deleted', { clientId: id, phone: client.phone, userId });
  await writeAuditLog({
    event: 'client.deleted',
    actorId: userId,
    subjectId: id,
    subjectType: 'client',
    payload: { phone: client.phone, lastName: client.lastName, firstName: client.firstName },
  });

  return NextResponse.json({ success: true });
}
