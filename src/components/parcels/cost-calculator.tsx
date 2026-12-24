'use client';

import { useEffect, useState } from 'react';
import { formatCurrency, formatWeight } from '@/lib/utils/format';
import { tripRouteLabel } from '@/lib/constants/countries';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

interface CostCalculatorProps {
  direction: string;
  senderCountry: string | null;
  receiverCountry: string | null;
  actualWeight: number;
  volumetricWeight: number;
  declaredValue: number;
  /** Currency of declaredValue (EUR | UAH). Default EUR. */
  declaredValueCurrency?: 'EUR' | 'UAH';
  /** Insurance opt-in checkbox state. */
  insurance?: boolean;
  /** ТЗ docx 23.12.26 (п.3): галочку «Страхування», що ввімкнулась автоматично, знято. */
  insuranceDeclined?: boolean;
  /** Packaging opt-in checkbox state. */
  needsPackaging: boolean;
  /** ТЗ docx 01.07.26: чекбокс «Доставка до порога будинку». */
  isDoorstepDelivery?: boolean;
  isAddressDelivery: boolean;
  /** Hand-off via pickup point — впливає на мінімальний тариф. */
  isPickupPoint?: boolean;
  /** Виклик кур'єра (sender side, EU→UA). */
  isCourierPickup?: boolean;
  /** При courier_pickup — 2+ посилок з цієї локації (per ТЗ). */
  isMultiParcelPickup?: boolean;
  /** Туди-сюди з однієї локації (детектується на бекенді). */
  isBothDirections?: boolean;
  /** «Пакет» — money sender transfers (drives the % fee row). */
  parcelMoneyAmount?: number;
  /** Населений пункт Отримувача — для Львів-винятку (§49/§50). */
  receiverCity?: string | null;
  /** ТЗ docx 04.11.26 (п.5): «Доплата за НП» (EUR) — додається до «Всього». */
  npSurcharge?: number;
  /**
   * ТЗ docx 12.07.26 (п.2): блок показується і Клієнту. clientFacing вмикає
   * нейтральні тексти помилок (без staff-інструкцій «створіть тариф» тощо).
   */
  clientFacing?: boolean;
  /**
   * Збережена в БД розбивка вартості. Якщо передана (і totalCost порахований)
   * — рендеримо ЇЇ замість живого перерахунку: клієнт бачить саме ту суму,
   * яку йому виставлено (без розбіжності з «До оплати»), і блок не залежить
   * від поточної наявності тарифу. Якщо totalCost ще не розраховано —
   * повертаємось до живої оцінки.
   */
  /**
   * ТЗ docx 21.09.26 (п.4): сервер сам вмикає страхування, коли оголошена
   * вартість понад поріг (для UA→EU — гривневий еквівалент за курсом НБУ).
   * Повідомляємо про це форму, щоб чекбокс «Страхування» став увімкненим.
   * ТЗ docx 23.12.26 (п.3): true — «понад поріг», незалежно від того, чи Клієнт
   * після цього зняв галочку (insuranceDeclined).
   */
  onInsuranceAutoApplied?: (auto: boolean) => void;
  /**
   * ТЗ docx 08.10.26: поріг автострахування задається в Тарифах — віддаємо формі
   * значення з тарифу напрямку, щоб підказка «до N € включно» не розходилась із
   * розрахунком, коли адмін змінить поріг.
   */
  onInsuranceThreshold?: (thresholdEur: number) => void;
  /**
   * ТЗ docx 10.12.26 (п.7, «Чому різні цифри?»): вартість посилки фіксується на момент
   * оформлення. Якщо тариф відтоді змінився, блок показує збережену суму (= «До оплати») і
   * пояснення; Працівнику з правом редагування — кнопка «Перерахувати за чинним тарифом».
   */
  onRecalculate?: () => Promise<void> | void;
  saved?: {
    deliveryCost: number | string | null;
    insuranceCost: number | string | null;
    packagingCost: number | string | null;
    doorstepCost: number | string | null;
    parcelMoneyCost: number | string | null;
    /** ТЗ docx 04.11.26 (п.5): «Доплата за НП» (EUR). */
    npSurcharge?: number | string | null;
    totalCost: number | string | null;
    /**
     * ТЗ docx 15.07.26 (п.3): рядок «Розрахункова вага» має бути і в Клієнта,
     * і збігатися зі staff. weightType/weightFraction — з тарифу; billable
     * рахуємо тим самим getBillableWeight, що й staff, тож значення однакове.
     */
    weightType?: 'actual' | 'volumetric' | 'average' | 'custom';
    weightFraction?: number;
  } | null;
}

