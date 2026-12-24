import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import type { Country, Prisma, TripStatus } from '@/generated/prisma/client';
import { requireRole, requireStaff } from '@/lib/auth/guards';
import { JOURNEY_TRIP_MUTATION_ROLES } from '@/lib/constants/roles';
import { autoAdvanceTrips } from '@/lib/services/trip-status';
import { lockIfJourneyCompleted } from '@/lib/trips/completed-lock';
import { linkOrphanDraftParcels } from '@/lib/parcels/nearest-trip';

// GET /api/journeys — staff only
export async function GET() {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;

  // ТЗ L3e: авто-перехід статусів рейсів за датою перед видачею.
  await autoAdvanceTrips();

  // ТЗ docx 08.08.26: Водій бачить лише СВОЇ майбутні/текучі поїздки (не завершені).
  const isDriver = guard.user.role === 'driver_courier';
  const driverWhere = isDriver
    ? {
        status: { in: ['planned', 'in_progress'] as TripStatus[] },
        // ТЗ docx 18.08.26: водій, закріплений за РЕЙСОМ поїздки, теж бачить цю поїздку —
        // консистентно зі скоупом «Рейси» (той фільтрує за кур'єрами рейсу, а не поїздки).
        OR: [
          { assignedCourierId: guard.user.userId },
          { secondCourierId: guard.user.userId },
          { trips: { some: { OR: [{ assignedCourierId: guard.user.userId }, { secondCourierId: guard.user.userId }] } } },
        ],
      }
    : {};

  // ТЗ docx 23.12.26 (п.2): найближчі заплановані поїздки мають бути у списку завжди (раніше
  // бралися 50 найпізніших) — усі від «два тижні тому» і далі + 50 останніх старіших.
  const recentFrom = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  const include = {
      assignedCourier: { select: { id: true, fullName: true } },
      secondCourier: { select: { id: true, fullName: true } },
      trips: {
        select: {
          id: true, direction: true, status: true, departureDate: true,
          // ТЗ docx 27.11.26: рамки рейсу (початок/завершення) — за датами виїзду й прибуття.
          arrivalDate: true, country: true,
          _count: { select: { parcels: true } },
        },
      },
      _count: { select: { trips: true } },
  } satisfies Prisma.JourneyInclude;
  const [upcoming, past] = await Promise.all([
    prisma.journey.findMany({
      where: { AND: [driverWhere, { departureDate: { gte: recentFrom } }] },
      include,
      orderBy: { departureDate: 'desc' },
    }),
    prisma.journey.findMany({
      where: { AND: [driverWhere, { departureDate: { lt: recentFrom } }] },
      include,
      orderBy: { departureDate: 'desc' },
      take: 50,
    }),
  ]);

  return NextResponse.json([...upcoming, ...past]);
}

// ТЗ docx 14.05.26: створення поїздки по датах АБО по днях тижня + циклічність.
const WEEKDAY_TO_DOW: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

/** Перша дата ≥ from, що припадає на потрібний день тижня (0=Нд..6=Сб). */
function nextWeekdayOnOrAfter(from: Date, dow: number): Date {
  const d = new Date(from);
  const diff = (dow - d.getDay() + 7) % 7;
  d.setDate(d.getDate() + diff);
  return d;
}

function addDays(d: Date, days: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + days);
  return r;
}

const CYCLIC_WEEKS: Record<string, number> = { '3m': 13, '6m': 26, '1y': 52 };
/** ТЗ docx 23.12.26 (п.1): повторення щотижня (1) або через тиждень (2). */
const CYCLIC_INTERVALS = [1, 2];

