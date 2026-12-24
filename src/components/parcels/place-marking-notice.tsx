import { placeMarkingLabel, placesInNumber } from '@/lib/parcels/display-number';
import { cn } from '@/lib/utils';

/**
 * ТЗ docx 23.12.26 (п.4): «Має бути сказано Відправнику нанести фломастером на кожне місце
 * зверху: загальний номер посилки (502), місто доставки (Львів) та на кожне місце його окремий
 * номер. Наприклад 502 Львів 1/3».
 */
export function PlaceMarkingNotice({ internalNumber, journeyNumber, className }: {
  internalNumber: string;
  /** Номер посилки в поїздці; null — рейсу ще немає, номер з'явиться пізніше. */
  journeyNumber: number | null;
  className?: string;
}) {
  const total = placesInNumber(internalNumber);
  return (
    <div className={cn('rounded-lg border-2 border-gray-800 bg-white px-3 py-2', className)} data-testid="place-marking">
      <p className="text-sm font-bold text-gray-900 leading-snug">
        🖊️ Напишіть фломастером зверху на {total > 1 ? 'кожному місці' : 'посилці'}:
      </p>
      <div className="mt-1.5 flex flex-wrap gap-2">
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className="rounded border border-gray-400 px-2 py-0.5 font-mono text-base font-bold text-gray-900 whitespace-nowrap">
            {placeMarkingLabel(internalNumber, journeyNumber, i + 1, total)}
          </span>
        ))}
      </div>
      <p className="mt-1.5 text-xs text-gray-600">
        {journeyNumber != null
          ? 'Номер посилки, місто отримання і номер місця.'
          : 'Номер посилки зʼявиться тут, щойно їй призначать рейс, — допишіть його перед містом.'}
      </p>
    </div>
  );
}
