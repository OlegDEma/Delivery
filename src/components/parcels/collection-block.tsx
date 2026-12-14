'use client';

import { useEffect, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { COUNTRY_LABELS, type CountryCode } from '@/lib/constants/countries';
import {
  COLLECTION_METHODS,
  COLLECTION_METHOD_LABELS,
  COLLECTION_METHOD_HINTS_CLIENT,
  COLLECTION_METHOD_ICONS,
  formatWorkingDays,
  nextWorkingDay,
  weekdayFromDate,
  WEEKDAY_LABELS_FULL,
  type CollectionMethod,
  type Weekday,
} from '@/lib/constants/collection';
import { formatDate } from '@/lib/utils/format';
import { isCourierAllowed, isPostalAllowed, isPickupPointAllowed } from '@/lib/utils/logistics-availability';
import { transliterateCity, normalizeCityForMatch } from '@/lib/utils/transliterate';
import { BarcodeScanButton } from '@/components/shared/barcode-scan-button';
import { TTN_AFTER_SHIPPING_REMINDER } from '@/lib/parcels/ttn-reminder';
import { COURIER_PICKUP_CONTACTS } from '@/lib/constants/courier-pickup-contacts';
import { SiteOverlayLink } from '@/components/client-portal/packing-guide-link';

export interface CollectionPointOption {
  id: string;
  name: string | null;
  country: string;
  city: string;
  address: string;
  postalCode: string | null;
  contactPhone: string | null;
  workingHours: string | null;
  workingDays: Weekday[];
  notes: string | null;
  maxCapacity: number | null;
  isActive: boolean;
}

export interface CollectionState {
  method: CollectionMethod | '';
  pointId: string;
  date: string;  // YYYY-MM-DD
  address: string;
  /**
   * Per ТЗ — при courier_pickup оператор обирає чи це «єдина посилка» (false)
   * чи «2+ посилок з цієї локації» (true). Впливає на мінімальний тариф.
   * Null коли method ≠ courier_pickup або відповідь ще не надана.
   */
  isMultiParcelPickup?: boolean | null;
  /** ТЗ docx 29.06.26 §2: поштовий код обраного пункту збору (авто-Індекс). */
  postalCode?: string | null;
  /**
   * ТЗ (docx 14.05.26 §b): для клієнтського «Як ви передасте» умовні поля.
   * «Виклик кур'єра» → Вулиця/Будинок/Орієнтир; «Пошта» → Номер складу.
   * Staff-варіант їх не використовує (там одне поле «Адреса забору»).
   */
  street?: string;
  building?: string;
  landmark?: string;
  warehouseNum?: string;
  /**
   * ТЗ docx 03.10.26 (п.2, п.4): номер ТТН Нової пошти (для EU-пошти — номер
   * накладної місцевого перевізника). Клієнт вводить його при способі «Пошта»,
   * далі він показується і Клієнту, і Працівнику замість ІТН.
   */
  npTtn?: string;
}

interface CollectionBlockProps {
  /** Country where the sender is — filters points. E.g. 'NL' */
  senderCountry: CountryCode | string | null;
  /** Sender city — drives «Виклик кур'єра» availability when sender is in UA. */
  senderCity?: string | null;
  value: CollectionState;
  onChange: (next: CollectionState) => void;
  /** If true, shows minimal client-portal UI. If false, full staff UI. */
  clientFacing?: boolean;
  /**
   * ТЗ docx 26.10.26: віконце ТТН у «Відправці поштою» з України. При оформленні («Ні, ще
   * не передав(ла)») його немає — посилку ще не відправлено; ТТН Клієнт вводить після
   * відправки. Показуємо лише при редагуванні замовлення (необовʼязкове).
   */
  showUaTtn?: boolean;
  /**
   * ТЗ docx 10.12.26 (Створення посилки Клієнтом): «при наявності у місті … Відправника пункту
   * збору та видачі — по замовчуванню пропонувати його». Якщо в місті Відправника є пункт
   * збору (і Клієнт сам ще нічого не обрав) — обираємо «Пункт збору» і перший пункт міста.
   * Немає пункту в місті — нічого не нав'язуємо (раніше «Пункт збору» стояв за замовчуванням
   * і там, де пунктів немає). Лише для нового замовлення (не для редагування).
   */
  autoPickupDefault?: boolean;
}

interface ServiceCity {
  id: string;
  country: string;
  city: string;
  acceptsCourierPickup: boolean;
  acceptsPostal: boolean;
  target?: 'sender' | 'receiver' | 'both';
  exceptions?: string[];
}

// Per ТЗ: «Передати водію» приховано. Залишаються три способи.
const METHODS: CollectionMethod[] = [
  COLLECTION_METHODS.PICKUP_POINT,
  COLLECTION_METHODS.COURIER_PICKUP,
  COLLECTION_METHODS.EXTERNAL_SHIPPING,
];

export function CollectionBlock({ senderCountry, senderCity, value, onChange, clientFacing = false, showUaTtn = false, autoPickupDefault = false }: CollectionBlockProps) {
  const [points, setPoints] = useState<CollectionPointOption[]>([]);
  // ТЗ docx 10.12.26: Клієнт сам обрав/очистив спосіб — автовибір пункту більше не втручається.
  const methodTouchedRef = useRef(false);
  // Спосіб обрано автоматично (пункт збору або єдиний доступний), а не Клієнтом — його можна
  // замінити пунктом збору / зняти, якщо в новому місті пунктів немає.
  const autoPickedRef = useRef(false);
  const [loadingPoints, setLoadingPoints] = useState(true);
  const [serviceCities, setServiceCities] = useState<ServiceCity[]>([]);

  // Initial fetch + refetch коли змінюється країна. setLoading(true) робимо
  // лише ASYNC після старту запиту, щоб уникнути sync-setState-in-effect.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingPoints(true);
      const qs = senderCountry ? `?country=${encodeURIComponent(senderCountry)}` : '';
      try {
        const r = await fetch(`/api/collection-points${qs}`);
        if (cancelled) return;
        const list: CollectionPointOption[] = r.ok ? await r.json() : [];
        if (cancelled) return;
        setPoints(list.filter(p => p.isActive));
      } finally {
        if (!cancelled) setLoadingPoints(false);
      }
    })();
    return () => { cancelled = true; };
  }, [senderCountry]);

  // Fetch ВСІ міста обслуговування (ТЗ docx 14.05.26): потрібні обидва
  // прапорці — acceptsCourierPickup (кур'єр по місту) та acceptsPostal
  // (пошта по країні), тож фільтр forCourierPickup тут не застосовуємо.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch('/api/service-cities');
        if (cancelled || !r.ok) return;
        const list: ServiceCity[] = await r.json();
        if (!cancelled) setServiceCities(list);
      } catch { /* best-effort */ }
    })();
    return () => { cancelled = true; };
  }, []);

  function setMethod(m: CollectionMethod | '') {
    methodTouchedRef.current = true;
    onChange({
      ...value,
      method: m,
      pointId: m === 'pickup_point' ? value.pointId : '',
      address: m === 'courier_pickup' ? value.address : '',
      // Умовні поля чистимо, коли метод їх не використовує.
      street: m === 'courier_pickup' ? value.street : '',
      building: m === 'courier_pickup' ? value.building : '',
      landmark: m === 'courier_pickup' ? value.landmark : '',
      warehouseNum: m === 'external_shipping' ? value.warehouseNum : '',
      // Reset multi-parcel flag коли вибір не courier_pickup.
      isMultiParcelPickup: m === 'courier_pickup' ? value.isMultiParcelPickup ?? null : null,
    });
  }

  // ТЗ (docx 20.06.26): «Виклик кур'єра» доступний ЗА ЗАМОВЧУВАННЯМ усюди;
  // заборонити можна для міста/країни в Логістиці. На staff боці CollectionBlock
  // не рендериться (спосіб гейтиться у формі Відправника).
  // ТЗ docx 29.06.26 §3: для EU-країн порівнюємо за латинізованою назвою.
  const senderCityMatch = transliterateCity(senderCity, senderCountry);
  // CollectionBlock — це сторона ВІДПРАВНИКА (як клієнт передасть нам посилку),
  // тож консультуємо обмеження для side='sender' (ТЗ docx 29.06.26).
  const courierPickupAvailableForClient =
    !clientFacing || isCourierAllowed(serviceCities, senderCountry, senderCityMatch, 'sender');

  // ТЗ (docx 20.06.26): «Пошта» (відправка нам поштою) — теж default available;
  // заборона через Логістику (місто/країна), окремо для відправника.
  const externalShippingAvailableForClient =
    !clientFacing || isPostalAllowed(serviceCities, senderCountry, senderCityMatch, 'sender');

  // ТЗ docx 09.07.26: «Пункт збору» — суто європейська опція (фізичні пункти
  // збору є лише в EU-країнах). Для відправника в Україні їх НЕ ПЕРЕДБАЧЕНО,
  // тож клієнту при напрямку «Україна → Європа» цю опцію взагалі не показуємо
  // (вона має бути фізично відсутня, а не задизейблена).
  // ТЗ docx 12.07.26: додатково опцію можна ЗАБОРОНИТИ для міста/країни в
  // «Містах обслуговування» — механізм як у Пошти/Виклику кур'єра.
  const pickupPointAvailableForClient =
    !clientFacing || (
      senderCountry !== 'UA' &&
      isPickupPointAllowed(serviceCities, senderCountry, senderCityMatch, 'sender')
    );

  // ТЗ (docx 14.05.26): перелік Пунктів збору — САМЕ для вибраного
  // населеного пункту (приклад Венло: точка є в Amsterdam, але не у Венло →
  // список порожній). Якщо місто ще не введено — показуємо всі по країні.
  const senderCityNorm = normalizeCityForMatch(senderCity, senderCountry);
  const pointsForCountry = points.filter(p =>
    (!senderCountry || p.country === senderCountry) &&
    (!senderCityNorm || p.city.trim().toLowerCase() === senderCityNorm)
  );

  // ТЗ Staff: «При виборі одного з трьох полів два інших зникають».
  // ТЗ Client (docx 14.05.26): навпаки — «Як Ви передасте нам посилку?» має
  // лишатись РОЗГОРНУТИМ (усі три картки видно). Тож згортаємо лише для staff.
  const hideOthers = !clientFacing && !!value.method;
  // ТЗ docx 02.07.26 (D8): у Клієнта заборонені/ненастроєні для країни-міста
  // опції способу передачі НЕ відображаємо взагалі (раніше показувались
  // задизейбленими з підписом «Опція тимчасово недоступна»).
  const isMethodForbiddenForClient = (m: CollectionMethod) =>
    (m === COLLECTION_METHODS.PICKUP_POINT && !pickupPointAvailableForClient) ||
    (m === COLLECTION_METHODS.COURIER_PICKUP && !courierPickupAvailableForClient) ||
    (m === COLLECTION_METHODS.EXTERNAL_SHIPPING && !externalShippingAvailableForClient);
  // ТЗ docx 26.10.26: «Так, вже передав(ла)» → «Кур'єром» можна обрати і там, де «Виклик
  // курʼєра» не пропонується (посилку вже віддали курʼєру). Тож при редагуванні такого
  // замовлення вже обраний спосіб лишаємо видимим, інакше картка «зникала» і нічого не
  // було виділено.
  const visibleMethods = (hideOthers ? METHODS.filter(m => m === value.method) : METHODS)
    .filter(m => !clientFacing || !isMethodForbiddenForClient(m) || m === value.method);

  // Перевірка 15.09.26 (перший прогін «як справжній клієнт» на чистій базі): коли для
  // міста відправника дозволено ЛИШЕ ОДИН спосіб (напр. Amsterdam — тільки «Виклик
  // курʼєра»), картка показувалась, але не була вибрана, а форма це не перевіряла —
  // сервер відповідав технічним «collectionMethod: Invalid option», і клієнт застрягав.
  // Єдиний доступний спосіб обираємо за клієнта автоматично.
  const onlyMethod = clientFacing && !value.method && !loadingPoints && visibleMethods.length === 1
    ? visibleMethods[0]
    : null;
  // ТЗ docx 10.12.26: «Пункт збору» за замовчуванням — лише коли він є в місті Відправника.
  // Похідна умова + ефект (стан живе у батька): місто з пунктом → «Пункт збору» і перший пункт
  // міста; місто змінилось на інше з пунктами → перший пункт нового міста; без пунктів → знімаємо
  // лише автоматичний вибір (вибір Клієнта не чіпаємо). Курʼєра/пошту, обрані раніше (чернетка),
  // не перебиваємо.
  const autoPickupPoint = clientFacing && autoPickupDefault && !methodTouchedRef.current && !loadingPoints
    && !!senderCityNorm && pickupPointAvailableForClient && pointsForCountry.length > 0
    // Перевірка 14.12.26: поки місто порожнє, єдиним способом лишається «Виклик курʼєра» і його
    // обирає onlyMethod — це теж автоматичний вибір, а не Клієнта, тож пункт його замінює.
    && (value.method === '' || value.method === 'pickup_point' || autoPickedRef.current)
    ? pointsForCountry[0]
    : null;
  const autoPickupStale = clientFacing && autoPickupDefault && !methodTouchedRef.current && !loadingPoints
    && autoPickedRef.current && value.method === 'pickup_point' && pointsForCountry.length === 0;
  useEffect(() => {
    if (autoPickupPoint) {
      if (value.method === 'pickup_point' && pointsForCountry.some((p) => p.id === value.pointId)) return;
      autoPickedRef.current = true;
      onChange({ ...value, method: 'pickup_point', pointId: autoPickupPoint.id, postalCode: autoPickupPoint.postalCode ?? '' });
    } else if (autoPickupStale) {
      autoPickedRef.current = false;
      onChange({ ...value, method: '', pointId: '' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPickupPoint?.id, autoPickupStale, value.method, value.pointId]);

  useEffect(() => {
    if (!onlyMethod) return;
    // Стейт живе у батька (new-order) — оновлюємо через onChange, як і при кліку.
    autoPickedRef.current = true;
    onChange({ ...value, method: onlyMethod });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onlyMethod]);

  return (
    <div className="space-y-3">
      {/* ТЗ §E13: фразу «Як Ви передасте нам посилку?» лишаємо ЛИШЕ вгорі
          вкладки (це заголовок картки в new-order). Дублюючий дрібний підпис
          тут — прибрано (ТЗ: «Ту ж фразу нижче дрібними буквами — видалити»). */}

      {/* Method cards */}
      <div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {visibleMethods.map(m => {
            const on = value.method === m;
            // Обраний спосіб не блокуємо (див. visibleMethods вище) — він лише показується вибраним.
            const disabled = !on && (
              (m === COLLECTION_METHODS.COURIER_PICKUP && !courierPickupAvailableForClient) ||
              (m === COLLECTION_METHODS.EXTERNAL_SHIPPING && !externalShippingAvailableForClient));

            return (
              <button
                key={m}
                type="button"
                disabled={disabled}
                onClick={() => !disabled && setMethod(m)}
                className={cn(
                  'text-left border rounded-lg p-3 transition-all',
                  on && 'border-blue-500 bg-blue-50 ring-2 ring-blue-200',
                  !on && !disabled && 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50',
                  disabled && 'border-gray-200 bg-gray-50 opacity-50 cursor-not-allowed'
                )}
              >
                <div className="flex items-center gap-2 mb-0.5">
                  <span className="text-lg">{COLLECTION_METHOD_ICONS[m]}</span>
                  <span className="font-medium text-sm">{COLLECTION_METHOD_LABELS[m]}</span>
                </div>
                {/* Підказки — лише для клієнта (per ТЗ, staff працює без них). */}
                {clientFacing && (
                  <div className="text-xs text-gray-500 leading-snug">
                    {COLLECTION_METHOD_HINTS_CLIENT[m]}
                    {disabled && m === COLLECTION_METHODS.COURIER_PICKUP && (
                      <div className="mt-1 text-amber-700">
                        Доступно лише в населених пунктах, де ми надаємо цю послугу
                        (налаштовується в розділі «Логістика»).
                      </div>
                    )}
                    {disabled && m === COLLECTION_METHODS.EXTERNAL_SHIPPING && (
                      <div className="mt-1 text-amber-700">
                        Опція тимчасово недоступна.
                      </div>
                    )}
                  </div>
                )}
              </button>
            );
          })}
        </div>
        {/* «Очистити вибір» — і для staff, і для клієнта (per ТЗ).
            Перевірка 15.09.26: коли клієнту доступний лише один спосіб (обраний
            автоматично), очищати нічого — кнопку ховаємо, інакше вона «не працює». */}
        {value.method && !(clientFacing && visibleMethods.length === 1) && (
          <button
            type="button"
            onClick={() => setMethod('')}
            className="mt-2 text-xs text-gray-500 hover:text-gray-700"
          >
            ⊘ Очистити вибір
          </button>
        )}
      </div>

      {/* Pickup point selection */}
      {value.method === 'pickup_point' && (
        <div className="border-t pt-3">
          <Label className="text-xs text-gray-500 mb-1 block">
            Пункт збору {senderCountry ? `(${COUNTRY_LABELS[senderCountry as CountryCode] || senderCountry})` : ''}
          </Label>

          {loadingPoints ? (
            <div className="text-sm text-gray-400">Завантаження пунктів…</div>
          ) : pointsForCountry.length === 0 ? (
            <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
              {senderCity
                ? `Для «${senderCity}» немає пунктів збору. Виберіть інший спосіб передачі.`
                : 'Поки що немає пунктів збору. Виберіть інший спосіб передачі.'}
            </div>
          ) : (
            <div className="space-y-2">
              {pointsForCountry.map(p => {
                const isSelected = value.pointId === p.id;
                const next = p.workingDays?.length ? nextWorkingDay(p.workingDays) : null;
                const today = weekdayFromDate(new Date());
                const acceptsToday = p.workingDays?.includes(today) ?? false;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => { methodTouchedRef.current = true; onChange({ ...value, pointId: p.id, postalCode: p.postalCode ?? '' }); }}
                    className={cn(
                      'w-full text-left border rounded-lg p-3 transition-all',
                      isSelected
                        ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-200'
                        : 'border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50'
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-sm">
                          {p.name || `${p.city}, ${p.address}`}
                        </div>
                        {p.name && (
                          <div className="text-xs text-gray-500">
                            {p.city}, {p.address}
                          </div>
                        )}
                        {p.workingDays?.length > 0 && (
                          <div className="text-xs text-gray-500 mt-1">
                            📅 {formatWorkingDays(p.workingDays)}
                            {p.workingHours && ` · ${p.workingHours}`}
                          </div>
                        )}
                        {p.contactPhone && (
                          <div className="text-xs text-gray-400">📞 {p.contactPhone}</div>
                        )}
                        {p.notes && (
                          <div className="text-xs text-amber-700 mt-1">ℹ️ {p.notes}</div>
                        )}
                      </div>
                      <div className="shrink-0 text-right">
                        {acceptsToday ? (
                          <span className="text-[10px] font-medium text-green-700 bg-green-100 px-1.5 py-0.5 rounded">
                            Сьогодні
                          </span>
                        ) : next ? (
                          <span className="text-[10px] font-medium text-blue-700 bg-blue-100 px-1.5 py-0.5 rounded">
                            {WEEKDAY_LABELS_FULL[weekdayFromDate(next)]}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Courier pickup */}
      {value.method === 'courier_pickup' && (
        <div className="border-t pt-3 space-y-3">
          {/* Per ТЗ Staff: запитання «Це буде єдина посилка від цього
              Відправника?» з двома чекбоксами. Вибір обов'язковий — впливає
              на мінімальний тариф. Для клієнта це не показуємо: оператор
              зробить вибір при прийнятті. */}
          {!clientFacing && (
            <div className="bg-amber-50 border border-amber-200 rounded p-2 space-y-1.5">
              <div className="text-xs font-medium text-amber-900">
                Це буде єдина посилка від цього Відправника?
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={value.isMultiParcelPickup === false}
                    onCheckedChange={(c) =>
                      c === true && onChange({ ...value, isMultiParcelPickup: false })
                    }
                  />
                  Одна посилка
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={value.isMultiParcelPickup === true}
                    onCheckedChange={(c) =>
                      c === true && onChange({ ...value, isMultiParcelPickup: true })
                    }
                  />
                  Дві або більше посилок
                </label>
              </div>
              {value.isMultiParcelPickup === null || value.isMultiParcelPickup === undefined ? (
                <div className="text-[11px] text-amber-700">
                  Відповідь обов&apos;язкова — від неї залежить мінімальна вартість посилки.
                </div>
              ) : null}
            </div>
          )}

          {/* Для staff лишаємо date + address. ТЗ для клієнта забороняє ці
              два поля (адреса = адреса відправника, дата визначається рейсом). */}
          {!clientFacing && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <Label className="text-xs text-gray-500">Бажана дата виїзду</Label>
                <Input
                  type="date"
                  value={value.date}
                  onChange={(e) => onChange({ ...value, date: e.target.value })}
                />
                {value.date && (
                  <p className="text-xs text-gray-400 mt-1">
                    {WEEKDAY_LABELS_FULL[weekdayFromDate(new Date(value.date))]},{' '}
                    {formatDate(value.date)}
                  </p>
                )}
              </div>
              <div>
                <Label className="text-xs text-gray-500">Адреса забору</Label>
                <Input
                  value={value.address}
                  onChange={(e) => onChange({ ...value, address: e.target.value })}
                  placeholder="Вулиця, дім, квартира, місто"
                />
              </div>
            </div>
          )}

          {/* ТЗ (docx 14.05.26 §b): для клієнта при «Виклик кур'єра» — окремі
              віконця Вулиця / Будинок / Орієнтир (замість одного «Адреса
              забору»). Населений пункт та Індекс беруться з картки «Відправник»
              вище. */}
          {/* ТЗ docx 10.12.26: «Обов'язково надішліть на номер кур'єра … вашу адресу з поштовим
              кодом до 09:00 у день збору у Вашому місті» + «Ознайомитись з розкладом збору
              посилок» (сторінка відкривається поверх форми, з кнопкою «← Повернутись»). */}
          {clientFacing && senderCountry && COURIER_PICKUP_CONTACTS[senderCountry] && (() => {
            const contact = COURIER_PICKUP_CONTACTS[senderCountry]!;
            return (
              <div className="rounded-lg border-2 border-red-300 bg-red-50 px-3 py-2 text-left" data-testid="courier-pickup-notice">
                <p className="text-sm font-bold text-gray-900 leading-snug">
                  «Обовʼязково надішліть на номер курʼєра{' '}
                  <a href={`tel:${contact.phone.replace(/\s/g, '')}`} className="whitespace-nowrap text-blue-700 underline">{contact.phone}</a>
                  {' '}(Viber, WhatsApp) вашу адресу з поштовим кодом до 09:00 у день збору у Вашому місті»
                </p>
                <SiteOverlayLink
                  url={contact.scheduleUrl}
                  title="Розклад збору посилок"
                  className="mt-1 inline-block text-sm font-semibold text-blue-700 underline"
                >
                  Ознайомитись з розкладом збору посилок
                </SiteOverlayLink>
              </div>
            );
          })()}
          {clientFacing && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs text-gray-500">Вулиця</Label>
                  <Input
                    value={value.street ?? ''}
                    onChange={(e) => onChange({ ...value, street: e.target.value })}
                    placeholder="Вулиця"
                  />
                </div>
                <div>
                  <Label className="text-xs text-gray-500">Будинок</Label>
                  <Input
                    value={value.building ?? ''}
                    onChange={(e) => onChange({ ...value, building: e.target.value })}
                    placeholder="№"
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs text-gray-500">Орієнтир</Label>
                <Input
                  value={value.landmark ?? ''}
                  onChange={(e) => onChange({ ...value, landmark: e.target.value })}
                  placeholder="Біля магазину..."
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* External shipping. ТЗ §E13/docx 14.05.26: при «Пошта» у клієнта —
          віконце «Номер складу» (для EU-країн з увімкненою поштою; для України його
          прибрано — ТЗ docx 26.10.26). Для UA показуємо реквізити нашого складу
          (ФОП Добровольський + НП Львів); для EU-клієнта — узагальнена підказка. */}
      {value.method === 'external_shipping' && senderCountry === 'UA' && (
        <div className="border-t pt-3 space-y-3">
          {/* ТЗ docx 26.10.26 («Ні, ще не передав(ла)» → «Відправка поштою»): «забрати
              обовʼязкове „Номер складу“», «забрати» віконце ТТН з підказкою, «залишити»
              адресу для відправки нижче. ТТН Клієнт вводить після відправки (у замовленні);
              при редагуванні замовлення віконце ТТН є — необовʼязкове. */}
          {clientFacing && showUaTtn && (
            <div>
              <Label className="text-xs text-gray-500">Номер ТТН Нової пошти</Label>
              <div className="flex gap-2 items-center">
                <Input
                  value={value.npTtn ?? ''}
                  onChange={(e) => onChange({ ...value, npTtn: e.target.value })}
                  placeholder="Напр. 59000123456789"
                  inputMode="numeric"
                  className="font-mono"
                />
                <BarcodeScanButton onResult={(ttn) => onChange({ ...value, npTtn: ttn })} label="Фото ТТН" />
              </div>
              {!value.npTtn?.trim() && (
                <p className="text-sm font-semibold text-orange-700 bg-orange-50 border border-orange-200 rounded px-2 py-1.5 mt-1.5 leading-snug">
                  📌 {TTN_AFTER_SHIPPING_REMINDER}
                </p>
              )}
            </div>
          )}
          <div className="text-xs text-gray-700 bg-amber-50 border border-amber-200 rounded p-3 space-y-2 leading-snug">
            <div className="font-medium text-amber-900">
              Відправте Вашу посилку нам Новою поштою
            </div>
            <div className="space-y-0.5">
              <div className="font-medium">Наша адреса:</div>
              <div>Львів</div>
              <div>Нова пошта, відділення №1</div>
              <div className="text-red-700 font-medium">
                ⚠️ ФОП Добровольський Андрій Ярославович
              </div>
              <div className="text-gray-500">
                (відправляти лише на фізичну особу-підприємця — ФОП)
              </div>
              <div>
                тел. <span className="font-medium">+380673320502</span>
              </div>
              <div className="text-red-700">
                ⚠️ Лише на цей номер телефону (інакше посилку не видадуть на пошті)
              </div>
              <div>При потребі — ЄДРПОУ 2236117857</div>
            </div>
            <div className="space-y-0.5">
              <div className="font-medium text-amber-900">ОБОВ&apos;ЯЗКОВО</div>
              {/* ТЗ docx 30.10.26: фраза після «ОБОВ'ЯЗКОВО» — дослівно в редакції клієнта,
                  трьома рядками; перелік даних нижче — без змін. */}
              <div>До посилки необхідно додати супровідний листок.</div>
              <div>Не клейте його на посилку, покладіть в середину на самий верх.</div>
              <div>У цьому листку продублюйте дані кінцевого отримувача:</div>
              <ul className="list-disc pl-4">
                <li>країна отримання</li>
                <li>місто отримання</li>
                <li>прізвище та ім&apos;я українською мовою (виняток — іноземні прізвища)</li>
                <li>актуальний номер телефону в Європі — ОБОВ&apos;ЯЗКОВО з кодом країни</li>
              </ul>
              <div className="text-gray-500">
                Це може бути й український номер (але краще давати місцевий, якщо є).
              </div>
            </div>
          </div>
        </div>
      )}
      {value.method === 'external_shipping' && senderCountry !== 'UA' && (
        <div className="border-t pt-3 space-y-3">
          {/* ТЗ (docx 14.05.26 §b): «Номер складу» для клієнта — і коли пошта
              увімкнена для EU-країни (інакше ця гілка не покажеться). */}
          {clientFacing && (
            <div>
              <Label className="text-xs text-gray-500">Номер складу</Label>
              <Input
                value={value.warehouseNum ?? ''}
                onChange={(e) => onChange({ ...value, warehouseNum: e.target.value })}
                placeholder="Напр. 5"
                inputMode="numeric"
              />
            </div>
          )}
          {/* ТЗ docx 03.10.26 (п.2): для EU-пошти — номер накладної перевізника. */}
          {clientFacing && (
            <div>
              <Label className="text-xs text-gray-500">Номер накладної (трек-номер)</Label>
              <Input
                value={value.npTtn ?? ''}
                onChange={(e) => onChange({ ...value, npTtn: e.target.value })}
                placeholder="Номер відправлення локальної пошти"
              />
            </div>
          )}
          <div className="text-xs text-gray-500 bg-gray-50 rounded p-2">
            Після створення замовлення ми надішлемо вам адресу нашого складу в{' '}
            {senderCountry ? COUNTRY_LABELS[senderCountry as CountryCode] : 'Європі'},
            куди треба відправити посилку локальною поштою (PostNL/DPD тощо).
            <br />
            Додайте трек-номер у деталях замовлення коли відправите.
          </div>
        </div>
      )}

      {/* Direct to driver hint */}
      {value.method === 'direct_to_driver' && (
        <div className="border-t pt-3">
          <div className="text-xs text-gray-500 bg-gray-50 rounded p-2">
            Водій звʼяжеться з вами за 1-2 дні до рейсу.
            Ми доберемо рейс з найближчою датою до вашої.
          </div>
          <div className="mt-2">
            <Label className="text-xs text-gray-500">Бажана дата (опціонально)</Label>
            <Input
              type="date"
              value={value.date}
              onChange={(e) => onChange({ ...value, date: e.target.value })}
            />
          </div>
        </div>
      )}
    </div>
  );
}
