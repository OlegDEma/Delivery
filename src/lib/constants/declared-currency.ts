/**
 * ТЗ docx 19.11.26 (Створення посилки працівником): «оголошена вартість (цінність) посилки
 * завжди виражається у валюті країни, звідки йде посилка. Тобто якщо посилка йде з України
 * до Європи — посилка оцінюється у гривнях. Якщо посилка йде з Європи до України — в євро».
 *
 * Раніше валюта бралась з країни Відправника (картка/адреса), тож для Відправника з
 * нідерландською карткою посилка Україна → Європа оцінювалась у євро (посилки 123 і 125
 * від 09.11.26). Тепер — лише за напрямком, однаково у формах і на сервері.
 */
export type DeclaredCurrency = 'EUR' | 'UAH';

export function declaredCurrencyFor(direction: string | null | undefined): DeclaredCurrency {
  return direction === 'ua_to_eu' ? 'UAH' : 'EUR';
}

/** Підпис валюти у формах: «грн» / «EUR». */
export function declaredCurrencyLabel(currency: string | null | undefined): string {
  return currency === 'UAH' ? 'грн' : 'EUR';
}