// POST /api/journeys — create journey(s) + auto-create 2 trips each (logistics roles)
export async function POST(request: NextRequest) {
  const guard = await requireRole(JOURNEY_TRIP_MUTATION_ROLES);
  if (!guard.ok) return guard.response;
  // ТЗ docx 08.08.26: Водію заборонено створювати/редагувати/видаляти поїздки.
  if (guard.user.role === 'driver_courier') {
    return NextResponse.json({ error: 'Водію заборонено змінювати поїздки' }, { status: 403 });
  }
  const user = { id: guard.user.userId };

  let body;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: 'Очікується JSON body' }, { status: 400 }); }
  const {
    country, scheduleMode,
    departureDate, euArrivalDate, euReturnDate, endDate,
    weekdays, weekdayStart,
    cyclic, cyclicPeriod, cyclicEveryWeeks,
  } = body;

  if (!country || !['UA', 'NL', 'AT', 'DE'].includes(country)) {
    return NextResponse.json({ error: 'Невалідна країна (UA/NL/AT/DE)' }, { status: 400 });
  }

  // ТЗ docx 21.08.26: пасажирські місця задаються на поїздку (успадковуються рейсами).
  const passengerCapacity = Math.max(0, Math.trunc(Number(body.passengerCapacity)) || 0);

  // ── Базовий тиждень: 4 дати (виїзд UA → приїзд EU → виїзд EU → приїзд UA) ──
  let baseDeparture: Date;
  let baseEuArrival: Date | null = null;
  let baseEuReturn: Date | null = null;
  let baseEnd: Date | null = null;

  if (scheduleMode === 'weekdays') {
    // ТЗ L3b: створення по днях тижня. Прив'язка — «Перший тиждень з».
    const anchor = weekdayStart ? new Date(weekdayStart) : new Date();
    if (Number.isNaN(anchor.getTime())) {
      return NextResponse.json({ error: 'Невалідна дата початку (тиждень з)' }, { status: 400 });
    }
    const depWd = weekdays?.departure;
    if (!depWd || !(depWd in WEEKDAY_TO_DOW)) {
      return NextResponse.json({ error: 'Оберіть день тижня виїзду з України' }, { status: 400 });
    }
    baseDeparture = nextWeekdayOnOrAfter(anchor, WEEKDAY_TO_DOW[depWd]);
    if (weekdays?.euArrival in WEEKDAY_TO_DOW) baseEuArrival = nextWeekdayOnOrAfter(baseDeparture, WEEKDAY_TO_DOW[weekdays.euArrival]);
    const afterArrival = baseEuArrival ?? baseDeparture;
    if (weekdays?.euReturn in WEEKDAY_TO_DOW) baseEuReturn = nextWeekdayOnOrAfter(afterArrival, WEEKDAY_TO_DOW[weekdays.euReturn]);
    const afterReturn = baseEuReturn ?? afterArrival;
    if (weekdays?.end in WEEKDAY_TO_DOW) baseEnd = nextWeekdayOnOrAfter(afterReturn, WEEKDAY_TO_DOW[weekdays.end]);
  } else {
    // Режим по датах.
    if (!departureDate) {
      return NextResponse.json({ error: 'Дата виїзду обов\'язкова' }, { status: 400 });
    }
    for (const [field, val] of [
      ['departureDate', departureDate], ['euArrivalDate', euArrivalDate],
      ['euReturnDate', euReturnDate], ['endDate', endDate],
    ]) {
      if (val && Number.isNaN(new Date(val as string).getTime())) {
        return NextResponse.json({ error: `Невалідна дата: ${field}` }, { status: 400 });
      }
    }
    baseDeparture = new Date(departureDate);
    baseEuArrival = euArrivalDate ? new Date(euArrivalDate) : null;
    baseEuReturn = euReturnDate ? new Date(euReturnDate) : null;
    baseEnd = endDate ? new Date(endDate) : null;
  }

  // ── Кількість поїздок: 1 (без циклічності) або N за періодом ──
  // ТЗ docx 23.12.26 (п.1): «Повторювати через тиждень» — той самий період, крок два тижні.
  const everyWeeks = cyclicEveryWeeks === undefined ? 1 : Number(cyclicEveryWeeks);
  if (cyclic && !CYCLIC_INTERVALS.includes(everyWeeks)) {
    return NextResponse.json({ error: 'Циклічність: щотижня або через тиждень' }, { status: 400 });
  }
  const repeats = cyclic ? Math.ceil((CYCLIC_WEEKS[cyclicPeriod as string] ?? 13) / everyWeeks) : 1;

  // Створюємо поїздки одну за одною (дати зсуваються на 7×крок×k днів).
  // Водії/транспорт/примітки тут НЕ заповнюються (ТЗ L3d: «друга частина» —
  // вноситься при відкритті вже створеної поїздки).
  const created = [];
  for (let k = 0; k < repeats; k++) {
    const shift = k * 7 * everyWeeks;
    const dep = addDays(baseDeparture, shift);
    const euArr = baseEuArrival ? addDays(baseEuArrival, shift) : null;
    const euRet = baseEuReturn ? addDays(baseEuReturn, shift) : null;
    const end = baseEnd ? addDays(baseEnd, shift) : null;

    const journey = await prisma.journey.create({
      data: {
        country: country as Country,
        departureDate: dep,
        euArrivalDate: euArr,
        euReturnDate: euRet,
        endDate: end,
        passengerCapacity,
        createdById: user.id,
      },
    });
    await prisma.trip.createMany({
      data: [
        { direction: 'ua_to_eu', country: country as Country, departureDate: dep, arrivalDate: euArr, journeyId: journey.id, passengerCapacity, createdById: user.id },
        { direction: 'eu_to_ua', country: country as Country, departureDate: euRet ?? dep, arrivalDate: end, journeyId: journey.id, passengerCapacity, createdById: user.id },
      ],
    });
    created.push(journey);
  }

  // ТЗ docx 04.10.26: «Створені» посилки без рейсу — до найближчого рейсу.
  await linkOrphanDraftParcels();

  return NextResponse.json({ count: created.length, first: created[0] }, { status: 201 });
}

