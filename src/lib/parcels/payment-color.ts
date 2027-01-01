/**
 * ТЗ docx 30.12.26 (п.2): колір локального номера посилки у списку Рейсу / Маршруту показує
 * оплату — незалежно від групування:
 *  • синій    — не оплачена, оплата в Україні;
 *  • червоний — решта неоплачених;
 *  • чорний   — оплачена.
 */
export interface PaymentColorInput {
  isPaid?: boolean | null;
  paymentInUkraine?: boolean | null;
}

export function localNumberColor(p: PaymentColorInput): string {
  if (p.isPaid) return 'text-gray-900';
  return p.paymentInUkraine ? 'text-blue-600' : 'text-red-600';
}

/** Підказка при наведенні — той самий зміст словами. */
export function localNumberTitle(p: PaymentColorInput): string {
  if (p.isPaid) return 'Оплачено';
  return p.paymentInUkraine ? 'Не оплачено — оплата в Україні' : 'Не оплачено';
}
