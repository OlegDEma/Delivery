/**
 * ТЗ docx 27.11.26 (Логістика/Поїздки/Рейси): часові рамки Поїздок і Рейсів і їхні
 * статуси, що змінюються АВТОМАТИЧНО (Працівники статусів більше не ставлять).
 *
 * Розклад задано клієнтом для кожної країни; дата береться з самої поїздки/рейсу
 * (її може змінити Суперадмін), а година і місце — з розкладу нижче:
 *
 *  Поїздка «Україна-Нідерланди-Україна»: вт 17:00 (виїзд з головного залізничного вокзалу
 *    Львова) → нд 17:00 (приїзд туди ж).
 *    Рейс «Україна-Нідерланди»: вт 17:00 Львів → ср 17:00 приїзд у Нідерланди.
 *    Рейс «Нідерланди-Україна»: сб 17:00 виїзд з Нідерландів → нд 17:00 Львів.
 *  Поїздка «Україна-Австрія-Україна»: чт 06:00 Львів → пн 01:00–03:00 Львів.
 *    Рейс «Україна-Австрія»: чт 06:00 Львів → чт 23:00 Австрія, Лінц.
 *    Рейс «Австрія-Україна»: нд 14:00 Відень → пн 01:00–03:00 Львів.
 *
 * Години — місцеві для місця події (Львів — київський час, Нідерланди/Австрія — свій).
 * «01:00–03:00» — вікно приїзду; поїздка/рейс вважаються завершеними після 03:00.
 *
 * Статуси (ТЗ 27.11.26): до початку — «Запланована/Запланований», від початку до
 * закінчення — «В дорозі», після закінчення — «Завершена/Завершений».
 *
 * Модуль чистий (без БД) — ним користуються і сервер (авто-статуси, блокування,
 * прив'язка посилок), і сторінки (показ початку/завершення і статусу).
 */

export const KYIV_TZ = 'Europe/Kyiv';

export type ScheduleStatus = 'planned' | 'in_progress' | 'completed';
export type TripStatusValue = ScheduleStatus | 'cancelled';

export interface ScheduleEvent {
  /** День тижня за розкладом (лише для показу в розділі «Статуси поїздок/рейсів»). */
  day: string;
  /** Година у форматі «HH:MM» (місцевий час місця події). */
  time: string;
  /** Як показувати годину (напр. вікно приїзду «01:00–03:00»). */
  timeLabel?: string;
  tz: string;
  place: string;
}

export interface CountryTimetable {
  /** Рейс Україна → країна: виїзд зі Львова (= початок поїздки). */
  outStart: ScheduleEvent;
  /** Рейс Україна → країна: приїзд у країну. */
  outEnd: ScheduleEvent;
  /** Рейс країна → Україна: виїзд з країни. */
  backStart: ScheduleEvent;
  /** Рейс країна → Україна: приїзд до Львова (= завершення поїздки). */
  backEnd: ScheduleEvent;
}

const LVIV_STATION = 'Львів, головний залізничний вокзал';

/** ТЗ docx 27.11.26: розклад за країнами. */
export const TIMETABLE: Record<string, CountryTimetable> = {
  NL: {
    outStart: { day: 'вівторок', time: '17:00', tz: KYIV_TZ, place: LVIV_STATION },
    outEnd: { day: 'середа', time: '17:00', tz: 'Europe/Amsterdam', place: 'Нідерланди (місце приїзду уточнюється)' },
    backStart: { day: 'субота', time: '17:00', tz: 'Europe/Amsterdam', place: 'Нідерланди (місце виїзду уточнюється)' },
    backEnd: { day: 'неділя', time: '17:00', tz: KYIV_TZ, place: LVIV_STATION },
  },
  AT: {
    outStart: { day: 'четвер', time: '06:00', tz: KYIV_TZ, place: LVIV_STATION },
    outEnd: { day: 'четвер', time: '23:00', tz: 'Europe/Vienna', place: 'Австрія, Лінц (місце приїзду уточнюється)' },
    backStart: { day: 'неділя', time: '14:00', tz: 'Europe/Vienna', place: 'Відень (місце виїзду уточнюється)' },
    backEnd: { day: 'понеділок', time: '03:00', timeLabel: '01:00–03:00', tz: KYIV_TZ, place: LVIV_STATION },
  },
};

