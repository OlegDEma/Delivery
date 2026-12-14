/**
 * Динамічний лейбл статусу з підстановкою країни.
 *
 * За ТЗ статуси «Прийнято до перевезення до …» та «В дорозі до …»
 * мають підставляти реальну країну призначення, а не загальний
 * «України / Європи».
 *
 * Країна береться з рейсу (trip.country) якщо рейс є, інакше —
 * generic label з STATUS_LABELS.
 */

import { STATUS_LABELS, type ParcelStatusType } from '@/lib/constants/statuses';
import { COUNTRY_LABELS_GENITIVE, COUNTRY_LABELS_ACCUSATIVE, type CountryCode } from '@/lib/constants/countries';

interface StatusContext {
  /** Країна рейсу (UA / NL / AT / DE) — якщо посилка прив'язана до рейсу. */
  tripCountry?: string | null;
  /** Напрямок — fallback коли рейсу ще нема. */
  direction?: string | null;
  /**
   * ТЗ docx 03.11.26 (п.5): країна Отримувача — коли рейсу ще немає, «Прийнято до
   * перевезення в Нідерланди» береться з неї (а не загальне «в Європу»).
   */
  destCountry?: string | null;
  /** ТЗ docx 04.10.26: джерело створення (client_web / client_telegram / worker). */
  createdSource?: string | null;
  /** ТЗ docx 04.10.26: роль того, хто створив посилку (profiles.role). */
  createdByRole?: string | null;
}

// ТЗ docx 04.10.26: «Створена клієнтом», «Створена водієм», «Створена суперадміном»…
const CREATED_BY_SUFFIX: Record<string, string> = {
  client: 'клієнтом',
  driver_courier: 'водієм',
  super_admin: 'суперадміном',
  admin: 'адміністратором',
  cashier: 'касиром',
  warehouse_worker: 'працівником складу',
};

/**
 * ТЗ docx 04.10.26: «Додай у цьому (лише у цьому) статусі до слова „Створена“
 * пояснення ким саме створена». Клієнтське джерело має пріоритет над роллю —
 * замовлення з сайту/Telegram завжди «клієнтом».
 */
function createdBySuffix(ctx: StatusContext): string | null {
  if (ctx.createdSource === 'client_web' || ctx.createdSource === 'client_telegram') {
    return CREATED_BY_SUFFIX.client;
  }
  return (ctx.createdByRole && CREATED_BY_SUFFIX[ctx.createdByRole]) || null;
}

export function statusLabel(status: ParcelStatusType | string, ctx: StatusContext = {}): string {
  const base = STATUS_LABELS[status as ParcelStatusType] || String(status);

  if (status === 'draft') {
    const suffix = createdBySuffix(ctx);
    return suffix ? `${base} ${suffix}` : base;
  }

  // Вибираємо країну призначення:
  // - Для «_to_ua» призначення завжди UA (Україна)
  // - Для «_to_eu» — країна рейсу (конкретна EU країна) або generic
  const destCountry: CountryCode | null = (() => {
    if (status === 'in_transit_to_ua' || status === 'accepted_for_transport_to_ua') {
      return 'UA';
    }
    if (status === 'in_transit_to_eu' || status === 'accepted_for_transport_to_eu') {
      const t = ctx.tripCountry || (ctx.destCountry && ctx.destCountry !== 'UA' ? ctx.destCountry : null);
      if (t && t in COUNTRY_LABELS_GENITIVE) return t as CountryCode;
      return null;
    }
    return null;
  })();

  if (!destCountry) return base;
  const gen = COUNTRY_LABELS_GENITIVE[destCountry];

  if (status === 'in_transit_to_ua' || status === 'in_transit_to_eu') {
    return `В дорозі до ${gen}`;
  }
  if (status === 'accepted_for_transport_to_ua' || status === 'accepted_for_transport_to_eu') {
    // ТЗ docx 03.11.26 (п.5): «Має бути чітко визначено країну — куди саме прийнято до
    // перевезення»: «Прийнято до перевезення в Україну» / «… в Нідерланди» (знахідний
    // відмінок), а не «до України». Ця функція — єдине джерело підпису статусу для
    // посилки, списків, рейсів, кабінету Клієнта і відстеження.
    return `Прийнято до перевезення в ${COUNTRY_LABELS_ACCUSATIVE[destCountry]}`;
  }
  return base;
}

/**
 * ТЗ docx 10.12.26 (Різне, п.3): «Треба змінити формулювання статусів які відображаються для
 * Клієнта… Для Працівників все залишається як було». У кабінеті Клієнта, відстеженні,
 * квитанції і Telegram-боті напрямок/країну зі статусу прибираємо:
 *   «Прийнято до перевезення в Україну / в Європу» → «Прийнято до перевезення»,
 *   «В дорозі до України / до Європи» → «В дорозі», «Доставлено (Україна / Європа)» → «Доставлено».
 * Решта статусів — як у Працівника (statusLabel).
 */
const CLIENT_STATUS_LABELS: Partial<Record<ParcelStatusType, string>> = {
  accepted_for_transport_to_ua: 'Прийнято до перевезення',
  accepted_for_transport_to_eu: 'Прийнято до перевезення',
  in_transit_to_ua: 'В дорозі',
  in_transit_to_eu: 'В дорозі',
  delivered_ua: 'Доставлено',
  delivered_eu: 'Доставлено',
};

export function clientStatusLabel(status: ParcelStatusType | string, ctx: StatusContext = {}): string {
  return CLIENT_STATUS_LABELS[status as ParcelStatusType] ?? statusLabel(status, ctx);
}
