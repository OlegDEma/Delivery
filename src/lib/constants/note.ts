/**
 * ТЗ docx 27.12.26 (п.2а) і 30.12.26 (п.10): нотатка — до 40 знаків (було 30), щоб уміщалась в один рядок друкованого
 * списку посилок. Однаково для Клієнта і Працівника. Довші нотатки, створені раніше,
 * лишаються як є, доки їх не змінять.
 */
export const NOTE_MAX = 40;
export const NOTE_TOO_LONG_MESSAGE = `Нотатка — не більше ${NOTE_MAX} знаків`;

/** Пробіли й переноси — одним пробілом (нотатка друкується в один рядок). */
export function cleanNote(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
}

/**
 * Введення в полі нотатки: не довше ліміту; стару довшу нотатку можна лише скорочувати
 * (не обрізаємо її з першим натисканням клавіші).
 */
export function limitNoteInput(next: string, prev = ''): string {
  return next.length <= NOTE_MAX || next.length < prev.length ? next : next.slice(0, Math.max(NOTE_MAX, prev.length));
}