interface CostBreakdown {
  pricePerKgApplied: number;
  lvivExceptionApplied: boolean;
  baseDeliveryCost: number;
  minimumApplied: number;
  minimumLabel: string | null;
  deliveryCost: number;
  insuranceCost: number;
  /** ТЗ docx 21.09.26 (п.4): страхування ввімкнулось автоматично (понад 50 €). */
  insuranceAutoApplied?: boolean;
  /** ТЗ docx 23.12.26 (п.3): оголошена вартість понад поріг. */
  insuranceAboveThreshold?: boolean;
  /** ТЗ docx 08.10.26: поріг автострахування (EUR) з тарифу. */
  insuranceThresholdEur?: number;
  packagingCost: number;
  /** ТЗ docx 29.06.26: надбавка «Доставка до порога будинку». */
  doorstepCost: number;
  /** @deprecated тепер 0 (мінімум вкладено в deliveryCost). */
  addressDeliveryCost: number;
  /** @deprecated тепер 0 (мінімум вкладено в deliveryCost). */
  pickupPointCost: number;
  parcelMoneyCost: number;
  /** ТЗ docx 04.11.26 (п.5). */
  npSurchargeCost?: number;
  totalCost: number;
  billableWeight: number;
  pricePerKg: number;
  weightType: string;
}

// Hoisted constant — label map is pure data, no reason to recreate every render.
const WEIGHT_TYPE_LABELS: Record<string, string> = {
  actual: 'max(факт., об\'ємна)',
  volumetric: 'об\'ємна',
  average: 'середня',
  // ТЗ docx 10.12.26: у Клієнта на смартфоні було видно англійське «(custom)».
  custom: 'за частками',
};

