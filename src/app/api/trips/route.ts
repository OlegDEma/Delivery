import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import { requireRole, requireStaff } from '@/lib/auth/guards';
import { JOURNEY_TRIP_MUTATION_ROLES } from '@/lib/constants/roles';
import { autoAdvanceTrips } from '@/lib/services/trip-status';
import { linkOrphanDraftParcels } from '@/lib/parcels/nearest-trip';

// GET /api/trips — staff can view
export async function GET(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;

  // ТЗ L3e: ліниво авто-переводимо статуси рейсів за датою перед видачею списку.
  await autoAdvanceTrips();

  const { searchParams } = new URL(request.url);
  const status = searchParams.get('status');
  const country = searchParams.get('country');

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const where: any = {};
  if (status) where.status = status;
  if (country) where.country = country;

  // ТЗ docx 08.08.26: Водій бачить лише СВОЇ майбутні/текучі рейси.
  // ТЗ docx 27.11.26: рейси тепер завершуються самі (за розкладом), а з посилками поїздки
  // працюють до завершення ПОЇЗДКИ — тож водій бачить рейси незавершених поїздок (рейс до
  // країни, що вже «Завершений», лишається видимим до кінця поїздки).
  if (guard.user.role === 'driver_courier') {
    where.AND = [
      {
        OR: [
          { journey: { status: { in: ['planned', 'in_progress'] } } },
          { journeyId: null, status: { in: ['planned', 'in_progress'] } },
        ],
      },
      { OR: [{ assignedCourierId: guard.user.userId }, { secondCourierId: guard.user.userId }] },
    ];
  }

  // ТЗ docx 23.12.26 (п.2): найближчі заплановані рейси мають бути у списку завжди. Раніше
  // бралися 50 НАЙПІЗНІШИХ — при циклічних поїздках на рік уперед найближчі не потрапляли.
  // Тепер: усі від «два тижні тому» і далі + 50 останніх старіших.
  const recentFrom = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  const include = {
      assignedCourier: { select: { id: true, fullName: true } },
      secondCourier: { select: { id: true, fullName: true } },
      // ТЗ docx 02.07.26 (D11): passengers — щоб попереджати при заниженні місць.
      _count: { select: { parcels: true, routeTasks: true, passengers: true } },
      // ТЗ docx 15.10.26: рамки «рейси одного тижня» рахуються від виїзду поїздки з
      // України — беремо дату її рейсу UA→EU (journeys.departure_date не оновлюється,
      // коли рейс переносять кнопкою «Редагувати» на /trips).
      journey: {
        select: {
          departureDate: true,
          trips: {
            where: { direction: 'ua_to_eu' },
            orderBy: { departureDate: 'asc' },
            take: 1,
            select: { departureDate: true },
          },
        },
      },
  } satisfies Prisma.TripInclude;
  const [upcoming, past] = await Promise.all([
    prisma.trip.findMany({
      where: { AND: [where, { departureDate: { gte: recentFrom } }] },
      include,
      orderBy: { departureDate: 'desc' },
    }),
    prisma.trip.findMany({
      where: { AND: [where, { departureDate: { lt: recentFrom } }] },
      include,
      orderBy: { departureDate: 'desc' },
      take: 50,
    }),
  ]);

  return NextResponse.json([...upcoming, ...past]);
}

// POST /api/trips — admins and drivers (logistics roles)
export async function POST(request: NextRequest) {
  // ТЗ docx 11.08.26 (N6): створювати рейси може ЛИШЕ Суперадмін
  // (ні водій, ні працівник складу, ні касир, ні адмін).
  const guard = await requireRole(JOURNEY_TRIP_MUTATION_ROLES);
  if (!guard.ok) return guard.response;
  const userId = guard.user.userId;

  let body;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: 'Очікується JSON body' }, { status: 400 }); }
  const { direction, country, departureDate, arrivalDate, assignedCourierId, secondCourierId, notes, passengerCapacity } = body;

  if (!direction || !country || !departureDate) {
    return NextResponse.json({ error: 'Напрямок, країна та дата обовʼязкові' }, { status: 400 });
  }
  if (!['eu_to_ua', 'ua_to_eu'].includes(direction)) {
    return NextResponse.json({ error: 'Невалідний напрямок (eu_to_ua/ua_to_eu)' }, { status: 400 });
  }
  if (!['UA', 'NL', 'AT', 'DE'].includes(country)) {
    return NextResponse.json({ error: 'Невалідна країна (UA/NL/AT/DE)' }, { status: 400 });
  }
  if (Number.isNaN(new Date(departureDate).getTime())) {
    return NextResponse.json({ error: 'Невалідна дата відправлення' }, { status: 400 });
  }
  if (arrivalDate && Number.isNaN(new Date(arrivalDate).getTime())) {
    return NextResponse.json({ error: 'Невалідна дата прибуття' }, { status: 400 });
  }

  const trip = await prisma.trip.create({
    data: {
      direction,
      country,
      departureDate: new Date(departureDate),
      arrivalDate: arrivalDate ? new Date(arrivalDate) : null,
      assignedCourierId: assignedCourierId || null,
      secondCourierId: secondCourierId || null,
      notes: notes || null,
      passengerCapacity: typeof passengerCapacity === 'number' && passengerCapacity >= 0 ? passengerCapacity : 0,
      createdById: userId,
    },
    include: {
      assignedCourier: { select: { fullName: true } },
      _count: { select: { parcels: true } },
    },
  });

  // ТЗ docx 04.10.26: «Створені» посилки без рейсу — до найближчого рейсу.
  await linkOrphanDraftParcels();

  return NextResponse.json(trip, { status: 201 });
}
