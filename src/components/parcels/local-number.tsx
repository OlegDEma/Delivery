import { localNumberColor, localNumberTitle, type PaymentColorInput } from '@/lib/parcels/payment-color';
import { parcelNumberWithJourney } from '@/lib/parcels/display-number';
import { formatJourneyNumber } from '@/lib/utils/journey-number';

/**
 * ТЗ docx 30.12.26 (п.2): локальний номер у списку Рейсу / Маршруту — на розмір більший за
 * ІТН/ТТН, жирний, кольором оплати (див. localNumberColor).
 */
export function LocalNumber({ value, payment, className = '' }: {
  value: string;
  payment: PaymentColorInput;
  className?: string;
}) {
  return (
    <b className={`font-mono text-base leading-5 font-bold ${localNumberColor(payment)} ${className}`} title={localNumberTitle(payment)}>
      {value}
    </b>
  );
}

/** Повний номер посилки «028 Rotterdam 1/1, 28.12.2026» — локальний номер виділено, решта звичайна. */
export function ParcelNumberLine({ internalNumber, journeyNumber, payment }: {
  internalNumber: string;
  journeyNumber?: number | null;
  payment: PaymentColorInput;
}) {
  if (journeyNumber == null) return <>{parcelNumberWithJourney(internalNumber)}</>;
  const num = formatJourneyNumber(journeyNumber);
  const rest = parcelNumberWithJourney(internalNumber);
  return <><LocalNumber value={num} payment={payment} /> {rest}</>;
}