export function CostCalculator(props: CostCalculatorProps) {
  const [cost, setCost] = useState<CostBreakdown | null>(null);
  const [error, setError] = useState('');

  const country = props.direction === 'eu_to_ua'
    ? props.senderCountry
    : props.receiverCountry;

  // ТЗ docx 12.07.26: якщо передана збережена розбивка з порахованим
  // totalCost — рендеримо її без живого запиту (див. коментар до props.saved).
  const useSaved = !!props.saved && props.saved.totalCost != null && Number(props.saved.totalCost) > 0;

  // The "skip" branches (no country / no weight / UA-only) used to setState
  // synchronously inside useEffect — that triggers cascading renders and
  // is now flagged by react-hooks/set-state-in-effect. Instead we derive
  // those branches at render time below; the effect only handles the
  // network fetch when it's actually needed.
  // ТЗ docx 10.12.26 (п.7): і для збереженої розбивки запитуємо живий розрахунок — з нього
  // «Розрахункова вага» (якщо сума збігається) або сума за чинним тарифом (якщо ні).
  const canFetch = !!country && country !== 'UA' && props.actualWeight > 0;
  const shouldFetch = !useSaved && canFetch;
  const [recalcState, setRecalcState] = useState<'idle' | 'saving' | 'error'>('idle');
  // ТЗ docx 12.07.26: для Клієнта — нейтральні тексти без staff-інструкцій.
  const inlineErrorMessage = !useSaved && country === 'UA'
    ? (props.clientFacing
        ? 'Вартість буде уточнена працівником.'
        : (props.direction === 'eu_to_ua'
            ? 'Не визначено європейську країну збору. Привʼяжіть рейс або пункт збору.'
            : 'Не визначено країну отримувача.'))
    : '';

  useEffect(() => {
    if (!canFetch) return;

    // AbortController pairs with the debounce timer so in-flight requests are
    // cancelled when the user keeps typing or the component unmounts.
    const controller = new AbortController();

    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/parcels/calculate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            direction: props.direction,
            country,
            actualWeight: props.actualWeight,
            volumetricWeight: props.volumetricWeight,
            declaredValue: props.declaredValue,
            declaredValueCurrency: props.declaredValueCurrency ?? 'EUR',
            insurance: props.insurance ?? false,
            insuranceDeclined: props.insuranceDeclined ?? false,
            needsPackaging: props.needsPackaging,
            isDoorstepDelivery: props.isDoorstepDelivery ?? false,
            isAddressDelivery: props.isAddressDelivery,
            isPickupPoint: props.isPickupPoint ?? false,
            isCourierPickup: props.isCourierPickup ?? false,
            isMultiParcelPickup: props.isMultiParcelPickup ?? false,
            isBothDirections: props.isBothDirections ?? false,
            parcelMoneyAmount: props.parcelMoneyAmount ?? 0,
            receiverCity: props.receiverCity ?? null,
            npSurcharge: props.npSurcharge ?? 0,
          }),
        });
        if (res.ok) {
          const data: CostBreakdown = await res.json();
          setCost(data);
          setError('');
          // ТЗ docx 21.09.26 (п.4): віддаємо формі прапорець авто-страхування.
          props.onInsuranceAutoApplied?.(!!data.insuranceAboveThreshold);
          if (Number.isFinite(data.insuranceThresholdEur)) {
            props.onInsuranceThreshold?.(Number(data.insuranceThresholdEur));
          }
        } else {
          setCost(null);
          // ТЗ docx 12.07.26: Клієнту — нейтральний текст; staff'у — 404
          // (тарифу нема) відрізняємо від інших помилок (500/400 тощо).
          setError(
            props.clientFacing
              ? 'Вартість буде розрахована працівником.'
              : res.status === 404
                ? `Тариф для ${tripRouteLabel(country ?? '', props.direction, { mode: 'code' })} не знайдено. Створіть його у «Адміністрування → Тарифи».`
                : 'Не вдалося розрахувати вартість. Спробуйте пізніше.'
          );
        }
      } catch (err) {
        // Ignore aborts — they're expected when inputs keep changing.
        if ((err as { name?: string })?.name === 'AbortError') return;
        setCost(null);
      }
    }, 500);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    canFetch,
    country, props.direction,
    props.actualWeight, props.volumetricWeight, props.declaredValue,
    props.declaredValueCurrency,
    props.insurance, props.insuranceDeclined, props.needsPackaging, props.isDoorstepDelivery, props.isAddressDelivery,
    props.isPickupPoint, props.isCourierPickup, props.isMultiParcelPickup,
    props.isBothDirections, props.parcelMoneyAmount, props.receiverCity,
    props.npSurcharge, props.clientFacing,
  ]);

  // ── ТЗ docx 12.07.26: збережена розбивка (без живого перерахунку) ──
  if (useSaved && props.saved) {
    const s = props.saved;
    const n = (v: number | string | null) => Number(v) || 0;
    // ТЗ docx 10.12.26 (п.7): живий розрахунок за ЧИННИМ тарифом. Збігся зі збереженою сумою —
    // показуємо його «Розрахункову вагу»; не збігся (тариф змінився після оформлення) — рядок
    // ваги не показуємо (інакше вага одна, а сума з іншого правила) і пояснюємо різницю.
    const live = canFetch && cost && !error ? cost : null;
    const liveMatches = !!live && Math.abs(live.totalCost - n(s.totalCost)) < 0.005;
    const liveDiffers = !!live && !liveMatches;
    return (
      <div className="bg-blue-50 rounded-lg p-3 text-sm space-y-1">
        <div className="font-medium text-blue-800 mb-1">Розрахунок вартості</div>
        <div className="flex justify-between">
          <span className="text-gray-600">Фактична вага:</span>
          <span>{formatWeight(props.actualWeight)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-gray-600">Об&apos;ємна вага:</span>
          <span>{formatWeight(props.volumetricWeight)}</span>
        </div>
        {liveMatches && live && (
          <div className="flex justify-between border-t border-blue-200 pt-1">
            <span className="text-gray-600">
              Розрахункова вага ({WEIGHT_TYPE_LABELS[live.weightType] || live.weightType}):
            </span>
            <span className="font-medium">{formatWeight(live.billableWeight)}</span>
          </div>
        )}
        <div className={cn('flex justify-between', !liveMatches && 'border-t border-blue-200 pt-1')}>
          <span className="text-gray-600">Вартість доставки:</span>
          <span>{formatCurrency(n(s.deliveryCost), 'EUR')}</span>
        </div>
        {n(s.insuranceCost) > 0 && (
          <div className="flex justify-between">
            <span className="text-gray-600">Страхування:</span>
            <span>{formatCurrency(n(s.insuranceCost), 'EUR')}</span>
          </div>
        )}
        {n(s.packagingCost) > 0 && (
          <div className="flex justify-between">
            <span className="text-gray-600">Пакування:</span>
            <span>{formatCurrency(n(s.packagingCost), 'EUR')}</span>
          </div>
        )}
        {n(s.doorstepCost) > 0 && (
          <div className="flex justify-between">
            <span className="text-gray-600">Доставка до порога будинку:</span>
            <span>{formatCurrency(n(s.doorstepCost), 'EUR')}</span>
          </div>
        )}
        {(props.parcelMoneyAmount ?? 0) > 0 && (
          <div className="flex justify-between">
            <span className="text-gray-600">Пакет:</span>
            <span>{formatCurrency(n(s.parcelMoneyCost), 'EUR')}</span>
          </div>
        )}
        {n(s.npSurcharge ?? null) > 0 && (
          <div className="flex justify-between">
            <span className="text-gray-600">Доплата за НП:</span>
            <span>{formatCurrency(n(s.npSurcharge ?? null), 'EUR')}</span>
          </div>
        )}
        <div className="flex justify-between font-bold border-t border-blue-200 pt-1 mt-1">
          <span>Всього:</span>
          <span className="text-blue-800">{formatCurrency(n(s.totalCost), 'EUR')}</span>
        </div>
        {liveDiffers && live && !props.clientFacing && (
          <div className="mt-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2 space-y-1.5">
            <div>
              Сума розрахована за тарифом, що діяв на момент оформлення посилки. За чинним тарифом
              було б <b>{formatCurrency(live.totalCost, 'EUR')}</b> (розрахункова вага{' '}
              {formatWeight(live.billableWeight)}).
            </div>
            {props.onRecalculate && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8"
                disabled={recalcState === 'saving'}
                onClick={async () => {
                  setRecalcState('saving');
                  try {
                    await props.onRecalculate?.();
                    setRecalcState('idle');
                  } catch {
                    setRecalcState('error');
                  }
                }}
              >
                {recalcState === 'saving' ? 'Перерахунок…' : 'Перерахувати за чинним тарифом'}
              </Button>
            )}
            {recalcState === 'error' && <div className="text-red-600">Не вдалося перерахувати. Спробуйте ще раз.</div>}
          </div>
        )}
      </div>
    );
  }

  // Inline error has priority over fetched state (UA / no country picked yet).
  if (inlineErrorMessage) {
    return (
      <div className="text-xs text-yellow-700 bg-yellow-50 border border-yellow-200 rounded p-2">
        ⚠️ {inlineErrorMessage}
      </div>
    );
  }
  // Nothing to show until a fetch is possible. Stale cost from a previous
  // input combination is intentionally NOT rendered: shouldFetch guards both
  // the effect and the render path.
  if (!shouldFetch) return null;

  if (error) {
    return (
      <div className="text-xs text-yellow-700 bg-yellow-50 border border-yellow-200 rounded p-2">
        ⚠️ {error}
      </div>
    );
  }

  if (!cost) return null;

  return (
    <div className="bg-blue-50 rounded-lg p-3 text-sm space-y-1">
      <div className="font-medium text-blue-800 mb-1">Розрахунок вартості</div>
      {/* ТЗ §E4: фактична / об'ємна / розрахункова — окремими рядками. */}
      <div className="flex justify-between">
        <span className="text-gray-600">Фактична вага:</span>
        <span>{formatWeight(props.actualWeight)}</span>
      </div>
      <div className="flex justify-between">
        <span className="text-gray-600">Об&apos;ємна вага:</span>
        <span>{formatWeight(props.volumetricWeight)}</span>
      </div>
      <div className="flex justify-between border-t border-blue-200 pt-1">
        <span className="text-gray-600">Розрахункова вага ({WEIGHT_TYPE_LABELS[cost.weightType] || cost.weightType}):</span>
        <span className="font-medium">{formatWeight(cost.billableWeight)}</span>
      </div>
      {/* ТЗ §E4/§E14: «вартість доставки (слова в дужках забрати)» —
          лейбл і значення без жодних дужкових приміток. */}
      <div className="flex justify-between">
        <span className="text-gray-600">Вартість доставки:</span>
        <span>{formatCurrency(cost.deliveryCost, 'EUR')}</span>
      </div>
      {cost.insuranceCost > 0 && (
        <div className="flex justify-between">
          {/* ТЗ docx 21.09.26 (п.4): пояснюємо, чому страхування вже в сумі. */}
          <span className="text-gray-600">
            {/* ТЗ docx 23.12.26 (п.3): для Клієнта страхування не «обовʼязкове» — галочку можна зняти. */}
            Страхування{cost.insuranceAutoApplied && !props.clientFacing ? ' (обовʼязкове)' : ''}:
          </span>
          <span>{formatCurrency(cost.insuranceCost, 'EUR')}</span>
        </div>
      )}
      {cost.packagingCost > 0 && (
        <div className="flex justify-between">
          <span className="text-gray-600">Пакування:</span>
          <span>{formatCurrency(cost.packagingCost, 'EUR')}</span>
        </div>
      )}
      {/* ТЗ docx 29.06.26 «Тарифи»: «Доставка до порога будинку» — надбавка
          при адресній доставці. */}
      {cost.doorstepCost > 0 && (
        <div className="flex justify-between">
          <span className="text-gray-600">Доставка до порога будинку:</span>
          <span>{formatCurrency(cost.doorstepCost, 'EUR')}</span>
        </div>
      )}
      {/* ТЗ §E4: «пакет, якщо він був відмічений — має бути відображений
          і у переліку і у сумуванні». Показуємо рядок щойно введено суму
          Пакета (а не лише коли є ненульова комісія). «Слова в дужках» —
          прибрано (ТЗ §E4/§E14). */}
      {(props.parcelMoneyAmount ?? 0) > 0 && (
        <div className="flex justify-between">
          <span className="text-gray-600">Пакет:</span>
          <span>{formatCurrency(cost.parcelMoneyCost, 'EUR')}</span>
        </div>
      )}
      {/* ТЗ docx 04.11.26 (п.5): «Доплата за НП» — окремим рядком і в «Всього». */}
      {(cost.npSurchargeCost ?? 0) > 0 && (
        <div className="flex justify-between">
          <span className="text-gray-600">Доплата за НП:</span>
          <span>{formatCurrency(cost.npSurchargeCost ?? 0, 'EUR')}</span>
        </div>
      )}
      <div className="flex justify-between font-bold border-t border-blue-200 pt-1 mt-1">
        <span>Всього:</span>
        <span className="text-blue-800">{formatCurrency(cost.totalCost, 'EUR')}</span>
      </div>
    </div>
  );
}
