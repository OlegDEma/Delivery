/**
 * Format date for display in Ukrainian locale
 */
export function formatDate(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleDateString('uk-UA', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/**
 * ТЗ (docx 14.05.26 «Логістика/Поїздки»): підсумок поїздки/рейсу має
 * включати день тижня і дату. Напр. «Пн, 01.07.2026».
 */
export function formatDateWithWeekday(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const s = d.toLocaleDateString('uk-UA', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * ТЗ docx 11.08.26 (Поїздки): компактний формат «Вт 11.08.26» — скорочений день
 * тижня + ДД.ММ.РР (2 цифри року, без коми). Без слів «Виїзд/Повернення».
 */
export function formatDateShortWeekday(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const wd = d.toLocaleDateString('uk-UA', { weekday: 'short' }).replace(/\.$/, '');
  const dmy = d.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', year: '2-digit' });
  return `${wd.charAt(0).toUpperCase()}${wd.slice(1)} ${dmy}`;
}

/**
 * Format date with time
 */
export function formatDateTime(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleString('uk-UA', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Format currency amount.
 * ТЗ docx 10.12.26 (п.5): оплати — цілими величинами («147 €», а не «146,83»). Ціла сума
 * показується без копійок; старі суми з копійками (розраховані до 10.12.26) — як є.
 */
export function formatCurrency(amount: number, currency: string = 'EUR'): string {
  const value = Number.isFinite(amount) ? amount : 0;
  const whole = Math.abs(value - Math.round(value)) < 0.005;
  return new Intl.NumberFormat('uk-UA', {
    style: 'currency',
    currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(value);
}

/**
 * ТЗ docx 10.12.26 (п.5): сума числом для текстів (SMS/месенджери/друк) — ціла без копійок
 * («147»), дробова (старі суми, курс у гривнях) — з двома знаками («32.72»).
 */
export function formatAmount(amount: number): string {
  const value = Number.isFinite(amount) ? amount : 0;
  return Math.abs(value - Math.round(value)) < 0.005 ? String(Math.round(value)) : value.toFixed(2);
}

/**
 * Format weight in kg.
 * ТЗ docx 27.11.26 (друк рейсу) і 10.12.26 (п.5): ваги — цілими числами за математичним
 * округленням (82,40 → 82; 113,37 → 113; 97,89 → 98). Ненульова вага до 0,5 кг (документи)
 * округлилась би до «0 кг» — її показуємо як є (до сотих), щоб не вводити в оману.
 */
export function formatWeight(kg: number): string {
  const value = Number.isFinite(kg) ? kg : 0;
  const rounded = Math.round(value + 1e-9);
  if (value > 0 && rounded === 0) return `${Number(value.toFixed(2))} кг`;
  return `${rounded} кг`;
}

/**
 * Capitalize first letter
 */
export function capitalize(str: string): string {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}
