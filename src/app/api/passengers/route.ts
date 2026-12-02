import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireStaff, requireRole } from '@/lib/auth/guards';
import { ADMIN_ROLES, PAYMENT_ACCEPT_ROLES } from '@/lib/constants/roles';
import { normalizePhone } from '@/lib/utils/phone';
import { capitalize } from '@/lib/utils/format';
import { z } from 'zod';
import { parseBody } from '@/lib/validators';
import { isUuid } from '@/lib/validators/common';
import { logger } from '@/lib/logger';
import { lockIfTripCompleted } from '@/lib/trips/completed-lock';

const passengerCreateSchema = z.object({
  tripId: z.string().uuid(),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  phone: z.string().trim().min(5).max(30),
  seatNumber: z.number().int().min(1).max(99).nullable().optional(),
  pickupAddress: z.string().trim().max(500).nullable().optional(),
  dropoffAddress: z.string().trim().max(500).nullable().optional(),
  price: z.number().min(0).max(99999).nullable().optional(),
  currency: z.enum(['EUR', 'UAH', 'USD']).default('EUR'),
  isPaid: z.boolean().default(false),
  notes: z.string().trim().max(1000).nullable().optional(),
});

// ТЗ docx 20.08.26: редагування наявного пасажира (усі поля опційні).
// Аудит 01.10.26 (ТЗ 23.08 п.4 «дозволити водію прийом оплати у пасажира»):
// `.partial()` у zod 4 НЕ прибирає `.default()`, тож у розпарсеному body завжди
// з'являлись `currency` і `isPaid`. Через це перевірка «водій змінює лише isPaid»
// (`onlyPayment`) ніколи не була true — водій і касир отримували 403, а в адміна
// клік «Прийняти оплату» тихо скидав валюту на EUR. Тому в схемі оновлення
// defaults прибрані явно.
const passengerUpdateSchema = passengerCreateSchema
  .omit({ tripId: true, currency: true, isPaid: true })
  .extend({
    currency: z.enum(['EUR', 'UAH', 'USD']).optional(),
    isPaid: z.boolean().optional(),
  })
  .partial();

// GET /api/passengers?tripId=...
// За замовчуванням повертає пасажирів майбутніх та нещодавніх рейсів.
export async function GET(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;

  const { searchParams } = new URL(request.url);
  const tripId = searchParams.get('tripId');

  if (tripId) {
    const [trip, passengers] = await Promise.all([
      prisma.trip.findUnique({
        where: { id: tripId },
        select: {
          id: true, direction: true, country: true,
          departureDate: true, arrivalDate: true, status: true,
          passengerCapacity: true,
          assignedCourier: { select: { fullName: true } },
        },
      }),
      prisma.passenger.findMany({
        where: { tripId, deletedAt: null },
        orderBy: [{ seatNumber: 'asc' }, { createdAt: 'asc' }],
        include: {
          createdBy: { select: { fullName: true } },
        },
      }),
    ]);

    if (!trip) {
      return NextResponse.json({ error: 'Рейс не знайдено' }, { status: 404 });
    }

    return NextResponse.json({
      trip,
      passengers: passengers.map((p) => ({
        ...p,
        price: p.price != null ? Number(p.price) : null,
      })),
      stats: {
        capacity: trip.passengerCapacity,
        occupied: passengers.length,
        free: Math.max(0, trip.passengerCapacity - passengers.length),
      },
    });
  }

  // Без tripId — зведення по рейсах. Беремо всі майбутні рейси, плюс
  // недавні (7 днів) з пасажирами, щоб було видно хто сьогодні-вчора їхав.
  const weekAgo = new Date();
  weekAgo.setDate(weekAgo.getDate() - 7);

  const baseOr = [
    { departureDate: { gte: new Date() } },
    { passengers: { some: { deletedAt: null } }, departureDate: { gte: weekAgo } },
  ];
  // ТЗ docx 08.08.26: Водій бачить лише рейси СВОЇХ поїздок.
  const isDriver = guard.user.role === 'driver_courier';
  const where = isDriver
    ? { AND: [{ OR: baseOr }, { OR: [{ assignedCourierId: guard.user.userId }, { secondCourierId: guard.user.userId }] }] }
    : { OR: baseOr };

  const trips = await prisma.trip.findMany({
    where,
    orderBy: { departureDate: 'asc' },
    select: {
      id: true, direction: true, country: true,
      departureDate: true, arrivalDate: true, status: true,
      passengerCapacity: true,
      assignedCourier: { select: { fullName: true } },
      _count: { select: { passengers: { where: { deletedAt: null } } } },
    },
  });

  return NextResponse.json({
    trips: trips.map((t) => ({
      ...t,
      occupied: t._count.passengers,
      free: Math.max(0, t.passengerCapacity - t._count.passengers),
    })),
  });
}