// PATCH /api/journeys?id=xxx — logistics roles only
export async function PATCH(request: NextRequest) {
  const guard = await requireRole(JOURNEY_TRIP_MUTATION_ROLES);
  if (!guard.ok) return guard.response;
  // ТЗ docx 08.08.26: Водію заборонено створювати/редагувати/видаляти поїздки.
  if (guard.user.role === 'driver_courier') {
    return NextResponse.json({ error: 'Водію заборонено змінювати поїздки' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id обов\'язковий' }, { status: 400 });

  let body;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: 'Очікується JSON body' }, { status: 400 }); }

  // ТЗ docx 27.11.26: завершену поїздку змінює лише Суперадмін (цей маршрут і так лише для
  // нього — JOURNEY_TRIP_MUTATION_ROLES); перевірка — на випадок розширення ролей.
  const lockedJ = await lockIfJourneyCompleted(id, guard.user.role);
  if (lockedJ) return lockedJ;
  // ТЗ docx 27.11.26: статус поїздки — лише автоматично за розкладом.
  if (body?.status !== undefined) {
    return NextResponse.json({ error: 'Статус поїздки змінюється автоматично за розкладом.' }, { status: 400 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = {};
  if (body.assignedCourierId !== undefined) data.assignedCourierId = body.assignedCourierId || null;
  if (body.secondCourierId !== undefined) data.secondCourierId = body.secondCourierId || null;
  if (body.euArrivalDate !== undefined) data.euArrivalDate = body.euArrivalDate ? new Date(body.euArrivalDate) : null;
  if (body.euReturnDate !== undefined) data.euReturnDate = body.euReturnDate ? new Date(body.euReturnDate) : null;
  if (body.endDate !== undefined) data.endDate = body.endDate ? new Date(body.endDate) : null;
  // ТЗ L3d: транспорт — «друга частина», вноситься при редагуванні поїздки.
  if (body.vehicleInfo !== undefined) data.vehicleInfo = body.vehicleInfo || null;
  // ТЗ docx 08.08.26: вибір ТЗ зі списку — зберігаємо vehicleId + виводимо vehicleInfo.
  if (body.vehicleId !== undefined) {
    if (body.vehicleId) {
      const v = await prisma.vehicle.findUnique({ where: { id: body.vehicleId }, select: { brand: true, model: true, regNumber: true } });
      if (!v) return NextResponse.json({ error: 'Транспорт не знайдено' }, { status: 404 });
      data.vehicleId = body.vehicleId;
      data.vehicleInfo = `${v.brand} ${v.model} · ${v.regNumber}`;
    } else {
      data.vehicleId = null;
      data.vehicleInfo = null;
    }
  }
  // ТЗ docx 21.08.26: пасажирські місця — на поїздку (синкаються на рейси нижче).
  if (body.passengerCapacity !== undefined) data.passengerCapacity = Math.max(0, Math.trunc(Number(body.passengerCapacity)) || 0);
  if (body.notes !== undefined) data.notes = body.notes || null;

  const updated = await prisma.journey.update({
    where: { id },
    data,
    include: { trips: true },
  });

  // Синк статус/водіїв/транспорту на дочірні рейси.
  if (
    body.status !== undefined || body.assignedCourierId !== undefined ||
    body.secondCourierId !== undefined || body.vehicleInfo !== undefined ||
    body.vehicleId !== undefined || body.passengerCapacity !== undefined
  ) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tripSync: any = {};
    if (body.assignedCourierId !== undefined) tripSync.assignedCourierId = body.assignedCourierId || null;
    if (body.secondCourierId !== undefined) tripSync.secondCourierId = body.secondCourierId || null;
    if (body.vehicleInfo !== undefined) tripSync.vehicleInfo = body.vehicleInfo || null;
    // ТЗ docx 08.08.26: синк вибраного ТЗ (id + похідний текст) на рейси.
    if (body.vehicleId !== undefined) {
      tripSync.vehicleId = data.vehicleId ?? null;
      tripSync.vehicleInfo = data.vehicleInfo ?? null;
    }
    // ТЗ docx 21.08.26: місткість поїздки успадковується кожним рейсом.
    if (body.passengerCapacity !== undefined) tripSync.passengerCapacity = data.passengerCapacity;
    if (Object.keys(tripSync).length > 0) {
      await prisma.trip.updateMany({ where: { journeyId: id }, data: tripSync });
    }
  }

  return NextResponse.json(updated);
}

// DELETE /api/journeys?id=xxx — ТЗ docx 20.06.26: видалити поїздку разом з
// усіма прив'язаними рейсами. Посилки НЕ видаляємо — лише відв'язуємо від
// рейсів (tripId=null), щоб не втратити дані. RouteTask/Passenger рейсу
// (обов'язковий FK) видаляються разом з рейсами.
export async function DELETE(request: NextRequest) {
  const guard = await requireRole(JOURNEY_TRIP_MUTATION_ROLES);
  if (!guard.ok) return guard.response;
  // ТЗ docx 08.08.26: Водію заборонено створювати/редагувати/видаляти поїздки.
  if (guard.user.role === 'driver_courier') {
    return NextResponse.json({ error: 'Водію заборонено змінювати поїздки' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'id обов\'язковий' }, { status: 400 });

  const journey = await prisma.journey.findUnique({ where: { id }, select: { id: true } });
  if (!journey) return NextResponse.json({ error: 'Поїздку не знайдено' }, { status: 404 });

  const trips = await prisma.trip.findMany({ where: { journeyId: id }, select: { id: true, status: true } });
  // ТЗ docx 08.08.26: завершену поїздку (усі рейси завершені) видаляти заборонено.
  if (trips.length > 0 && trips.every((t) => t.status === 'completed')) {
    return NextResponse.json({ error: 'Завершену поїздку видаляти заборонено' }, { status: 403 });
  }
  const tripIds = trips.map(t => t.id);

  await prisma.$transaction(async (tx) => {
    if (tripIds.length > 0) {
      // Посилки — зберігаємо, лише відв'язуємо.
      await tx.parcel.updateMany({ where: { tripId: { in: tripIds } }, data: { tripId: null, journeyNumber: null } });
      // Дочірні сутності рейсу з обов'язковим tripId — видаляємо.
      await tx.routeTask.deleteMany({ where: { tripId: { in: tripIds } } });
      await tx.passenger.deleteMany({ where: { tripId: { in: tripIds } } });
      await tx.trip.deleteMany({ where: { journeyId: id } });
    }
    await tx.journey.delete({ where: { id } });
  });

  return NextResponse.json({ success: true });
}