/**
 * Для країни без розкладу в ТЗ (Німеччина — поїздок поки немає) — ті самі години, що й
 * у Нідерландів; місце — назва країни. Як тільки клієнт дасть розклад — додати в TIMETABLE.
 */
const FALLBACK_TIMETABLE: CountryTimetable = {
  outStart: { day: 'день виїзду', time: '17:00', tz: KYIV_TZ, place: LVIV_STATION },
  outEnd: { day: 'день приїзду', time: '17:00', tz: 'Europe/Berlin', place: 'Німеччина (місце приїзду уточнюється)' },
  backStart: { day: 'день виїзду', time: '17:00', tz: 'Europe/Berlin', place: 'Німеччина (місце виїзду уточнюється)' },
  backEnd: { day: 'день приїзду', time: '17:00', tz: KYIV_TZ, place: LVIV_STATION },
};

export function timetableFor(country: string | null | undefined): CountryTimetable {
  return (country && TIMETABLE[country]) || FALLBACK_TIMETABLE;
}

export interface SchedulePoint {
  /** Момент події (UTC). */
  at: Date;
  /** Дата YYYY-MM-DD (календарна дата поїздки/рейсу). */
  ymd: string;
  /** Година для показу («17:00», «01:00–03:00»). */
  timeLabel: string;
  place: string;
}

export interface ScheduleWindow {
  start: SchedulePoint;
  end: SchedulePoint;
}

type DateLike = Date | string | null | undefined;

