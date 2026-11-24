import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireRole, requireStaff } from '@/lib/auth/guards';
import { JOURNEY_TRIP_MUTATION_ROLES } from '@/lib/constants/roles';
import { isUuid } from '@/lib/validators/common';
import { applyTripStatusCascade } from '@/lib/services/trip-status';
import { ensureJourneyNumbersForTrip, moveParcelToTrip } from '@/lib/services/journey-numbering';
import { NOTE_ENTRIES_SELECT } from '@/lib/parcels/list-note';
import { isTripCompleted, tripLockedResponse } from '@/lib/trips/completed-lock';

// GET /api/trips/[id] — staff only
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });

  // ТЗ docx 11.10.26: перед показом добираємо номери посилок у поїздці (001…N).
  await ensureJourneyNumbersForTrip(id);

  const trip = await prisma.trip.findUnique({
    where: { id },
    include: {
      // ТЗ docx 11.10.26: посилки, що покинули рейс, лишають свій номер із приміткою
      // «Перенесена до рейсу …» — нумерація решти не зсувається.
      transfersOut: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, journeyNumber: true, createdAt: true,
          parcel: { select: { id: true, internalNumber: true, tripId: true } },
          toTrip: { select: { id: true, direction: true, country: true, departureDate: true } },
        },
      },
      assignedCourier: { select: { id: true, fullName: true } },
      secondCourier: { select: { id: true, fullName: true } },
      createdBy: { select: { fullName: true } },
      parcels: {
        where: { deletedAt: null },
        include: {
          sender: { select: { firstName: true, lastName: true, phone: true } },
          receiver: { select: { firstName: true, lastName: true, phone: true } },
          // ТЗ docx 11.10.26 (п.2): для друку списку рейсу — місто/вулиця/№ дому/індекс.
          senderAddress: { select: { country: true, city: true, street: true, building: true, postalCode: true, npWarehouseNum: true } },
          receiverAddress: { select: { country: true, city: true, street: true, building: true, postalCode: true, npWarehouseNum: true } },
          // ТЗ docx 04.10.26: «Створена клієнтом/водієм/…».
          createdBy: { select: { role: true } },
          collectionPoint: {
            select: { id: true, name: true, city: true, address: true },
          },
          // ТЗ docx 26.10.26: нотатки посилки — для стовпчика «Примітки» друку списку.
          statusHistory: NOTE_ENTRIES_SELECT,
          // ТЗ docx 19.11.26: «Опис місця (місць)» у друку списку рейсу.
          places: { orderBy: { placeNumber: 'asc' }, select: { placeNumber: true, description: true } },
        },
        orderBy: [{ journeyNumber: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      },
      // ТЗ docx 12.10.26 «Логістика/Рейси»: у рейсі показуємо не лише посилки, а й пасажирів.
      passengers: {
        where: { deletedAt: null },
        orderBy: [{ seatNumber: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
        select: {
          id: true, firstName: true, lastName: true, phone: true, seatNumber: true,
          pickupAddress: true, dropoffAddress: true, isPaid: true,
        },
      },
      _count: { select: { parcels: true, routeTasks: true } },
    },
  });

  if (!trip) return NextResponse.json({ error: 'Рейс не знайдено' }, { status: 404 });
  return NextResponse.json(trip);
}

// PATCH /api/trips/[id] — logistics roles only
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // ТЗ docx 11.08.26 (N6): редагувати рейси може ЛИШЕ Суперадмін.
  const guard = await requireRole(JOURNEY_TRIP_MUTATION_ROLES);
  if (!guard.ok) return guard.response;
  const user = { id: guard.user.userId };

  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });
  let body;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: 'Очікується JSON body' }, { status: 400 }); }

  // ТЗ docx 08.08.26: ЗАВЕРШЕНИЙ рейс редагувати заборонено (дати/місця/нотатки/водії).
  // Зміну статусу (ручне виправлення) лишаємо дозволеною.
  // ТЗ docx 03.11.26 (п.3): завершений рейс повністю заблоковано — жодних змін його даних.
  // Будь-яке поле, крім статусу (прибрати посилку, водії, дати, місця, нотатки…). Статус
  // лишається — Суперадмін може відкрити рейс назад, щоб щось виправити.
  if (Object.keys(body ?? {}).some((f) => f !== 'status')) {
    const cur = await prisma.trip.findUnique({ where: { id }, select: { status: true } });
    if (isTripCompleted(cur?.status)) return tripLockedResponse();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = {};
  if (body.status !== undefined) {
    data.status = body.status;
    // Каскад статусу рейсу на посилки — спільна логіка (та сама, що й для
    // авто-переходу за датою, ТЗ L3e). Ручна зміна — будь-який статус.
    if (body.status === 'in_progress' || body.status === 'completed') {
      const note = body.status === 'in_progress'
        ? 'Рейс розпочав рух'
        : 'Рейс завершено, посилка на складі';
      await applyTripStatusCascade(id, body.status, user.id, note);
    }
  }
  // Validate courier IDs exist before assigning to avoid Prisma FK 500.
  for (const field of ['assignedCourierId', 'secondCourierId'] as const) {
    if (body[field] !== undefined && body[field]) {
      const u = await prisma.profile.findUnique({ where: { id: body[field] }, select: { id: true } });
      if (!u) return NextResponse.json({ error: 'Кур\'єра не знайдено' }, { status: 404 });
    }
  }
  if (body.assignedCourierId !== undefined) data.assignedCourierId = body.assignedCourierId || null;
  if (body.secondCourierId !== undefined) data.secondCourierId = body.secondCourierId || null;
  // ТЗ docx 29.06.26 «Рейси»: дозволяємо редагувати дату рейсу.
  if (body.departureDate !== undefined && body.departureDate) {
    const d = new Date(body.departureDate);
    if (Number.isNaN(d.getTime())) {
      return NextResponse.json({ error: 'Невалідна дата виїзду' }, { status: 400 });
    }
    data.departureDate = d; // departureDate — NOT NULL, порожнє значення ігноруємо
  }
  if (body.arrivalDate !== undefined) {
    if (body.arrivalDate) {
      const d = new Date(body.arrivalDate);
      if (Number.isNaN(d.getTime())) {
        return NextResponse.json({ error: 'Невалідна дата прибуття' }, { status: 400 });
      }
      data.arrivalDate = d;
    } else {
      data.arrivalDate = null;
    }
  }
  if (body.notes !== undefined) data.notes = body.notes || null;
  if (body.passengerCapacity !== undefined) {
    const n = Number(body.passengerCapacity);
    data.passengerCapacity = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }

  // Assign parcel to trip
  if (body.addParcelId) {
    await moveParcelToTrip({ parcelId: body.addParcelId, toTripId: id, userId: user.id });
    const trip = await prisma.trip.findUnique({ where: { id }, include: { _count: { select: { parcels: true } } } });
    return NextResponse.json(trip);
  }

  // Remove parcel from trip
  if (body.removeParcelId) {
    // ТЗ docx 11.10.26: номер у поїздці лишається за рядком «Прибрана з рейсу».
    await moveParcelToTrip({ parcelId: body.removeParcelId, toTripId: null, userId: user.id });
    const trip = await prisma.trip.findUnique({ where: { id }, include: { _count: { select: { parcels: true } } } });
    return NextResponse.json(trip);
  }

  const exists = await prisma.trip.findUnique({ where: { id }, select: { id: true } });
  if (!exists) return NextResponse.json({ error: 'Рейс не знайдено' }, { status: 404 });

  const updated = await prisma.trip.update({ where: { id }, data });
  return NextResponse.json(updated);
}

