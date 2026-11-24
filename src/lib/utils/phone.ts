import { COUNTRY_PHONE_CODES, type CountryCode } from '../constants/countries';

/**
 * Normalize phone number: remove all non-digit characters
 * Used for searching without country code
 */
export function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, '');
}

/**
 * Format phone for display: ensure it starts with +
 */
export function formatPhone(phone: string): string {
  const digits = normalizePhone(phone);
  if (!digits) return '';
  return digits.startsWith('+') ? phone : `+${digits}`;
}

/**
 * Check if phone matches search query (works without country code).
 * Uses endsWith-style match for queries ≥4 digits to avoid matching
 * a country code or prefix in the middle of a number.
 * Shorter queries fall back to substring.
 */
export function phoneMatchesQuery(phone: string, query: string): boolean {
  const normalizedPhone = normalizePhone(phone);
  const normalizedQuery = normalizePhone(query);
  if (!normalizedQuery) return true;
  if (normalizedQuery.length >= 4) {
    return normalizedPhone.endsWith(normalizedQuery);
  }
  return normalizedPhone.includes(normalizedQuery);
}

/**
 * Detect country by phone prefix.
 * Limited to our supported countries (UA/NL/AT/DE) — anything else returns null.
 * Note: we check in order from longest to shortest prefix to avoid ambiguity
 * (e.g. +380 vs +38).
 */
export function detectCountryByPhone(phone: string): string | null {
  const digits = normalizePhone(phone);
  if (digits.startsWith('380')) return 'UA';
  // For EU codes check that the country code is actually at the start of an
  // international format (+) — if the user typed a local number starting
  // with "31…" without +, we can't reliably tell.
  if (phone.trim().startsWith('+')) {
    if (digits.startsWith('31')) return 'NL';
    if (digits.startsWith('43')) return 'AT';
    if (digits.startsWith('49')) return 'DE';
  }
  return null;
}

/**
 * Normalize phone to a canonical storage form: `+` + digits only.
 * Returns empty string if no digits found.
 */
export function canonicalPhone(phone: string): string {
  const digits = normalizePhone(phone);
  if (!digits) return '';
  return `+${digits}`;
}

/**
 * ТЗ docx 12.10.26: «Усі телефони повинні друкуватись з кодом країни». Номер, збережений
 * без «+» (напр. «647863741» — оператор шукав клієнта за цифрами без коду, і форма
 * створення взяла їх як є), доповнюємо кодом країни картки/адреси. Номер з «+» —
 * без змін; невідома країна — повертаємо як є (не вгадуємо).
 */
/**
 * ТЗ docx 18.11.26 («код країни відображається довільно»): номер, набраний з кодом країни,
 * але без «+» («436641234567», «00436641234567»), — міжнародний: код беремо з самого номера.
 * Раніше до нього дописувався код країни форми (за замовчуванням NL) — так у базі з'явився
 * «+31 436641234567», і форма знайденого клієнта показувала 🇳🇱 +31 для австрійського номера.
 * Національні номери (з нулем або ≤ 10 цифр) сюди не потрапляють.
 */
export function internationalFromDigits(raw: string): string | null {
  const digits = (raw || '').replace(/\D/g, '');
  const intl = digits.replace(/^00/, '');
  if (!digits.startsWith('00') && (digits.startsWith('0') || intl.length < 11)) return null;
  const code = (Object.values(COUNTRY_PHONE_CODES) as string[])
    .map((c) => c.slice(1))
    .sort((a, b) => b.length - a.length)
    .find((c) => intl.startsWith(c));
  return code ? `+${intl}` : null;
}

export function withCountryCode(phone: string, country: string | null | undefined): string {
  const trimmed = (phone || '').trim();
  if (!trimmed || trimmed.startsWith('+')) return trimmed;
  const intl = internationalFromDigits(trimmed);
  if (intl) return intl;
  const code = country ? COUNTRY_PHONE_CODES[country as CountryCode] : undefined;
  if (!code) return trimmed;
  const digits = trimmed.replace(/\D/g, '');
  const codeDigits = code.slice(1);
  // Уже з кодом, але без «+» («31647863741», «380671234567»).
  if (digits.startsWith(codeDigits) && digits.length > 9) return `+${digits}`;
  // ТЗ: «Введіть номер без нуля» — національний нуль відкидаємо («0671234567» → «+380671234567»).
  return `${code}${digits.replace(/^0+/, '')}`;
}
