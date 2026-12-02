import { prisma } from '@/lib/prisma';
import type { Country, Direction } from '@/generated/prisma/enums';
import { effectiveJourneyStatus, effectiveTripStatus, tripWindow } from '@/lib/trips/schedule';

/**
 * ТЗ docx 04.10.26: «Пам'ятаємо — посилка автоматично прив'язується до
 * найближчого наявного рейсу». Раніше прив'язка відбувалась лише при переході
 * в «Прийнято до перевезення», тож щойно створена посилка показувала
 * «Рейс: Не прив'язано». Тепер — одразу при створенні.
 *
 * Країна рейсу (trip.country) завжди зберігає EU-кінець маршруту, тому:
 *  - EU→UA — шукаємо рейс з країни Відправника;
 *  - UA→EU — рейс до країни Отримувача.
 *
 * ТЗ docx 27.11.26: статус — за розкладом (lib/trips/schedule), не за датою:
 *  - посилка Клієнта (`forClient`) прив'язується ЛИШЕ до рейсу «Запланований»; якщо
 *    поточний рейс уже «В дорозі» або «Завершений» — до наступного запланованого;
 *  - Працівник може прив'язати і до рейсу «В дорозі» (але не до рейсу завершеної поїздки).
 * Беремо рейс з найранішим початком.
 */
export async function findNearestTrip(
  direction: Direction | string,
  euCountry: Country | string | null | undefined,
  opts: { forClient?: boolean } = {},
): Promise<{ id: string; departureDate: Date; country: Country } | null> {
  if (!euCountry || euCountry === 'UA') return null;
  // Рейс «В дорозі» міг виїхати кілька днів тому (АТ→UA виїжджає в неділю, приїжджає в
  // понеділок) — кандидатів беремо з запасом, а відсіюємо за розкладом.
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - 10);
  const candidates = await prisma.trip.findMany({
    where: {
      direction: direction as Direction,
      country: euCountry as Country,
      status: { not: 'cancelled' },
      departureDate: { gte: since },
    },
    orderBy: { departureDate: 'asc' },
    select: {
      id: true, departureDate: true, arrivalDate: true, country: true, direction: true, status: true,
      journey: {
        select: {
          status: true, country: true, departureDate: true, endDate: true, euReturnDate: true,
          trips: { select: { direction: true, country: true, departureDate: true, arrivalDate: true } },
        },
      },
    },
    take: 30,
  });
  const now = new Date();
  const accepting = candidates
    .filter((t) => {
      const st = effectiveTripStatus(t, now);
      if (opts.forClient) return st === 'planned';
      if (st !== 'planned' && st !== 'in_progress') return false;
      // Рейс «В дорозі» поїздки, що вже завершилась (дати змінено вручну) — не беремо.
      return !(t.journey && effectiveJourneyStatus(t.journey, now) === 'completed');
    })
    .map((t) => ({ t, start: tripWindow(t)?.start.at.getTime() ?? t.departureDate.getTime() }))
    .sort((a, b) => a.start - b.start);
  const first = accepting[0]?.t;
  return first ? { id: first.id, departureDate: first.departureDate, country: first.country } : null;
}

/** EU-країна посилки для підбору рейсу (див. findNearestTrip). */
export function parcelEuCountry(
  direction: Direction | string,
  senderCountry: string | null | undefined,
  receiverCountry: string | null | undefined,
): string | null {
  return (direction === 'eu_to_ua' ? senderCountry : receiverCountry) || null;
}

/**
 * ТЗ docx 04.10.26 (рішення від 05.10.26): коли Суперадмін створює рейс, «Створені»
 * посилки, що досі без рейсу (бо до їхньої країни рейсу не було), автоматично
 * прив'язуються до найближчого рейсу. Інакше вони так і висіли б з повідомленням
 * «Повідомте оператора…». Проходимо всі такі посилки — кожна отримує свій
 * найближчий рейс (а не обов'язково щойно створений).
 */
export async function linkOrphanDraftParcels(): Promise<number> {
  const orphans = await prisma.parcel.findMany({
    where: { tripId: null, status: 'draft', deletedAt: null },
    select: {
      id: true,
      direction: true,
      createdSource: true,
      sender: { select: { country: true } },
      receiver: { select: { country: true } },
      senderAddress: { select: { country: true } },
      receiverAddress: { select: { country: true } },
    },
  });
  let linked = 0;
  for (const p of orphans) {
    const euCountry = parcelEuCountry(
      p.direction,
      p.senderAddress?.country ?? p.sender?.country,
      p.receiverAddress?.country ?? p.receiver?.country,
    );
    // ТЗ docx 27.11.26: посилку Клієнта — лише до «Запланованого» рейсу.
    const trip = await findNearestTrip(p.direction, euCountry, { forClient: p.createdSource !== 'worker' });
    if (!trip) continue;
    await prisma.parcel.update({ where: { id: p.id }, data: { tripId: trip.id } });
    linked++;
  }
  return linked;
}

/**
 * ТЗ docx 04.10.26: «Якщо рейсу до цієї країни у базі немає взагалі — з'являється
 * повідомлення „Повідомте оператора…“». Для посилки без рейсу визначаємо, чи справді
 * рейсу немає: старі посилки (створені до автоприв'язки) можуть бути без рейсу,
 * хоча рейс до країни вже є, — тоді попередження було б неправдою.
 */
export async function isNoTripForCountry(
  direction: Direction | string,
  senderCountry: string | null | undefined,
  receiverCountry: string | null | undefined,
): Promise<boolean> {
  const euCountry = parcelEuCountry(direction, senderCountry, receiverCountry);
  if (!euCountry || euCountry === 'UA') return false;
  return !(await findNearestTrip(direction, euCountry));
}