// DELETE /api/trips/[id] — logistics roles only.
// ТЗ docx 29.06.26 «Рейси»: «Зробити можливість видалення будь якого рейсу».
// Тому дозволяємо видалити рейс у будь-якому статусі: перед видаленням
// відв'язуємо посилки (tripId=null — посилки лишаються в системі) і прибираємо
// залежні записи (маршрутні задачі та пасажири мають обов'язковий FK на рейс).
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // ТЗ docx 11.08.26 (N6): видаляти рейси може ЛИШЕ Суперадмін.
  const guard = await requireRole(JOURNEY_TRIP_MUTATION_ROLES);
  if (!guard.ok) return guard.response;

  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });

  const trip = await prisma.trip.findUnique({ where: { id }, select: { id: true, status: true } });
  if (!trip) return NextResponse.json({ error: 'Рейс не знайдено' }, { status: 404 });
  // ТЗ docx 08.08.26: завершений рейс видаляти заборонено.
  if (trip.status === 'completed') {
    return NextResponse.json({ error: 'Завершений рейс видаляти заборонено' }, { status: 403 });
  }

  await prisma.$transaction([
    // ТЗ docx 11.10.26: номер у поїздці втрачає сенс разом із рейсом.
    prisma.parcel.updateMany({ where: { tripId: id }, data: { tripId: null, journeyNumber: null } }),
    prisma.routeTask.deleteMany({ where: { tripId: id } }),
    prisma.passenger.deleteMany({ where: { tripId: id } }),
    prisma.trip.delete({ where: { id } }),
  ]);
  return NextResponse.json({ success: true });
}