// POST /api/passengers — створити пасажира на рейсі. Admin/staff.
export async function POST(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const userId = guard.user.userId;

  const parsed = await parseBody(request, passengerCreateSchema);
  if (parsed instanceof NextResponse) return parsed;
  const body = parsed;

  // ТЗ docx 23.08.26 (п.3): обовʼязкові поля пасажира — Прізвище, Імʼя, телефон,
  // місце, вартість, місце посадки, місце висадки. Перевіряємо і на сервері, щоб
  // неповний запис не міг зʼявитись в обхід форми.
  const missing: string[] = [];
  if (body.seatNumber == null) missing.push('місце');
  if (body.price == null) missing.push('вартість');
  if (!body.pickupAddress) missing.push('місце посадки');
  if (!body.dropoffAddress) missing.push('місце висадки');
  if (missing.length > 0) {
    return NextResponse.json(
      { error: `Заповніть обовʼязкові поля: ${missing.join(', ')}` },
      { status: 400 },
    );
  }

  // Перевіряємо що рейс існує і місце (якщо задано) не зайняте.
  const trip = await prisma.trip.findUnique({
    where: { id: body.tripId },
    select: { id: true, passengerCapacity: true, status: true },
  });
  if (!trip) {
    return NextResponse.json({ error: 'Рейс не знайдено' }, { status: 404 });
  }
  // ТЗ docx 03.11.26 (п.3): на завершений рейс пасажира не додати.
  if (trip.status === 'completed') {
    return NextResponse.json({ error: 'Рейс завершено — додавати пасажирів не можна.', tripCompleted: true }, { status: 409 });
  }

  if (body.seatNumber != null) {
    if (body.seatNumber > trip.passengerCapacity) {
      return NextResponse.json(
        { error: `Місце ${body.seatNumber} перевищує місткість рейсу (${trip.passengerCapacity})` },
        { status: 400 }
      );
    }
    const taken = await prisma.passenger.findFirst({
      where: { tripId: body.tripId, seatNumber: body.seatNumber, deletedAt: null },
    });
    if (taken) {
      return NextResponse.json({ error: `Місце ${body.seatNumber} вже зайняте` }, { status: 409 });
    }
  }

  const passenger = await prisma.passenger.create({
    data: {
      tripId: body.tripId,
      firstName: capitalize(body.firstName),
      lastName: capitalize(body.lastName),
      phone: body.phone,
      phoneNormalized: normalizePhone(body.phone),
      seatNumber: body.seatNumber ?? null,
      pickupAddress: body.pickupAddress || null,
      dropoffAddress: body.dropoffAddress || null,
      price: body.price ?? null,
      currency: body.currency,
      isPaid: body.isPaid,
      notes: body.notes || null,
      createdById: userId,
    },
  });

  logger.audit('passenger.created', {
    passengerId: passenger.id, tripId: body.tripId, userId,
  });

  return NextResponse.json({
    ...passenger,
    price: passenger.price != null ? Number(passenger.price) : null,
  }, { status: 201 });
}

/**
 * PATCH /api/passengers?id=... — редагувати пасажира.
 * ТЗ docx 20.08.26: повне редагування — лише адмін/суперадмін (+ аудит).
 * ТЗ docx 23.08.26 (п.4): Водій має право ПРИЙНЯТИ ОПЛАТУ — тобто змінити лише
 * `isPaid`; решта полів для нього лишається закритою.
 */