/** Календарна дата (YYYY-MM-DD) з поля @db.Date (приходить як UTC-північ або ISO-рядок). */
export function ymdOf(d: DateLike): string | null {
  if (!d) return null;
  if (typeof d === 'string') return /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : null;
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Зсув часового поясу tz відносно UTC (мс) у момент utcMs. */
function tzOffsetMs(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - utcMs;
}

/** Місцевий час (дата + «HH:MM») у поясі tz → момент UTC. */
export function zonedTime(ymd: string, hhmm: string, tz: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  // Дві ітерації — правильно і на днях переходу на літній/зимовий час.
  let utc = guess - tzOffsetMs(guess, tz);
  utc = guess - tzOffsetMs(utc, tz);
  return new Date(utc);
}

function point(ymd: string, ev: ScheduleEvent): SchedulePoint {
  return { at: zonedTime(ymd, ev.time, ev.tz), ymd, timeLabel: ev.timeLabel ?? ev.time, place: ev.place };
}

/** Тривалість рейсу в днях за розкладом (якщо в рейсу не вказано дату прибуття). */
const DEFAULT_LEG_DAYS: Record<string, { out: number; back: number }> = {
  NL: { out: 1, back: 1 },
  AT: { out: 0, back: 1 },
};

export interface TripScheduleInput {
  direction: string;
  country: string;
  departureDate: DateLike;
  arrivalDate?: DateLike;
}

/** ТЗ docx 27.11.26: початок і завершення конкретного рейсу. */
export function tripWindow(trip: TripScheduleInput): ScheduleWindow | null {
  const dep = ymdOf(trip.departureDate);
  if (!dep) return null;
  const tt = timetableFor(trip.country);
  const legs = DEFAULT_LEG_DAYS[trip.country] ?? { out: 1, back: 1 };
  if (trip.direction === 'ua_to_eu') {
    const arr = ymdOf(trip.arrivalDate) ?? addDays(dep, legs.out);
    return { start: point(dep, tt.outStart), end: point(arr, tt.outEnd) };
  }
  const arr = ymdOf(trip.arrivalDate) ?? addDays(dep, legs.back);
  return { start: point(dep, tt.backStart), end: point(arr, tt.backEnd) };
}

export interface JourneyScheduleInput {
  country: string;
  departureDate: DateLike;
  endDate?: DateLike;
  euReturnDate?: DateLike;
  trips?: TripScheduleInput[];
}

/**
 * ТЗ docx 27.11.26: початок поїздки = виїзд рейсу «Україна → країна» зі Львова,
 * завершення = приїзд рейсу «країна → Україна» до Львова.
 */
export function journeyWindow(j: JourneyScheduleInput): ScheduleWindow | null {
  const outTrip = j.trips?.find((t) => t.direction === 'ua_to_eu');
  const backTrip = j.trips?.find((t) => t.direction === 'eu_to_ua');
  const dep = ymdOf(j.departureDate) ?? ymdOf(outTrip?.departureDate);
  if (!dep) return null;
  const tt = timetableFor(j.country);
  const backWindow = backTrip ? tripWindow({ ...backTrip, country: j.country }) : null;
  const endYmd = ymdOf(j.endDate)
    ?? (backWindow ? backWindow.end.ymd : null)
    ?? (ymdOf(j.euReturnDate) ? addDays(ymdOf(j.euReturnDate)!, (DEFAULT_LEG_DAYS[j.country] ?? { back: 1 }).back) : null)
    ?? addDays(dep, 5);
  return { start: point(dep, tt.outStart), end: point(endYmd, tt.backEnd) };
}

/** Статус за часом: до початку — planned, від початку до закінчення — in_progress, далі — completed. */
export function scheduleStatus(w: ScheduleWindow | null, now: Date = new Date()): ScheduleStatus {
  if (!w) return 'planned';
  const t = now.getTime();
  if (t < w.start.at.getTime()) return 'planned';
  if (t < w.end.at.getTime()) return 'in_progress';
  return 'completed';
}

/** Статус рейсу «зараз» (скасований лишається скасованим). */
export function effectiveTripStatus(
  trip: TripScheduleInput & { status?: string | null },
  now: Date = new Date(),
): TripStatusValue {
  if (trip.status === 'cancelled') return 'cancelled';
  return scheduleStatus(tripWindow(trip), now);
}

/** Статус поїздки «зараз». */
export function effectiveJourneyStatus(
  j: JourneyScheduleInput & { status?: string | null },
  now: Date = new Date(),
): TripStatusValue {
  if (j.status === 'cancelled') return 'cancelled';
  return scheduleStatus(journeyWindow(j), now);
}

/** ТЗ docx 27.11.26: «Рейс» — чоловічий рід. */
export const TRIP_STATUS_LABELS: Record<TripStatusValue, string> = {
  planned: 'Запланований',
  in_progress: 'В дорозі',
  completed: 'Завершений',
  cancelled: 'Скасований',
};

/** ТЗ docx 27.11.26: «Поїздка» — жіночий рід. */
export const JOURNEY_STATUS_LABELS: Record<TripStatusValue, string> = {
  planned: 'Запланована',
  in_progress: 'В дорозі',
  completed: 'Завершена',
  cancelled: 'Скасована',
};

export const TRIP_STATUS_COLORS: Record<TripStatusValue, string> = {
  planned: 'bg-blue-100 text-blue-800',
  in_progress: 'bg-yellow-100 text-yellow-800',
  completed: 'bg-green-100 text-green-800',
  cancelled: 'bg-red-100 text-red-800',
};

const WEEKDAYS_SHORT = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

/** «вт 08.12.26 17:00». */
export function formatSchedulePoint(p: SchedulePoint): string {
  const [y, m, d] = p.ymd.split('-');
  const wd = WEEKDAYS_SHORT[new Date(`${p.ymd}T12:00:00Z`).getUTCDay()];
  return `${wd} ${d}.${m}.${y.slice(2)} ${p.timeLabel}`;
}
