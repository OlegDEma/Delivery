import type { TripStatusValue } from '@/lib/trips/schedule';

/**
 * ТЗ docx 23.12.26 (п.2): «При відкритті Поїздок або Рейсів на екрані повинні стояти дві/два
 * найближчих запланованих Поїздок або Рейсів. Так має бути завжди незалежно від інших змін
 * аж до окремого розпорядження».
 *
 * НЕ ЗМІНЮВАТИ без окремого розпорядження клієнта: і «Поїздки», і «Рейси» беруть ціль
 * прокрутки ЛИШЕ звідси.
 */

export interface FocusItem {
  id: string;
  status: TripStatusValue;
  /** Початок за розкладом (мс). */
  startMs: number;
}

/** Скільки найближчих запланованих має стояти на екрані. */
export const NEAREST_PLANNED_COUNT = 2;

/** Дві найближчі за датою виїзду поїздки/рейси зі статусом «Запланована/Запланований». */
export function nearestPlannedIds(items: FocusItem[], count = NEAREST_PLANNED_COUNT): string[] {
  return items
    .filter((i) => i.status === 'planned')
    .sort((a, b) => a.startMs - b.startMs)
    .slice(0, count)
    .map((i) => i.id);
}

/**
 * Рядок, який ставимо вгорі екрана: той із двох найближчих запланованих, що стоїть у списку
 * вище (другий іде за ним). Запланованих немає — остання за датою поїздка/рейс.
 * items — у порядку показу.
 */
export function openingFocusId(items: FocusItem[]): string | null {
  const nearest = new Set(nearestPlannedIds(items));
  const first = items.find((i) => nearest.has(i.id));
  if (first) return first.id;
  return items.reduce<FocusItem | null>((best, i) => (!best || i.startMs > best.startMs ? i : best), null)?.id ?? null;
}

/** Поставити рядок угорі екрана одразу під липкою шапкою. */
export function scrollRowUnderHeader(el: HTMLElement | null | undefined, header: HTMLElement | null) {
  if (!el) return;
  const headerBottom = header ? (parseFloat(getComputedStyle(header).top) || 0) + header.offsetHeight : 0;
  window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - headerBottom - 8), behavior: 'auto' });
}

/**
 * Поставити рядок вгору і повторити, коли список домалюється (висоти рядків і шапки ще
 * міняються, а сам перехід між сторінками повертає прокрутку на початок). Щойно людина
 * прокручує сама — більше не втручаємось. setTimeout, а не rAF: у прихованій вкладці rAF стоїть.
 * Повертає функцію скасування.
 */
export function settleRowUnderHeader(getEl: () => HTMLElement | null | undefined, getHeader: () => HTMLElement | null): () => void {
  let stopped = false;
  const stop = () => { stopped = true; };
  const events = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const;
  events.forEach((e) => window.addEventListener(e, stop, { passive: true, once: true }));
  const timers = [60, 350, 900].map((ms) => window.setTimeout(() => {
    if (!stopped) scrollRowUnderHeader(getEl(), getHeader());
  }, ms));
  return () => {
    stopped = true;
    timers.forEach((t) => window.clearTimeout(t));
    events.forEach((e) => window.removeEventListener(e, stop));
  };
}

/** ТЗ docx 23.08.26: повернення зі сторінки рейсу — курсор на той самий рейс. */
const RETURN_KEY = 'trips:returnTo';

export function rememberTripReturn(tripId: string) {
  try { window.sessionStorage.setItem(RETURN_KEY, tripId); } catch { /* sessionStorage недоступний */ }
}

/**
 * Відкрита сторінка рейсу. Кнопку «Назад» слухаємо тут, а не в самій сторінці: React прибирає
 * сторінку (і її слухачів) ще до того, як вони спрацюють на popstate.
 */
let openTrip: { id: string } | null = null;

export function trackOpenTrip(id: string): () => void {
  const current = { id };
  openTrip = current;
  return () => { window.setTimeout(() => { if (openTrip === current) openTrip = null; }, 0); };
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    if (openTrip && window.location.pathname === '/trips') rememberTripReturn(openTrip.id);
  });
}

/** Одразу після повернення список може перемалюватись кілька разів — ціль тримаємо ці 3 с. */
const RETURN_HOLD_MS = 3000;
let returned: { id: string; until: number } | null = null;

export function takeTripReturn(): string | null {
  try {
    const id = window.sessionStorage.getItem(RETURN_KEY);
    if (id) {
      window.sessionStorage.removeItem(RETURN_KEY);
      returned = { id, until: Date.now() + RETURN_HOLD_MS };
    }
  } catch { /* sessionStorage недоступний */ }
  return returned && Date.now() < returned.until ? returned.id : null;
}