export async function PATCH(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;

  const id = new URL(request.url).searchParams.get('id');
  if (!id || !isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });

  const parsed = await parseBody(request, passengerUpdateSchema);
  if (parsed instanceof NextResponse) return parsed;
  const body = parsed;

  const isAdmin = (ADMIN_ROLES as string[]).includes(guard.user.role);
  if (!isAdmin) {
    const keys = Object.keys(body);
    const onlyPayment = keys.length > 0 && keys.every((k) => k === 'isPaid');
    const canAcceptPayment = (PAYMENT_ACCEPT_ROLES as string[]).includes(guard.user.role);
    if (!onlyPayment || !canAcceptPayment) {
      return NextResponse.json(
        { error: 'Змінювати дані пасажира може лише адміністратор. Водію доступна лише оплата.' },
        { status: 403 },
      );
    }
  }

  const existing = await prisma.passenger.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, tripId: true },
  });
  if (!existing) return NextResponse.json({ error: 'Пасажира не знайдено' }, { status: 404 });
  // ТЗ docx 03.11.26 (п.3): завершений рейс повністю заблоковано — жодних змін його даних.
  const lockedEdit = await lockIfTripCompleted(existing.tripId, guard.user.role);
  if (lockedEdit) return lockedEdit;

  // Якщо змінюють місце — перевіряємо, що воно не зайняте ІНШИМ пасажиром рейсу.
  if (body.seatNumber != null) {
    const trip = await prisma.trip.findUnique({ where: { id: existing.tripId }, select: { passengerCapacity: true } });
    if (trip && body.seatNumber > trip.passengerCapacity) {
      return NextResponse.json({ error: `Місце ${body.seatNumber} перевищує місткість (${trip.passengerCapacity})` }, { status: 400 });
    }
    const taken = await prisma.passenger.findFirst({
      where: { tripId: existing.tripId, seatNumber: body.seatNumber, deletedAt: null, id: { not: id } },
    });
    if (taken) return NextResponse.json({ error: `Місце ${body.seatNumber} вже зайняте` }, { status: 409 });
  }

  const updated = await prisma.passenger.update({
    where: { id },
    data: {
      ...(body.firstName !== undefined ? { firstName: capitalize(body.firstName) } : {}),
      ...(body.lastName !== undefined ? { lastName: capitalize(body.lastName) } : {}),
      ...(body.phone !== undefined ? { phone: body.phone, phoneNormalized: normalizePhone(body.phone) } : {}),
      ...(body.seatNumber !== undefined ? { seatNumber: body.seatNumber } : {}),
      ...(body.pickupAddress !== undefined ? { pickupAddress: body.pickupAddress || null } : {}),
      ...(body.dropoffAddress !== undefined ? { dropoffAddress: body.dropoffAddress || null } : {}),
      ...(body.price !== undefined ? { price: body.price ?? null } : {}),
      ...(body.currency !== undefined ? { currency: body.currency } : {}),
      ...(body.isPaid !== undefined ? { isPaid: body.isPaid } : {}),
      ...(body.notes !== undefined ? { notes: body.notes || null } : {}),
    },
  });

  // ТЗ docx 20.08.26: фіксація «що і коли» — аудит-лог із переліком змінених полів.
  logger.audit('passenger.updated', {
    passengerId: id, tripId: existing.tripId, userId: guard.user.userId,
    changedFields: Object.keys(body),
  });

  return NextResponse.json({ ...updated, price: updated.price != null ? Number(updated.price) : null });
}

// DELETE /api/passengers?id=... — soft delete (admin only)
export async function DELETE(request: NextRequest) {
  const guard = await requireRole(ADMIN_ROLES);
  if (!guard.ok) return guard.response;

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
  if (!isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });

  const exists = await prisma.passenger.findFirst({ where: { id, deletedAt: null }, select: { id: true, tripId: true } });
  if (!exists) return NextResponse.json({ error: 'Пасажира не знайдено' }, { status: 404 });
  // ТЗ docx 03.11.26 (п.3): завершений рейс повністю заблоковано — жодних змін його даних.
  const lockedDel = await lockIfTripCompleted(exists.tripId, guard.user.role);
  if (lockedDel) return lockedDel;

  await prisma.passenger.update({
    where: { id },
    data: { deletedAt: new Date() },
  });

  return NextResponse.json({ success: true });
}
