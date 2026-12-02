import { prisma } from '@/lib/prisma';
import type { ParcelStatus, TripStatus } from '@/generated/prisma/client';
import { journeyWindow, scheduleStatus, tripWindow } from '@/lib/trips/schedule';

/**
 * Каскад статусу рейсу на дочірні посилки. Спільна логіка для ручної зміни
 * (PATCH /api/trips/[id]) та авто-переходу за датою (ТЗ docx 14.05.26 L3e).
 *
 * `userId` = null для системних (автоматичних) змін.
 */
export async function applyTripStatusCascade(
  tripId: string,
  newStatus: TripStatus,
  userId: string | null,
  note: string,
): Promise<void> {
  // Рейс розпочав рух → посилки «в дорозі».
  if (newStatus === 'in_progress') {
    const trip = await prisma.trip.findUnique({ where: { id: tripId }, select: { direction: true } });
    if (!trip) return;
    const newParcelStatus: ParcelStatus =
      trip.direction === 'eu_to_ua' ? 'in_transit_to_ua' : 'in_transit_to_eu';
    const parcels = await prisma.parcel.findMany({
      where: {
        tripId,
        // ТЗ docx 26.07.26: НЕ чіпаємо «Створена» (draft) — непринята посилка не
        // має авто-заморожуватись у «в дорозі» при старті рейсу; її спершу треба
        // явно «Прийняти до перевезення».
        status: { notIn: [newParcelStatus, 'draft', 'delivered_ua', 'delivered_eu', 'not_received', 'refused', 'returned'] },
      },
      select: { id: true, collectedAt: true, collectionMethod: true, direction: true },
    });
    for (const p of parcels) {
      // EU→UA посилки без проходження пункту збору — фіксуємо collectedAt.
      const shouldStampCollected = p.direction === 'eu_to_ua' && !p.collectedAt && !!p.collectionMethod;
      await prisma.parcel.update({
        where: { id: p.id },
        data: {
          status: newParcelStatus,
          ...(shouldStampCollected ? { collectedAt: new Date(), ...(userId ? { collectedById: userId } : {}) } : {}),
          statusHistory: { create: { status: newParcelStatus, changedById: userId, notes: note } },
        },
      });
    }
  }

  // Рейс завершено (EU→UA) → посилки на складі у Львові.
  if (newStatus === 'completed') {
    const trip = await prisma.trip.findUnique({ where: { id: tripId }, select: { direction: true } });
    if (trip && trip.direction === 'eu_to_ua') {
      const parcels = await prisma.parcel.findMany({
        where: { tripId, status: 'in_transit_to_ua' },
        select: { id: true },
      });
      for (const p of parcels) {
        await prisma.parcel.update({
          where: { id: p.id },
          data: {
            status: 'at_lviv_warehouse',
            statusHistory: { create: { status: 'at_lviv_warehouse', changedById: userId, notes: note } },
          },
        });
      }
    }
  }
}

/**
 * ТЗ docx 27.11.26 (Логістика/Поїздки/Рейси): статуси Поїздок і Рейсів змінюються
 * АВТОМАТИЧНО за часовими рамками (lib/trips/schedule): до початку — «Запланований»,
 * від початку до закінчення — «В дорозі», після закінчення — «Завершений». Працівники
 * статусів більше не ставлять (ТЗ: «Відмінити необхідність відображати Працівниками
 * статуси Поїздок/Рейсів вручну»).
 *
 * Раніше (рішення 08.11.26) «Завершено» ставив лише Суперадмін вручну, бо завершений РЕЙС
 * блокував усе, і водії не могли розвозити посилки після прибуття. З ТЗ 27.11.26 блокує
 * лише завершення ПОЇЗДКИ (lib/trips/completed-lock), тож рейс може завершуватись сам.
 *
 * Каскад на посилки — лише вперед (рейс розпочав рух → посилки «В дорозі»; рейс до
 * України завершився → «На складі у Львові»). Якщо Суперадмін переніс дату рейсу на
 * пізніше, статус рейсу повертається (напр. на «Запланований»), але посилки не чіпаємо.
 *
 * Cron-а немає: викликається при читанні списків і сторінок (поїздки, рейси, посилки,
 * кабінет Клієнта, трекінг, створення посилки). Щоб не навантажувати БД, — не частіше
 * ніж раз на ADVANCE_THROTTLE_MS у межах одного серверного процесу.
 */
const ADVANCE_THROTTLE_MS = 60_000;
let lastAdvanceAt = 0;
let advancing: Promise<void> | null = null;

export async function autoAdvanceTrips(opts: { force?: boolean } = {}): Promise<void> {
  const nowMs = Date.now();
  if (!opts.force && nowMs - lastAdvanceAt < ADVANCE_THROTTLE_MS) return;
  if (advancing) return advancing;
  lastAdvanceAt = nowMs;
  advancing = syncTripStatuses(new Date(nowMs)).finally(() => { advancing = null; });
  return advancing;
}

async function syncTripStatuses(now: Date): Promise<void> {
  // Рейси: усі, крім скасованих (їх небагато — дві на поїздку).
  const trips = await prisma.trip.findMany({
    where: { status: { not: 'cancelled' } },
    select: { id: true, status: true, direction: true, country: true, departureDate: true, arrivalDate: true },
  });
  const ORDER: Record<string, number> = { planned: 0, in_progress: 1, completed: 2 };
  for (const t of trips) {
    const target = scheduleStatus(tripWindow(t), now);
    if (target === t.status) continue;
    await prisma.trip.update({ where: { id: t.id }, data: { status: target } });
    const from = ORDER[t.status] ?? 0;
    const to = ORDER[target];
    // Каскад лише вперед; «пропущений» етап (planned → completed) — по черзі.
    if (from < 1 && to >= 1) {
      await applyTripStatusCascade(t.id, 'in_progress', null, 'Авто: рейс розпочав рух (за розкладом)');
    }
    if (from < 2 && to >= 2) {
      await applyTripStatusCascade(t.id, 'completed', null, 'Авто: рейс завершено (за розкладом)');
    }
  }

  // Поїздки: статус за рамками поїздки (виїзд рейсу до країни → приїзд рейсу до України).
  const journeys = await prisma.journey.findMany({
    where: { status: { not: 'cancelled' } },
    select: {
      id: true, status: true, country: true, departureDate: true, endDate: true, euReturnDate: true,
      trips: { select: { direction: true, country: true, departureDate: true, arrivalDate: true } },
    },
  });
  for (const j of journeys) {
    const target = scheduleStatus(journeyWindow(j), now);
    if (target !== j.status) {
      await prisma.journey.update({ where: { id: j.id }, data: { status: target } });
    }
  }
}
