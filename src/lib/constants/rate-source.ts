/** ТЗ docx 30.12.26 (п.7): звідки взято курс рахунку в гривнях (видно лише Суперадміну). */
export type InvoiceRateSource = 'cash' | 'interbank' | 'nbu' | 'reserve';

export const RATE_SOURCE_LABELS: Record<InvoiceRateSource, string> = {
  cash: 'готівковий',
  interbank: 'міжбанк',
  nbu: 'НБУ',
  reserve: 'резервний (з налаштувань)',
};

export function isRateSource(v: unknown): v is InvoiceRateSource {
  return typeof v === 'string' && v in RATE_SOURCE_LABELS;
}

/** «Курс 48,80 · готівковий»; курсу немає (рахунок у євро / давній запис) — порожньо. */
export function rateNote(rate: unknown, source: string | null | undefined): string {
  const n = Number(rate);
  if (!Number.isFinite(n) || n <= 0) return '';
  const label = isRateSource(source) ? RATE_SOURCE_LABELS[source] : '';
  return [`Курс ${n.toFixed(2).replace('.', ',')}`, label].filter(Boolean).join(' · ');
}
