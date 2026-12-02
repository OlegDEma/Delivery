import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { journeyWindow, scheduleStatus, tripWindow } from '@/lib/trips/schedule';

/**
 * ТЗ docx 27.11.26 (Логістика/Поїздки/Рейси): «Працівник може оперувати всіма посилками,
 * прив'язаними до даної поїздки та її рейсів від моменту планування поїздки та до її
 * завершення незалежно від статусів рейсів даної поїздки. … Після завершення поїздки
 * блокуються всі її дані і забороняється внесення будь яких змін усіма, крім Суперадміна».
 *
 * Раніше (ТЗ 03.11.26 п.3) блокував завершений РЕЙС, і блокування стосувалось усіх, навіть
 * Суперадміна (він лише міг «відкрити» рейс). Тепер:
 *  - блокує лише завершення ПОЇЗДКИ (за часом з розкладу — lib/trips/schedule);
 *  - Суперадмін змінює дані і після завершення.
 * Рейс без поїздки (у базі таких немає, але схема дозволяє) — за власним завершенням.
 *
 * Єдине джерело правила для API: будь-яка зміна посилки/пасажира/маршрутної задачі
 * завершеної поїздки і самих рейсу/поїздки повертає 409.
 */
export const TRIP_COMPLETED_LOCK_MESSAGE =
  'Поїздку завершено — змінювати її дані (посилки, пасажирів, оплати, водіїв, транспорт) може лише Суперадмін.';

export function tripLockedResponse(): NextResponse {
  return NextResponse.json({ error: TRIP_COMPLETED_LOCK_MESSAGE, tripCompleted: true }, { status: 409 });
}

const LOCK_TRIP_SELECT = {
  status: true, direction: true, country: true, departureDate: true, arrivalDate: true,
  journey: {
    select: {
      status: true, country: true, departureDate: true, endDate: true, euReturnDate: true,
      trips: { select: { direction: true, country: true, departureDate: true, arrivalDate: true } },
    },
  },
} as const;

type LockTrip = {
  status: string;
  direction: string;
  country: string;
  departureDate: Date;
  arrivalDate: Date | null;
  journey: {
    status: string;
    country: string;
    departureDate: Date;
    endDate: Date | null;
    euReturnDate: Date | null;
    trips: { direction: string; country: string; departureDate: Date; arrivalDate: Date | null }[];
  } | null;
};

/** Чи завершена поїздка цього рейсу (за розкладом, «зараз»). */
export function isTripJourneyCompleted(trip: LockTrip | null | undefined, now: Date = new Date()): boolean {
  if (!trip) return false;
  if (trip.journey) {
    if (trip.journey.status === 'cancelled') return false;
    return scheduleStatus(journeyWindow(trip.journey), now) === 'completed';
  }
  if (trip.status === 'cancelled') return false;
  return scheduleStatus(tripWindow(trip), now) === 'completed';
}

/** Ролі, яким блокування не заважає (ТЗ 27.11.26: «усіма, крім Суперадміна»). */
function bypassesLock(role: string | null | undefined): boolean {
  return role === 'super_admin';
}

/** 409, якщо поїздку рейсу завершено (і роль — не Суперадмін); null — можна змінювати. */
export async function lockIfTripCompleted(
  tripId: string | null | undefined,
  role: string | null | undefined,
): Promise<NextResponse | null> {
  if (!tripId || bypassesLock(role)) return null;
  const trip = await prisma.trip.findUnique({ where: { id: tripId }, select: LOCK_TRIP_SELECT });
  return isTripJourneyCompleted(trip) ? tripLockedResponse() : null;
}

/** 409, якщо посилка належить завершеній поїздці (і роль — не Суперадмін). */
export async function lockIfParcelTripCompleted(
  parcelId: string,
  role: string | null | undefined,
): Promise<NextResponse | null> {
  if (bypassesLock(role)) return null;
  const parcel = await prisma.parcel.findFirst({
    where: { id: parcelId },
    select: { trip: { select: LOCK_TRIP_SELECT } },
  });
  return isTripJourneyCompleted(parcel?.trip) ? tripLockedResponse() : null;
}

/** 409, якщо хоч одна з посилок належить завершеній поїздці (і роль — не Суперадмін). */
export async function lockIfAnyParcelTripCompleted(
  parcelIds: string[],
  role: string | null | undefined,
): Promise<NextResponse | null> {
  if (bypassesLock(role) || parcelIds.length === 0) return null;
  const parcels = await prisma.parcel.findMany({
    where: { id: { in: parcelIds } },
    select: { trip: { select: LOCK_TRIP_SELECT } },
  });
  return parcels.some((p) => isTripJourneyCompleted(p.trip)) ? tripLockedResponse() : null;
}

/** 409, якщо поїздку завершено (і роль — не Суперадмін). */
export async function lockIfJourneyCompleted(
  journeyId: string,
  role: string | null | undefined,
): Promise<NextResponse | null> {
  if (bypassesLock(role)) return null;
  const j = await prisma.journey.findUnique({
    where: { id: journeyId },
    select: LOCK_TRIP_SELECT.journey.select,
  });
  if (!j || j.status === 'cancelled') return null;
  return scheduleStatus(journeyWindow(j)) === 'completed' ? tripLockedResponse() : null;
}
