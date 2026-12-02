/**
 * ТЗ docx 27.11.26 (Створення посилки Клієнтом): «При створенні посилки Прізвище та Ім'я
 * вводиться лише українською мовою. Зробити неможливим введення Прізвища та Імені іншими
 * мовами».
 *
 * Дозволено: літери українського алфавіту (без ё, ы, э, ъ), апостроф (' ’ ʼ), дефіс і
 * пробіл (подвійні прізвища «Петренко-Іваненко»). Спільне правило для форми Клієнта і
 * сервера (api/client-portal/orders).
 */
const NOT_ALLOWED = /[^АБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯабвгґдеєжзиіїйклмнопрстуфхцчшщьюя'’ʼ\- ]/g;
const HAS_LETTER = /[А-ЯҐЄІЇа-яґєії]/;

export const UKRAINIAN_NAME_HINT = 'Лише українськими літерами';

/** Прибирає з введеного все, крім українських літер, апострофа, дефіса і пробілу. */
export function sanitizeUkrainianName(value: string): { value: string; stripped: boolean } {
  const clean = value.replace(NOT_ALLOWED, '');
  return { value: clean, stripped: clean !== value };
}

/** Порожнє значення — валідне (обов'язковість перевіряється окремо). */
export function isUkrainianName(value: string | null | undefined): boolean {
  const v = (value ?? '').trim();
  if (!v) return true;
  return v.replace(NOT_ALLOWED, '') === v && HAS_LETTER.test(v);
}

/** Помилка для відповіді API, якщо хоч одне ПІБ сторін не українськими літерами (інакше null). */
export function ukrainianNamesError(body: {
  senderFirstName?: string | null; senderLastName?: string | null; senderMiddleName?: string | null;
  receiverFirstName?: string | null; receiverLastName?: string | null; receiverMiddleName?: string | null;
}): string | null {
  const receiverOk = [body.receiverLastName, body.receiverFirstName, body.receiverMiddleName].every(isUkrainianName);
  if (!receiverOk) return 'Прізвище та ім\'я Отримувача — лише українськими літерами.';
  const senderOk = [body.senderLastName, body.senderFirstName, body.senderMiddleName].every(isUkrainianName);
  if (!senderOk) return 'Прізвище та ім\'я Відправника (Ваші дані) — лише українськими літерами.';
  return null;
}
