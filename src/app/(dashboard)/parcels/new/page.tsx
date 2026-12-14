'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ClientSearch } from '@/components/clients/client-search';
import { ClientCreateForm, type ClientCreateMeta } from '@/components/clients/client-create-form';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DescriptionAutocomplete } from '@/components/parcels/description-autocomplete';
import { CostCalculator } from '@/components/parcels/cost-calculator';
import { PlacesEditor, usePlacesDraft } from '@/components/parcels/places-editor';
import { ParcelExtrasEditor, useParcelExtrasDraft } from '@/components/parcels/parcel-extras-editor';
import { handleFlowEnter, focusFlowElement, focusInvalidField } from '@/lib/ui/focus-flow';
import { FieldHint } from '@/components/shared/field-hint';
import { CapitalizeInput } from '@/components/shared/capitalize-input';
import { Breadcrumbs } from '@/components/shared/breadcrumbs';
import { type TripOption } from '@/components/parcels/trip-selector';
import { effectiveTripStatus } from '@/lib/trips/schedule';
import { type CollectionState } from '@/components/parcels/collection-block';
import { PhoneInput } from '@/components/shared/phone-input';
import { isPickupPointPricing, isAddressDeliveryPricing } from '@/lib/utils/pricing-flags';
import { INSURANCE_AUTO_THRESHOLD_EUR } from '@/lib/constants/insurance';
import { BarcodeScanButton } from '@/components/shared/barcode-scan-button';
import type { NpSenderFromLabel } from '@/lib/utils/np-waybill-ocr';
import { tripRouteLabel } from '@/lib/constants/countries';
import { formatDate } from '@/lib/utils/format';
import { declaredCurrencyFor, declaredCurrencyLabel as declaredCurrencyLabelOf } from '@/lib/constants/declared-currency';

// ТЗ docx 09.10.26 (п.4): опис відправлення за замовчуванням.
const DEFAULT_DESCRIPTION = 'Побутові речі';
// ТЗ docx 09.10.26 (п.5): платник за замовчуванням за напрямком.
function defaultPayer(direction: string): 'sender' | 'receiver' {
  return direction === 'ua_to_eu' ? 'receiver' : 'sender';
}

interface SelectedClient {
  id: string;
  phone: string;
  firstName: string;
  lastName: string;
  middleName: string | null;
  country: string | null;
  addresses: {
    id: string;
    country: string;
    city: string;
    street: string | null;
    building: string | null;
    apartment: string | null;
    postalCode: string | null;
    landmark: string | null;
    npWarehouseNum: string | null;
    npPoshtamatNum: string | null;
    deliveryMethod: string;
    usageCount: number;
  }[];
}

export default function NewParcelPage() {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Load repeat data if ?repeat=parcelId
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const repeatId = params.get('repeat');
    if (!repeatId) return;

    fetch(`/api/parcels/${repeatId}`).then(r => r.ok ? r.json() : null).then(data => {
      if (!data) return;
      setDirection(data.direction);
      setShipmentType(data.shipmentType);
      setDescription(data.description || '');
      setPayerChoice(data.payer);
      setPaymentMethod(data.paymentMethod);
      setPaymentInUkraine(data.paymentInUkraine);
      // ТЗ docx 27.11.26: рейс не копіюємо — посилка сама прив'язується до найближчого
      // актуального рейсу (ТЗ 28.09.26 «копія невидима Водію» закриває саме автоприв'язка).
      // Set sender/receiver from data
      if (data.sender) {
        setSender({
          id: data.sender.id, phone: data.sender.phone,
          firstName: data.sender.firstName, lastName: data.sender.lastName,
          middleName: null, country: null, addresses: data.sender.addresses || [],
        });
      }
      if (data.receiver) {
        setReceiver({
          id: data.receiver.id, phone: data.receiver.phone,
          firstName: data.receiver.firstName, lastName: data.receiver.lastName,
          middleName: null, country: null, addresses: data.receiver.addresses || [],
        });
        if (data.receiverAddressId) setReceiverAddressId(data.receiverAddressId);
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Receiver (first, as per TZ)
  const [receiver, setReceiver] = useState<SelectedClient | null>(null);
  const [receiverAddressId, setReceiverAddressId] = useState<string>('');
  const [recvDeliveryMethod, setRecvDeliveryMethod] = useState<string>('address');
  const [recvPostalCode, setRecvPostalCode] = useState('');
  const [recvCity, setRecvCity] = useState('');
  const [recvStreet, setRecvStreet] = useState('');
  const [recvBuilding, setRecvBuilding] = useState('');
  const [recvNpWarehouse, setRecvNpWarehouse] = useState('');
  const [recvLandmark, setRecvLandmark] = useState('');
  const [recvPickupPointText, setRecvPickupPointText] = useState('');
  const [recvPhoneOverride, setRecvPhoneOverride] = useState('');

  // Sender
  const [sender, setSender] = useState<SelectedClient | null>(null);
  const [senderAddressId, setSenderAddressId] = useState<string>('');
  const [senderDeliveryMethod, setSenderDeliveryMethod] = useState<string>('address');
  const [senderPostalCode, setSenderPostalCode] = useState('');
  const [senderCity, setSenderCity] = useState('');
  const [senderStreet, setSenderStreet] = useState('');
  const [senderBuilding, setSenderBuilding] = useState('');
  const [senderNpWarehouse, setSenderNpWarehouse] = useState('');
  const [senderLandmark, setSenderLandmark] = useState('');
  const [senderPickupPointText, setSenderPickupPointText] = useState('');
  // ТЗ docx 29.06.26 §1: обраний пункт збору (з адресою) — для підсумку Відправника.
  const [senderPickupPoint, setSenderPickupPoint] = useState<ClientCreateMeta['pickupPoint'] | null>(null);
  const [senderPhoneOverride, setSenderPhoneOverride] = useState('');

  // Parcel details — last selected direction is persisted per-browser (per ТЗ).
  // Read localStorage AFTER mount to avoid SSR/CSR hydration mismatch
  // (server has no window, so first render must use the static default).
  const [direction, setDirection] = useState<string>('eu_to_ua');
  useEffect(() => {
    const stored = window.localStorage.getItem('parcel:lastDirection');
    if (stored && stored !== direction) setDirection(stored);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    window.localStorage.setItem('parcel:lastDirection', direction);
  }, [direction]);

  // ТЗ docx 21.08.26: префіл із Маршрутного листа («Створити посилку» по ручній
  // адресі). Дані адреси йдуть у ClientSearch → форма клієнта відкривається
  // автоматично вже заповненою (ПІБ/решту працівник дозаповнює). Читаємо query
  // синхронно (без ефекту) — на сервері window немає, тому lazy-ініціалізатор.
  const [routePrefill] = useState<null | {
    role: 'sender' | 'receiver';
    dir?: string;
    phone?: string; firstName?: string; lastName?: string;
    country?: string; city?: string; street?: string; postalCode?: string;
  }>(() => {
    if (typeof window === 'undefined') return null;
    const p = new URLSearchParams(window.location.search);
    const r = p.get('role');
    if (r !== 'sender' && r !== 'receiver') return null;
    // ТЗ docx 30.08.26: у МЛ прізвище та імʼя вводяться ОКРЕМИМИ полями — беремо їх
    // напряму. Для старих записів лишається розбір склеєного «Прізвище Імʼя».
    const name = (p.get('name') || '').trim();
    const [legacyLast, ...legacyRest] = name ? name.split(/\s+/) : [];
    return {
      role: r,
      dir: p.get('dir') || undefined,
      phone: p.get('phone') || undefined,
      lastName: p.get('lastName') || legacyLast || undefined,
      firstName: p.get('firstName') || (legacyRest.length ? legacyRest.join(' ') : undefined),
      country: p.get('country') || undefined,
      city: p.get('city') || undefined,
      street: p.get('address') || undefined,
      postalCode: p.get('postalCode') || undefined,
    };
  });

  // Напрямок із префілу МЛ має пріоритет над збереженим у localStorage.
  useEffect(() => {
    if (routePrefill?.dir === 'eu_to_ua' || routePrefill?.dir === 'ua_to_eu') {
      setDirection(routePrefill.dir);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [shipmentType, setShipmentType] = useState<string>('parcels_cargo');
  // ТЗ docx 09.10.26 (п.4): «Опис відправлення» за замовчуванням — «Побутові речі»
  // (можна змінити).
  const [description, setDescription] = useState(DEFAULT_DESCRIPTION);

  // Auto-fill description when shipment type changes
  function handleShipmentTypeChange(val: string) {
    setShipmentType(val);
    if (val === 'documents') setDescription('Документи');
    else if (val === 'tires_wheels') setDescription('Шини та диски');
    else if (description === 'Документи' || description === 'Шини та диски') setDescription(DEFAULT_DESCRIPTION);
  }
  const [declaredValue, setDeclaredValue] = useState('');
  const [insurance, setInsurance] = useState(false);
  // ТЗ docx 21.09.26 (п.4): понад 50 € оголошеної вартості (для UA→EU —
  // гривневий еквівалент) страхування вмикається автоматично на сервері.
  // Прапорець приходить з «Розрахунку вартості» — блокуємо чекбокс, щоб
  // оператор не знімав те, що вже враховано в сумі.
  const [insuranceAuto, setInsuranceAuto] = useState(false);
  // ТЗ docx 08.10.26: поріг автострахування — з тарифу напрямку (через калькулятор);
  // константа — лише значення, поки тариф ще не завантажено.
  const [insuranceThresholdEur, setInsuranceThresholdEur] = useState(INSURANCE_AUTO_THRESHOLD_EUR);

  // «Пакет» (per ТЗ) — sender's cash transfer to receiver. The amount is NOT
  // a delivery cost; the calculator computes a % fee from it instead. Empty
  // string means «opt-out» — Пакет row hidden from receipt and total.
  const [parcelMoneyAmount, setParcelMoneyAmount] = useState('');
  const [parcelMoneyEnabled, setParcelMoneyEnabled] = useState(false);

  // Currency for declared value depends on sender's country (UA → грн, EU → €).
  // Якщо sender ще не обраний — спираємось на напрямок: ua_to_eu означає
  // що відправник в Україні (грн), eu_to_ua — у EU (євро).
  // Країна — з ОБРАНОЇ адреси відправлення (клієнт може жити в Нідерландах, а
  // відправляти з Києва), а вже потім — з картки клієнта.
  const senderCountry = (sender?.addresses.find((a) => a.id === senderAddressId) ?? sender?.addresses[0])?.country
    || sender?.country || null;
  // ТЗ docx 02.07.26 (D4): «Доставка до порога будинку» доступна ЛИШЕ для напрямку
  // Європа→Україна І лише при Адресній доставці Отримувача. Інакше — ховаємо чекбокс
  // і не застосовуємо опцію (навіть якщо була відмічена раніше).
  const canDoorstep = direction === 'eu_to_ua' && recvDeliveryMethod === 'address';
  // ТЗ docx 19.11.26: оголошена вартість — завжди у валюті країни, звідки йде посилка
  // (Україна → Європа — грн, Європа → Україна — євро), незалежно від картки Відправника.
  const declaredCurrency = declaredCurrencyFor(direction);
  const declaredCurrencyLabel = declaredCurrencyLabelOf(declaredCurrency);

  // ТЗ docx 04.11.26 (п.8): «Параметри відправлення» — спільний блок зі сторінкою
  // редагування (ті самі механізми: загальні параметри, додавання/копіювання місць).
  const placesDraft = usePlacesDraft();
  const places = placesDraft.places;
  // ТЗ docx 19.11.26: «Примітка і фото» — той самий блок, що у формі «Редагувати».
  const extras = useParcelExtrasDraft();

  // ТЗ docx 04.11.26 (п.5): «Доплата за НП» (EUR) — у «Додаткових послугах».
  const [npSurchargeEnabled, setNpSurchargeEnabled] = useState(false);
  const [npSurchargeAmount, setNpSurchargeAmount] = useState('');
  const npSurcharge = npSurchargeEnabled ? Number(npSurchargeAmount) || 0 : 0;

  // Payment  // Payment
  // ТЗ docx 09.10.26 (п.5): платник за замовчуванням — «Україна→Європа» Отримувач,
  // «Європа→Україна» Відправник. Поки Працівник не обрав сам — слідуємо за напрямком.
  const [payerChoice, setPayerChoice] = useState<string | null>(null);
  const payer = payerChoice ?? defaultPayer(direction);
  const [paymentMethod, setPaymentMethod] = useState<string>('cash');
  const [paymentInUkraine, setPaymentInUkraine] = useState(false);
  const [needsPackaging, setNeedsPackaging] = useState(false);
  // ТЗ docx 01.07.26: opt-in чекбокс «Доставка до порога будинку» під Пакуванням.
  const [doorstepDelivery, setDoorstepDelivery] = useState(false);
  // Send invoice via SMS — per ТЗ: «на телефонний номер Платника за доставку
  // відправляється повідомлення». Phone defaults to payer's stored phone.
  const [sendInvoice, setSendInvoice] = useState(false);
  const [invoicePhone, setInvoicePhone] = useState('');

  // ТЗ docx 27.11.26 (Прив'язка посилки до Поїздки/Рейсу): «При створенні посилки будь ким
  // посилка автоматично повинна бути прив'язана до найближчої актуальної поїздки… Все
  // перекреслене забрати. Залишити лише повідомлення» — вибору рейсу («ковбаси» рейсів,
  // «Вибрати зі списку рейсів» / «Без рейсу») більше немає; рейс підбирає сервер
  // (findNearestTrip). Список рейсів лишається лише для попереднього розрахунку вартості
  // (країна рейсу) і для рейсу, з якого посилку створюють (?tripId).
  const [trips, setTrips] = useState<TripOption[]>([]);
  // ТЗ docx 09.10.26 (п.1): посилка створюється «з середовища» рейсу (?tripId=…) —
  // автоматично прив'язується до нього, список рейсів («ковбасу») не показуємо.
  // Читаємо ?tripId після монтування — на сервері URL-параметрів немає, інакше
  // розбіжність гідрації.
  const [lockedTripId, setLockedTripId] = useState<string>('');
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get('tripId');
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (t) setLockedTripId(t);
  }, []);
  const lockedTrip = lockedTripId ? trips.find((t) => t.id === lockedTripId) ?? null : null;
  useEffect(() => {
    if (lockedTrip && lockedTrip.direction !== direction) setDirection(lockedTrip.direction);
  }, [lockedTrip, direction]);
  // ТЗ docx 08.10.26: ТТН з паперової декларації НП (Україна→Європа) — вводиться або сканується камерою.
  const [npTtn, setNpTtn] = useState('');

  // ТЗ §E11 (Bug 5 з docx 03.06.2026): «Розрахункова вага» у блоці підсумків
  // має рахуватись СВОЇМ правилом (custom 0.5/0.5 за замовч.), а НЕ
  // Math.max(факт, об'ємна). Підтягуємо тариф для напрямку+країни, щоб
  // локальний preview збігся з канонічним розрахунком CostCalculator.
  type PricingRule = { country: string; direction: string; weightType: 'actual'|'volumetric'|'average'|'custom'; weightCustomFactualFraction?: number };
  const [pricingConfigs, setPricingConfigs] = useState<PricingRule[]>([]);
  useEffect(() => {
    fetch('/api/pricing').then(r => r.ok ? r.json() : []).then(setPricingConfigs);
  }, []);

  // Collection (EU→UA only): how we receive the parcel
  const [collection, setCollection] = useState<CollectionState>({
    method: '',
    pointId: '',
    date: '',
    address: '',
    isMultiParcelPickup: null,
  });

  useEffect(() => {
    fetch('/api/trips').then(r => r.ok ? r.json() : []).then(setTrips);
  }, []);

  // ТЗ docx 04.10.26: «посилка автоматично прив'язується до найближчого наявного
  // рейсу». Поки Працівник сам не вибрав рейс — підставляємо найближчий: той самий
  // напрямок, EU-країна (EU→UA — країна Відправника, UA→EU — Отримувача),
  // «Заплановано»/«В дорозі», дата не раніше сьогодні. Вибір лишається за ним —
  // можна клікнути інший рейс або «Без рейсу».
  // Обрані адреси сторін (за id), а не перша адреса клієнта — у клієнта бувають
  // адреси в різних країнах (ТЗ docx 09.10.26).
  const selectedRecvAddr = receiver?.addresses.find((a) => a.id === receiverAddressId) ?? receiver?.addresses[0] ?? null;
  const selectedSenderAddr = sender?.addresses.find((a) => a.id === senderAddressId) ?? sender?.addresses[0] ?? null;
  const receiverEuCountry = selectedRecvAddr?.country || null;
  const nearestTripId = (() => {
    const euCountry = direction === 'eu_to_ua' ? senderCountry : receiverEuCountry;
    if (!euCountry || euCountry === 'UA') return '';
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const candidates = trips
      .filter((t) =>
        t.direction === direction &&
        t.country === euCountry &&
        // ТЗ docx 27.11.26: статус — за розкладом (Працівнику доступний і рейс «В дорозі»).
        ['planned', 'in_progress'].includes(effectiveTripStatus(t)) &&
        new Date(t.departureDate).getTime() >= today.getTime() - 10 * 86_400_000)
      .sort((a, b) => new Date(a.departureDate).getTime() - new Date(b.departureDate).getTime());
    return candidates[0]?.id ?? '';
  })();
  // Лише для попереднього розрахунку вартості — сервер прив'язує посилку сам.
  const effectiveTripId = lockedTripId || nearestTripId;
  const tripEuCountry = (() => {
    const t = trips.find((tr) => tr.id === effectiveTripId);
    return t?.country && t.country !== 'UA' ? t.country : null;
  })();

  // EU-країна для live-калькулятора вартості. Для eu_to_ua вона може бути
  // визначена ОБРАНИМ РЕЙСОМ — навіть якщо в картці відправника країна ще
  // не збережена (типово коли відправника створюють разом із посилкою).
  // Без цього fallback'у блок «Розрахунок вартості» мовчки не показувався.
  const calcSenderCountry =
    sender?.country
    || sender?.addresses[0]?.country
    || (direction === 'eu_to_ua'
        ? (() => {
            const t = trips.find(tr => tr.id === effectiveTripId);
            return t?.country && t.country !== 'UA' ? t.country : null;
          })()
        : null);

  // ТЗ docx 10.12.26 (п.6): європейська країна тарифу — як на сервері (рейс → сторона в Європі).
  // Раніше «Розрахункова вага» в «Параметрах відправлення» шукала тариф за країною Відправника,
  // і для Україна → Європа («UA») тариф не знаходився — рахувалось 50/50 замість правила тарифу.
  const pricingEuCountry =
    tripEuCountry
    || (direction === 'eu_to_ua'
      ? (calcSenderCountry && calcSenderCountry !== 'UA' ? calcSenderCountry : null)
      : (receiverEuCountry && receiverEuCountry !== 'UA' ? receiverEuCountry : null));

  // Auto-select last-used address (sorted by API by role+date) and fill editable fields
  function handleReceiverSelect(client: SelectedClient) {
    setReceiver(client);
    setError('');
    const addr = client.addresses[0] as (typeof client.addresses)[number] & { pickupPointText?: string | null } | undefined;
    if (addr) {
      setReceiverAddressId(addr.id);
      setRecvDeliveryMethod(addr.deliveryMethod || 'address');
      setRecvPostalCode(addr.postalCode || '');
      setRecvCity(addr.city || '');
      setRecvStreet(addr.street || '');
      setRecvBuilding(addr.building || '');
      setRecvNpWarehouse(addr.npWarehouseNum || '');
      setRecvLandmark(addr.landmark || '');
      setRecvPickupPointText(addr.pickupPointText || '');
    } else {
      setRecvPostalCode(''); setRecvCity(''); setRecvStreet(''); setRecvBuilding(''); setRecvNpWarehouse(''); setRecvLandmark(''); setRecvPickupPointText('');
    }
  }

  function handleSenderSelect(client: SelectedClient, meta?: ClientCreateMeta) {
    setSender(client);
    // ТЗ docx 29.06.26 §1: запам'ятовуємо обраний пункт збору (з адресою) для
    // показу в підсумку Відправника.
    setSenderPickupPoint(meta?.pickupPoint ?? null);
    // Якщо валідація залишила помилку «Виберіть відправника» з попереднього
    // натискання Submit — миттєво ховаємо її, бо причину усунули.
    setError('');
    const addr = client.addresses[0] as (typeof client.addresses)[number] & { pickupPointText?: string | null } | undefined;
    if (addr) {
      setSenderAddressId(addr.id);
      setSenderDeliveryMethod(addr.deliveryMethod || 'address');
      setSenderPostalCode(addr.postalCode || '');
      setSenderCity(addr.city || '');
      setSenderStreet(addr.street || '');
      setSenderBuilding(addr.building || '');
      setSenderNpWarehouse(addr.npWarehouseNum || '');
      setSenderLandmark(addr.landmark || '');
      setSenderPickupPointText(addr.pickupPointText || '');
      // ТЗ (docx 13.06.26 §5a): спосіб відправки тепер вибирається у формі
      // Відправника (його адреса), а не окремими прямокутниками. Виводимо
      // collectionMethod з deliveryMethod адреси — він драйвить мінімальний
      // тариф (isCourierPickup/isPickupPoint), тож ціни лишаються коректні:
      //   Виклик кур'єра (address) → courier_pickup
      //   Пошта (np_warehouse)      → external_shipping
      //   Пункт збору (pickup_point)→ pickup_point
      const dm = addr.deliveryMethod || 'address';
      const method: CollectionState['method'] =
        dm === 'np_warehouse' ? 'external_shipping'
        : dm === 'pickup_point' ? 'pickup_point'
        : 'courier_pickup';
      setCollection({
        // ТЗ docx 29.06.26 §1: прив'язуємо id обраного пункту (раніше завжди '')
        // — потрібно для збереження collectionPointId у посилці.
        method, pointId: method === 'pickup_point' ? (meta?.pickupPoint?.id ?? '') : '', date: '', address: '',
        // ТЗ §a: відповідь «Одна/Дві посилки» тепер дає форма Відправника
        // (meta). Для не-courier методів вона не застосовна → null.
        isMultiParcelPickup: method === 'courier_pickup' ? (meta?.isMultiParcelPickup ?? null) : null,
      });
    } else {
      setSenderPostalCode(''); setSenderCity(''); setSenderStreet(''); setSenderBuilding(''); setSenderNpWarehouse(''); setSenderLandmark(''); setSenderPickupPointText('');
      setSenderPickupPoint(null);
      setCollection({ method: '', pointId: '', date: '', address: '', isMultiParcelPickup: null });
    }
  }

  // Per ТЗ: Cashless is allowed in any country (UA or EU, both in UAH);
  // only constraint is «Готівка неможлива у випадку оплати в Україні».
  // So: Cashless does NOT force "Оплата в Україні" anymore;
  // but ticking "Оплата в Україні" forces Cashless.
  function handlePaymentMethodChange(val: string) {
    if (val === 'cash' && paymentInUkraine) {
      // Cash impossible if payment is in UA — reject.
      return;
    }
    setPaymentMethod(val);
  }
  function handlePaymentInUkraineChange(checked: boolean) {
    setPaymentInUkraine(checked);
    if (checked) setPaymentMethod('cashless');
  }

  // Totals
  const totalWeight = placesDraft.totalWeight;
  const totalVolWeight = placesDraft.totalVolWeight;

  // ТЗ docx 04.11.26 (п.3): пропущене віконце — нагадування + курсор у нього з підсвіткою.
  function failAt(message: string, field: string) {
    setError(message);
    focusInvalidField(field);
  }

  // ТЗ docx 04.11.26 (п.1): куди йде курсор після підтвердження Отримувача / Відправника.
  const flowEl = (selector: string) => document.querySelector<HTMLElement>(selector);
  const afterReceiver = () => flowEl('[data-flow-id="sender-search"]') ?? flowEl('[data-field="declared-value"]');
  const afterSender = () => flowEl('[data-field="declared-value"]');

  // ТЗ docx 04.11.26 (п.6): ТТН Нової пошти → дані Відправника з НП (Україна → Європа).
  const [npLookupBusy, setNpLookupBusy] = useState(false);
  // ТЗ docx 18.11.26: етап — запит до НП чи читання блоку «Відправник» з наклейки.
  const [npLookupStage, setNpLookupStage] = useState<'np' | 'label'>('np');
  const [npLookupError, setNpLookupError] = useState('');
  const [npSenderPrefill, setNpSenderPrefill] = useState<null | {
    key: number;
    phone: string;
    lastName?: string; firstName?: string; middleName?: string;
    city?: string; npWarehouseNum?: string;
    existing: SelectedClient | null;
    /** ТЗ docx 18.11.26: ПІБ і телефон прочитано з наклейки (а не з даних НП). */
    fromLabel: boolean;
    /** ТЗ docx 18.11.26: телефону Відправника немає ні в НП, ні на кадрі — вписати вручну. */
    missing: boolean;
  }>(null);

  /**
   * ТЗ docx 18.11.26 («Щодо даних Відправника»): дані мають бути саме тієї ТТН. Нова пошта для
   * накладних, оформлених з кабінету ФОП, віддає ПІБ і телефон самого ФОП — раніше вони й
   * підставлялись (разом із його збереженою адресою) для будь-якої ТТН. Тепер: місто, відділення
   * й оголошена цінність — з НП (саме цієї ТТН), а ПІБ і телефон — з НП лише коли там справжній
   * Відправник, інакше — з блоку «ВІДПРАВНИК» на кадрі сканування (lib/utils/np-waybill-ocr).
   */
  /** true — ПІБ і телефон Відправника відомі (з НП або з картки клієнта); false — треба з наклейки. */
  async function lookupNpSender(rawTtn: string, frame?: Blob | null): Promise<boolean> {
    const ttn = rawTtn.replace(/\D/g, '');
    setNpLookupError('');
    if (ttn.length !== 14) { setNpLookupError('Номер ТТН — 14 цифр'); return false; }
    setNpLookupBusy(true);
    setNpLookupStage('np');
    // Читання наклейки (кілька секунд) — паралельно з запитом до НП.
    const labelPromise = frame
      ? import('@/lib/utils/np-waybill-ocr').then((m) => m.recognizeNpSender(frame)).catch(() => null)
      : Promise.resolve(null);
    try {
      const res = await fetch(`/api/nova-poshta/ttn-sender?ttn=${ttn}`);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) { setNpLookupError(data?.error || 'Не вдалося отримати дані з Нової пошти'); return false; }
      // ТЗ docx 18.11.26: «Оголошена цінність теж має бути перенесена з даних посилки у
      // відповідне поле» — якщо Працівник ще не ввів свою (у грн, як і на накладній).
      if (Number(data.announcedPrice) > 0) {
        setDeclaredValue((v) => (Number(v) > 0 ? v : String(data.announcedPrice)));
      }
      let label: Awaited<typeof labelPromise> = null;
      if (frame && (!data.phone || !data.lastName)) {
        setNpLookupStage('label');
        label = await Promise.race([
          labelPromise,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 30000)),
        ]);
      }
      const phone: string = data.phone || label?.phone || '';
      // Відправник уже є в базі (за телефоном) — оновлюємо його картку, а не створюємо дубль.
      let existing: SelectedClient | null = null;
      if (phone) {
        const found = await fetch(`/api/clients?${new URLSearchParams({ q: phone, limit: '5', role: 'sender' })}`)
          .then((r) => (r.ok ? r.json() : null)).catch(() => null);
        const digits = phone.replace(/\D/g, '');
        existing = (found?.clients as SelectedClient[] | undefined)?.find((c) => c.phone.replace(/\D/g, '') === digits) ?? null;
      }
      // ПІБ: з НП (точні) → з картки клієнта, знайденого за телефоном → з наклейки (OCR).
      const pick = (np: string | null | undefined, ocr: string | null | undefined, field: 'lastName' | 'firstName' | 'middleName') =>
        np || (existing ? existing[field] : null) || ocr || undefined;
      const lastName = pick(data.lastName, label?.lastName, 'lastName');
      setNpSenderPrefill({
        key: Date.now(),
        phone,
        lastName,
        firstName: pick(data.firstName, label?.firstName, 'firstName'),
        middleName: pick(data.middleName, label?.middleName, 'middleName'),
        city: data.city || label?.city || undefined,
        npWarehouseNum: data.warehouseNumber || label?.warehouseNumber || undefined,
        existing,
        fromLabel: !data.phone && !!label?.phone,
        missing: !phone,
      });
      return !!phone && !!lastName;
    } finally {
      setNpLookupBusy(false);
    }
  }

  /**
   * ТЗ docx 05.12.26: другий крок сканера — блок «ВІДПРАВНИК», прочитаний з наклейки камерою
   * наживо. Доповнює дані з Нової пошти (місто, відділення, оголошена цінність лишаються з НП);
   * якщо за телефоном з наклейки клієнт уже є в базі — оновлюємо його картку, а не дублюємо.
   */
  async function applyLabelSender(label: NpSenderFromLabel) {
    let existing: SelectedClient | null = null;
    if (label.phone) {
      const found = await fetch(`/api/clients?${new URLSearchParams({ q: label.phone, limit: '5', role: 'sender' })}`)
        .then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const digits = label.phone.replace(/\D/g, '');
      existing = (found?.clients as SelectedClient[] | undefined)?.find((c) => c.phone.replace(/\D/g, '') === digits) ?? null;
    }
    setNpSenderPrefill((prev) => {
      const phone = prev?.phone || label.phone || '';
      return {
        key: Date.now(),
        phone,
        lastName: prev?.lastName || existing?.lastName || label.lastName || undefined,
        firstName: prev?.firstName || existing?.firstName || label.firstName || undefined,
        middleName: prev?.middleName || existing?.middleName || label.middleName || undefined,
        city: prev?.city || label.city || undefined,
        npWarehouseNum: prev?.npWarehouseNum || label.warehouseNumber || undefined,
        existing: prev?.existing || existing,
        fromLabel: true,
        missing: !phone,
      };
    });
  }

  /**
   * ТЗ docx 27.11.26 (Україна → Європа): «Алгоритм наступний — скануємо номер ТТН:
   *  - посилка з таким номером вже створена — відкриваємо її для підтвердження даних
   *    (повідомлення “Посилка з таким номером ТТН створена”);
   *  - якщо посилки з таким номером не виявлено, то відкривається форма створення посилки —
   *    курсор у вікні пошуку Отримувача, і паралельно витягуються всі дані, прив'язані до
   *    даного номера ТТН (оціночна вартість і дані Відправника) і відбувається автозаповнення».
   * Форма Відправника з даними ТТН відкривається, щойно обрано Отримувача (щоб не забирати
   * курсор з пошуку Отримувача).
   */
  const [ttnChecking, setTtnChecking] = useState(false);
  const lastTtnRef = useRef('');
  // Вікно сканера ще відкрите (читає блок «ВІДПРАВНИК») — форму Відправника не відкриваємо
  // поверх камери: вона відкриється, щойно сканер закриється, вже з даними з наклейки.
  const [labelScanActive, setLabelScanActive] = useState(false);
  async function handleTtn(
    rawTtn: string,
    frame?: Blob | null,
    opts: { fromScanner?: boolean } = {},
  ): Promise<'invalid' | 'existing' | 'need-sender' | 'done'> {
    const ttn = rawTtn.replace(/\D/g, '');
    setNpLookupError('');
    if (ttn.length !== 14) { setNpLookupError('Номер ТТН — 14 цифр'); return 'invalid'; }
    setNpTtn(ttn);
    // Той самий номер у ручному полі — вдруге не перевіряємо. Сканування — перевіряємо завжди:
    // його повторюють саме тоді, коли дані Відправника треба прочитати ще раз.
    if (lastTtnRef.current === ttn && !frame && !opts.fromScanner) return 'done';
    lastTtnRef.current = ttn;
    setTtnChecking(true);
    let existing: { id: string } | null = null;
    try {
      const res = await fetch(`/api/parcels/by-ttn?ttn=${ttn}`);
      const data = res.ok ? await res.json() : null;
      existing = data?.parcel ?? null;
    } catch { /* мережа — продовжуємо як нову посилку */ }
    setTtnChecking(false);
    if (existing) {
      toast.info('Посилка з таким номером ТТН створена');
      router.push(`/parcels/${existing.id}?ttnFound=1`);
      return 'existing';
    }
    if (!receiver) focusFlowElement(document.querySelector<HTMLElement>('[data-flow-id="receiver-search"]'));
    if (sender) return 'done';
    // ТЗ docx 05.12.26: зі сканера — чекаємо відповідь НП, щоб знати, чи потрібен блок
    // «ВІДПРАВНИК» з наклейки (другий крок у тому ж вікні сканера).
    const known = await lookupNpSender(ttn, frame);
    return known ? 'done' : 'need-sender';
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    // ТЗ docx 04.11.26 (п.3): кожне нагадування — ще й курсор у незаповнене віконце з підсвіткою.
    if (!receiver) { failAt('Спочатку виберіть отримувача — введіть номер телефону', '[data-flow-id="receiver-search"]'); return; }
    if (!sender) { failAt('Виберіть відправника — введіть номер телефону', '[data-flow-id="sender-search"]'); return; }

    if (!declaredValue || Number(declaredValue) <= 0) {
      failAt('Вкажіть оголошену вартість відправлення', '[data-field="declared-value"]');
      return;
    }

    const placesError = placesDraft.validate();
    if (placesError) { failAt(placesError.message, placesError.field); return; }

    if (npSurchargeEnabled && !(Number(npSurchargeAmount) > 0)) {
      failAt('Вкажіть суму «Доплати за НП» (EUR) або зніміть позначку', '[data-field="np-surcharge"]');
      return;
    }

    // Per ТЗ §5: при «Виклик кур'єра» оператор має відповісти «Одна посилка»
    // / «Дві або більше посилок» — від цього залежить мінімальний тариф.
    // Не даємо мовчки сабмітити з невибраною відповіддю.
    if (
      direction === 'eu_to_ua' &&
      collection.method === 'courier_pickup' &&
      collection.isMultiParcelPickup === null
    ) {
      failAt('Оберіть «Одна посилка» або «Дві або більше посилок» у блоці «Спосіб відправки» (вкладка «Відправник»)', '[data-field="sender-card"] button');
      return;
    }

    setSaving(true);

    const res = await fetch('/api/parcels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        receiverId: receiver.id,
        receiverPhoneOverride: recvPhoneOverride || undefined,
        senderPhoneOverride: senderPhoneOverride || undefined,
        receiverAddressId: receiverAddressId || undefined,
        // Inline-edited fields — backend updates the linked address (or creates
        // a new one if no addressId yet). Per ТЗ: «завжди зберігаємо і
        // оновлюємо останній адрес».
        receiverAddress: {
          // ТЗ docx 09.10.26: країна — з ОБРАНОЇ адреси (не з першої в списку клієнта).
          country: selectedRecvAddr?.country || (direction === 'eu_to_ua' ? 'UA' : null),
          deliveryMethod: recvDeliveryMethod,
          postalCode: recvPostalCode || undefined,
          city: recvCity || undefined,
          street: recvStreet || undefined,
          building: recvBuilding || undefined,
          landmark: recvLandmark || undefined,
          npWarehouseNum: recvDeliveryMethod === 'np_warehouse' ? (recvNpWarehouse || undefined) : undefined,
          pickupPointText: recvDeliveryMethod === 'pickup_point' ? (recvPickupPointText || undefined) : undefined,
        },
        senderId: sender.id,
        senderAddressId: senderAddressId || undefined,
        senderAddress: {
          country: selectedSenderAddr?.country || (direction === 'ua_to_eu' ? 'UA' : null),
          deliveryMethod: senderDeliveryMethod,
          postalCode: senderPostalCode || undefined,
          city: senderCity || undefined,
          street: senderStreet || undefined,
          building: senderBuilding || undefined,
          landmark: senderLandmark || undefined,
          npWarehouseNum: senderDeliveryMethod === 'np_warehouse' ? (senderNpWarehouse || undefined) : undefined,
          pickupPointText: senderDeliveryMethod === 'pickup_point' ? (senderPickupPointText || undefined) : undefined,
        },
        direction,
        shipmentType,
        description: description || undefined,
        declaredValue: declaredValue ? Number(declaredValue) : undefined,
        declaredValueCurrency: declaredCurrency,
        insurance: insurance || insuranceAuto,
        parcelMoneyAmount:
          parcelMoneyEnabled && Number(parcelMoneyAmount) > 0
            ? Number(parcelMoneyAmount)
            : undefined,
        // ТЗ docx 04.11.26 (п.5): «Доплата за НП» (EUR).
        npSurcharge: npSurcharge > 0 ? npSurcharge : undefined,
        payer,
        paymentMethod,
        paymentInUkraine,
        needsPackaging,
        // ТЗ docx 02.07.26 (D4): не застосовуємо doorstep, якщо опція недоступна.
        doorstepDelivery: canDoorstep && doorstepDelivery,
        // ТЗ docx 19.11.26: «Відправити рахунок» — після створення відкривається вікно
        // WhatsApp / Viber / SMS (раніше сервер «надсилав» SMS-заглушкою без провайдера).
        // ТЗ docx 19.11.26: «Примітка» — нотаткою посилки.
        note: extras.newNote.trim() || undefined,
        // ТЗ docx 27.11.26: рейс — лише той, з якого створюють посилку; інакше сервер сам
        // прив'язує до найближчого актуального рейсу напрямку.
        tripId: lockedTripId || undefined,
        npTtn: direction === 'ua_to_eu' && npTtn.trim() ? npTtn.replace(/\s/g, '') : undefined,
        // Collection (EU→UA only — server ignores otherwise)
        collectionMethod: direction === 'eu_to_ua' && collection.method ? collection.method : undefined,
        collectionPointId: collection.method === 'pickup_point' ? collection.pointId || undefined : undefined,
        collectionDate: collection.date || undefined,
        collectionAddress: collection.method === 'courier_pickup' ? collection.address || undefined : undefined,
        // Per ТЗ: при courier_pickup оператор обирає чи це 2+ посилок з
        // цієї локації. Впливає на мінімальний тариф.
        isMultiParcelPickup:
          collection.method === 'courier_pickup'
            ? !!collection.isMultiParcelPickup
            : undefined,
        places: placesDraft.payload(),
      }),
    });

    if (res.ok) {
      const parcel = await res.json();
      // ТЗ docx 11.09.26 (п.1): якщо посилку створено з ручної адреси Маршрутного
      // листа (?fromTaskId=…), привʼязуємо її до тієї адреси — у списку адрес замість
      // «Створити посилку» зʼявиться номер уже створеної посилки.
      const fromTaskId = typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('fromTaskId')
        : null;
      if (fromTaskId) {
        await fetch(`/api/route-tasks/${fromTaskId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ createdParcelId: parcel.id }),
        }).catch(() => {});
      }
      // ТЗ docx 19.11.26: фото — одразу після створення посилки.
      const extraErrors = await extras.commit(parcel.id, { includeNewNote: false });
      if (extraErrors.length) toast.error(extraErrors.join('; '));
      toast.success('Посилку створено');
      if (sendInvoice) {
        try { window.sessionStorage.setItem(`invoicePhone:${parcel.id}`, invoicePhone); } catch { /* приватний режим */ }
        router.push(`/parcels/${parcel.id}?invoice=1`);
      } else {
        router.push(`/parcels/${parcel.id}`);
      }
    } else {
      const data = await res.json();
      const msg = data.error || 'Помилка створення';
      setError(msg);
      toast.error(msg);
    }
    setSaving(false);
  }

  const DIRECTION_LABELS: Record<string, string> = { eu_to_ua: 'Європа → Україна', ua_to_eu: 'Україна → Європа' };
  const SHIPMENT_LABELS: Record<string, string> = { parcels_cargo: 'Посилки та вантажі', documents: 'Документи', tires_wheels: 'Шини та диски' };
  const PAYER_LABELS: Record<string, string> = { sender: 'Відправник', receiver: 'Отримувач' };
  const PAYMENT_LABELS: Record<string, string> = { cash: 'Готівка', cashless: 'Безготівка' };

  return (
    <div className="max-w-2xl">
      <Breadcrumbs items={[{label: 'Посилки', href: '/parcels'}, {label: 'Нова посилка'}]} />
      <h1 className="text-2xl font-bold mb-4">Нова посилка</h1>

      {/* ТЗ docx 04.11.26 (п.1): Enter / «Далі» переводить курсор за алгоритмом (data-flow). */}
      <form onSubmit={handleSubmit} onKeyDown={handleFlowEnter} className="space-y-4">
        {/* Direction */}
        <Card>
          <CardHeader className="py-3 px-4">
            <CardTitle className="text-base">Напрямок</CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="min-w-[12rem]">
                <Select value={direction} onValueChange={(v) => setDirection(v ?? '')} disabled={!!lockedTripId}>
                  <SelectTrigger><SelectValue>{DIRECTION_LABELS[direction]}</SelectValue></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="eu_to_ua">Європа → Україна</SelectItem>
                    <SelectItem value="ua_to_eu">Україна → Європа</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {/* ТЗ docx 27.11.26: «При створенні посилки напрямку Україна - Європа кнопку
                  “Сканувати” вивести справа від напрямку». Скануємо ТТН Нової пошти: посилка з
                  таким номером уже є → відкриваємо її; немає → форма, курсор у пошуку Отримувача,
                  а дані з ТТН (оціночна вартість і Відправник) підтягуються паралельно. */}
              {direction === 'ua_to_eu' && (
                <BarcodeScanButton
                  onResult={(ttn, frame) => { void handleTtn(ttn, frame); }}
                  // ТЗ docx 05.12.26: номер ТТН → дані НП → (якщо НП не віддала ПІБ/телефон) блок
                  // «ВІДПРАВНИК» з наклейки — усе в одному вікні сканера.
                  senderStep={{
                    needSender: async (ttn) => {
                      setLabelScanActive(true);
                      return (await handleTtn(ttn, null, { fromScanner: true })) === 'need-sender';
                    },
                    onSender: (d) => { void applyLabelSender(d); },
                    onFinish: () => setLabelScanActive(false),
                  }}
                  label="Сканувати"
                />
              )}
            </div>
            {direction === 'ua_to_eu' && (
              <div className="space-y-1">
                {/* Ручне введення — якщо камера недоступна або номер не розпізнався. */}
                <Input
                  value={npTtn}
                  onChange={(e) => {
                    setNpTtn(e.target.value);
                    setNpLookupError('');
                    // Введено 14 цифр — та сама перевірка, що й після сканування.
                    if (e.target.value.replace(/\D/g, '').length === 14) handleTtn(e.target.value);
                  }}
                  placeholder="або введіть номер ТТН (14 цифр)"
                  inputMode="numeric"
                  className="font-mono text-sm h-8 max-w-[18rem]"
                  data-field="np-ttn"
                  aria-label="Номер ТТН Нової пошти"
                />
                {ttnChecking && <div className="text-xs text-blue-700">Перевіряю, чи є посилка з таким номером ТТН…</div>}
                {npLookupBusy && (
                  <div className="text-xs text-blue-700">
                    {npLookupStage === 'label' ? 'Читаю дані Відправника з накладної… (уперше — до півхвилини)' : 'Отримую дані з Нової пошти…'}
                  </div>
                )}
                {npSenderPrefill && !receiver && (
                  <div className="text-xs text-green-700">Дані Відправника з ТТН отримано — форма Відправника відкриється після Отримувача.</div>
                )}
                {npLookupError && <div className="text-xs text-red-600">{npLookupError}</div>}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Receiver (first per TZ!) */}
        <Card className="overflow-visible">
          <CardHeader className="py-3 px-4">
            <CardTitle className="text-base">
              <span className="text-blue-600 font-bold">Отримувач</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-2 overflow-visible">
            <ClientSearch
              label="Пошук отримувача (телефон)"
              // ТЗ docx 09.10.26 (п.6): у полі пошуку Отримувача — цифрова клавіатура.
              inputMode="tel"
              // ТЗ docx 04.11.26 (п.1): курсор одразу тут; після підтвердження — до Відправника.
              flowId="receiver-search"
              autoFocus
              nextFocus={afterReceiver}
              // ТЗ docx 21.08.26: дані ручної адреси з МЛ (якщо прийшли звідти).
              prefill={routePrefill?.role === 'receiver' ? routePrefill : null}
              onSelect={handleReceiverSelect}
              onClear={() => { setReceiver(null); setReceiverAddressId(''); setRecvPostalCode(''); setRecvCity(''); setRecvStreet(''); setRecvBuilding(''); setRecvNpWarehouse(''); setRecvLandmark(''); setRecvPickupPointText(''); setRecvDeliveryMethod('address'); }}
              selected={receiver}
              direction={direction as 'eu_to_ua' | 'ua_to_eu'}
              role="receiver"
              onPhoneEdit={(p) => {
                setRecvPhoneOverride(p);
                if (receiver) setReceiver({ ...receiver, phone: p });
              }}
            />
            {/* ТЗ §E7: «все решта — поле "Адреса" зі всіма даними — забрати.
                В залишку лише назва вкладки та голубе поле». Інлайн-форму
                адреси прибрано — адреса заповнюється/редагується через
                діалог («Редагувати» на голубому полі). Стан адреси
                (recvCity/recvStreet/…) наповнює handleReceiverSelect. */}
          </CardContent>
        </Card>

        {/* Sender */}
        <Card className="overflow-visible">
          <CardHeader className="py-3 px-4">
            <CardTitle className="text-base">
              <span className="text-green-600 font-bold">Відправник</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-2 overflow-visible" data-field="sender-card">
            {/* ТЗ docx 27.11.26: «З форми створення Відправника забрати поле сканування» — ТТН
                сканується кнопкою «Сканувати» поруч із напрямком (див. вище). */}
            <ClientSearch
              label="Пошук відправника (телефон)"
              // ТЗ docx 21.08.26: дані ручної адреси з МЛ (якщо прийшли звідти).
              prefill={routePrefill?.role === 'sender' ? routePrefill : null}
              // ТЗ docx 04.11.26 (п.1): після підтвердження Відправника — «Оголошена вартість».
              flowId="sender-search"
              nextFocus={afterSender}
              onSelect={handleSenderSelect}
              onClear={() => { setSender(null); setSenderAddressId(''); setSenderPostalCode(''); setSenderCity(''); setSenderStreet(''); setSenderBuilding(''); setSenderNpWarehouse(''); setSenderLandmark(''); setSenderPickupPointText(''); setSenderDeliveryMethod('address'); }}
              selected={sender}
              direction={direction as 'eu_to_ua' | 'ua_to_eu'}
              role="sender"
              onPhoneEdit={(p) => {
                setSenderPhoneOverride(p);
                if (sender) setSender({ ...sender, phone: p });
              }}
              summaryFooter={
                direction === 'eu_to_ua' && collection.method ? (
                  <>
                    <span className="font-medium">Спосіб забору:</span>{' '}
                    {collection.method === 'courier_pickup' ? 'Виклик кур\'єра'
                      : collection.method === 'external_shipping' ? 'Пошта'
                      // ТЗ docx 29.06.26 §1: для «Пункт збору» показуємо КОНКРЕТНУ
                      // адресу обраного пункту (а не лише фразу «Пункт збору»).
                      : senderPickupPoint
                        ? `Пункт збору — ${senderPickupPoint.name ? `${senderPickupPoint.name} (${senderPickupPoint.city}, ${senderPickupPoint.address})` : `${senderPickupPoint.city}, ${senderPickupPoint.address}`}`
                        : senderPickupPointText
                          ? `Пункт збору — ${senderPickupPointText}`
                          : 'Пункт збору'}
                    {/* ТЗ §a: відповідь «Одна/Дві посилки» дається у формі
                        Відправника; тут показуємо обраний варіант для контролю. */}
                    {collection.method === 'courier_pickup' && collection.isMultiParcelPickup !== null && collection.isMultiParcelPickup !== undefined && (
                      <> · {collection.isMultiParcelPickup ? 'Дві або більше посилок' : 'Одна посилка'}</>
                    )}
                  </>
                ) : undefined
              }
            />
            {/* ТЗ §E9: «все решта — поле "Адреса" — забрати. В залишку
                лише назва вкладки "Відправник" та голубе поле». Інлайн-форму
                адреси прибрано — заповнюється/редагується через діалог
                («Редагувати» на голубому полі). Стан адреси наповнює
                handleSenderSelect.

                ТЗ (docx 14.05.26 §a): питання «Це буде єдина посилка?» тепер
                ЖИВЕ У ФОРМІ Відправника (ClientCreateForm), а відповідь
                приходить сюди через meta → collection.isMultiParcelPickup.
                Тому окремий інлайн-блок із цим питанням тут прибрано. */}
          </CardContent>
        </Card>

        {/* ТЗ docx 04.11.26 (п.6): форма Відправника, заповнена даними з Нової пошти. */}
        {/* ТЗ docx 27.11.26: відкривається, коли вже обрано Отримувача (курсор спершу — у його пошуку). */}
        <Dialog open={!!npSenderPrefill && !!receiver && !sender && !labelScanActive} onOpenChange={(o) => { if (!o) setNpSenderPrefill(null); }}>
          <DialogContent
            className="max-h-[90vh] overflow-y-auto"
            // ТЗ docx 18.11.26: телефону немає — курсор у «Телефон», інакше — на «Зберегти».
            initialFocus={() => document.querySelector<HTMLElement>(
              npSenderPrefill?.missing ? '[data-np-sender-form] input[inputmode="tel"]' : '[data-np-sender-form] [data-flow-start]',
            ) ?? true}
            finalFocus={false}
          >
            <DialogHeader>
              <DialogTitle>
                Відправник
                <span className="text-xs font-normal text-gray-500 ml-2">
                  {npSenderPrefill?.fromLabel ? '— дані з накладної, перевірте і збережіть' : '— дані з Нової пошти, перевірте і збережіть'}
                </span>
              </DialogTitle>
            </DialogHeader>
            {npSenderPrefill?.missing && (
              <div className="text-xs rounded border border-amber-200 bg-amber-50 text-amber-800 px-2 py-1.5">
                {/* ТЗ docx 05.12.26: ПІБ з наклейки прочитано, а телефону немає — кажемо саме це. */}
                {npSenderPrefill.lastName
                  ? 'Телефону Відправника немає ні в даних Нової пошти, ні на прочитаній наклейці — впишіть його з накладної і перевірте ПІБ.'
                  : 'Нова пошта не віддає ПІБ і телефон Відправника для цієї накладної (її оформлено з кабінету ФОП), а блок «ВІДПРАВНИК» з наклейки прочитати не вдалось. Місто й відділення заповнено — впишіть телефон і ПІБ з накладної.'}
              </div>
            )}
            {npSenderPrefill && (
              <div data-np-sender-form="">
                <ClientCreateForm
                  key={npSenderPrefill.key}
                  direction="ua_to_eu"
                  role="sender"
                  startAtSave={!npSenderPrefill.missing}
                  initialPhone={npSenderPrefill.phone}
                  initialData={npSenderPrefill.existing ? {
                    ...npSenderPrefill.existing,
                    lastName: npSenderPrefill.lastName || npSenderPrefill.existing.lastName,
                    firstName: npSenderPrefill.firstName || npSenderPrefill.existing.firstName,
                    middleName: npSenderPrefill.middleName || npSenderPrefill.existing.middleName,
                    // Адреса з НП — новим записом (стару адресу клієнта не переписуємо).
                    addresses: [{
                      id: '', country: 'UA', city: npSenderPrefill.city || '', street: null, building: null,
                      apartment: null, postalCode: null, landmark: null,
                      npWarehouseNum: npSenderPrefill.npWarehouseNum || null, npPoshtamatNum: null,
                      deliveryMethod: 'np_warehouse', usageCount: 0,
                    }],
                  } : undefined}
                  prefillAddress={{
                    lastName: npSenderPrefill.lastName, firstName: npSenderPrefill.firstName,
                    middleName: npSenderPrefill.middleName, country: 'UA', city: npSenderPrefill.city,
                    deliveryMethod: 'np_warehouse', npWarehouseNum: npSenderPrefill.npWarehouseNum,
                  }}
                  onCancel={() => setNpSenderPrefill(null)}
                  onSuccess={(client, meta) => {
                    setNpSenderPrefill(null);
                    handleSenderSelect(client, meta);
                    setTimeout(() => focusFlowElement(afterSender()), 150);
                  }}
                />
              </div>
            )}
          </DialogContent>
        </Dialog>

        {/* Shipment details */}
        <Card>
          <CardHeader className="py-3 px-4">
            <CardTitle className="text-base">Відправлення</CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-3">
            <div>
              <Label>Вид відправлення <FieldHint text="Виберіть тип: Посилки та вантажі, Документи або Шини та диски." /></Label>
              <Select value={shipmentType} onValueChange={(v) => handleShipmentTypeChange(v ?? 'parcels_cargo')}>
                <SelectTrigger><SelectValue>{SHIPMENT_LABELS[shipmentType]}</SelectValue></SelectTrigger>
                <SelectContent>
                  <SelectItem value="parcels_cargo">Посилки та вантажі</SelectItem>
                  <SelectItem value="documents">Документи</SelectItem>
                  <SelectItem value="tires_wheels">Шини та диски</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {shipmentType === 'parcels_cargo' && (
              <div>
                <Label>Опис відправлення <FieldHint text="Опишіть що саме відправляється: побутові речі, продукти харчування, будівельні матеріали тощо." /></Label>
                <DescriptionAutocomplete
                  value={description}
                  onChange={setDescription}
                  placeholder="Побутові речі, продукти..."
                />
              </div>
            )}
            <div>
              <Label>
                Оголошена вартість ({declaredCurrencyLabel}){' '}
                <FieldHint text="Загальна вартість відправлення, оголошена Відправником." />
              </Label>
              {/* ТЗ docx 04.11.26 (п.1–2): цифрова клавіатура; далі курсор — «Вага» першого місця. */}
              <Input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                value={declaredValue}
                onChange={(e) => setDeclaredValue(e.target.value)}
                placeholder="0.00"
                data-field="declared-value"
                data-flow=""
                enterKeyHint="next"
              />
            </div>

          </CardContent>
        </Card>

        {/* Places */}
        <Card>
          <CardHeader className="py-3 px-4">
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">
                Параметри відправлення <FieldHint text="Введіть загальні параметри (вага+об'єм+кількість місць) або детально по кожному місцю." />
              </CardTitle>
              {/* ТЗ docx 23.08.26: кнопку «+ Додати місце» перенесено ПІД останнє місце
                  (див. нижче) — вона завжди йде відразу за місцем, яке заповнюють. */}
            </div>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-3">
            {/* ТЗ docx 04.11.26 (п.8): спільний блок для створення і редагування. */}
            <PlacesEditor
              draft={placesDraft}
              // Розрахункова вага — за правилом тарифу (Bug 5 docx).
              weightRule={pricingConfigs.find(c => c.country === pricingEuCountry && c.direction === direction) ?? null}
            />
          </CardContent>
        </Card>

        {/* ТЗ docx 19.11.26: примітка і фото — у створенні і в «Редагувати» однаково. */}
        <Card>
          <CardHeader className="py-3 px-4">
            <CardTitle className="text-base">Примітка і фото</CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0">
            <ParcelExtrasEditor draft={extras} />
          </CardContent>
        </Card>

        {/* Payment */}
        <Card>
          <CardHeader className="py-3 px-4">
            <CardTitle className="text-base">Оплата</CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-3">
            <div>
              <Label>Платник за доставку <FieldHint text="Хто оплачує доставку — Відправник чи Отримувач." /></Label>
              <Select value={payer} onValueChange={(v) => setPayerChoice(v ?? null)}>
                <SelectTrigger><SelectValue>{PAYER_LABELS[payer]}</SelectValue></SelectTrigger>
                <SelectContent>
                  <SelectItem value="sender">Відправник</SelectItem>
                  <SelectItem value="receiver">Отримувач</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Форма оплати</Label>
              <Select value={paymentMethod} onValueChange={(v) => handlePaymentMethodChange(v ?? '')}>
                <SelectTrigger><SelectValue>{PAYMENT_LABELS[paymentMethod]}</SelectValue></SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">Готівка</SelectItem>
                  <SelectItem value="cashless">Безготівка</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                checked={paymentInUkraine}
                onCheckedChange={(c) => handlePaymentInUkraineChange(c === true)}
              />
              <Label className="text-sm">
                Оплата в Україні{' '}
                <FieldHint text="Якщо оплата в Україні — примусово встановлюється Безготівка (готівка в Україні неможлива). Безготівка ж доступна як в Україні, так і в Європі — в обох випадках у гривнях." />
              </Label>
            </div>
            {/* Per ТЗ: «Поле "Потребує пакування" забрати. Воно присутнє у
                вкладці "Параметри відправлення".» */}

            {/* Send invoice (per ТЗ) */}
            <div className="rounded-lg border p-3 bg-gray-50 space-y-2">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="send-invoice-cb"
                  checked={sendInvoice}
                  onCheckedChange={(c) => setSendInvoice(c === true)}
                />
                <Label htmlFor="send-invoice-cb" className="text-sm font-medium cursor-pointer">
                  Відправити рахунок{' '}
                  <FieldHint text="Після створення відкриється вікно рахунку для Платника (реквізити і сума) — надіслати через WhatsApp, Viber або SMS." />
                </Label>
              </div>
              {sendInvoice && (
                <div>
                  <Label className="text-xs">Телефон Платника (за замовч. — телефон вибраного платника)</Label>
                  <PhoneInput
                    value={invoicePhone}
                    onChange={setInvoicePhone}
                    defaultCountry="UA"
                  />
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* ТЗ §E13 п.1: «Для Працівника — ця вкладка не відображається».
            Окремий блок «Спосіб прийому/видачі посилки» прибрано — вибір
            способу перенесено у вкладку «Відправник» («Спосіб відправки»). */}

        {/* ТЗ docx 08.10.26: ТТН паперової декларації НП (Україна → Європа) — з 04.11.26 вводиться
            /сканується в блоці «Відправник» (з нього ж підтягуються дані Відправника з НП). */}

        {/* ТЗ docx 09.10.26 (п.1): створення з рейсу — рейс зафіксовано, вибору немає. */}
        {lockedTripId ? (
          <Card>
            <CardHeader className="py-3 px-4">
              <CardTitle className="text-base">Рейс</CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-4 pt-0">
              <div className="text-sm bg-blue-50 border border-blue-200 rounded p-2">
                {lockedTrip
                  ? <>Посилку буде прив&apos;язано до рейсу <b>{tripRouteLabel(lockedTrip.country, lockedTrip.direction)} · {formatDate(lockedTrip.departureDate)}</b></>
                  : 'Завантаження рейсу…'}
              </div>
            </CardContent>
          </Card>
        ) : (
          // ТЗ docx 27.11.26: «Все перекреслене забрати. Залишити лише повідомлення в рамці».
          <div className="text-xs text-blue-700 bg-blue-50 rounded p-2 border border-blue-200">
            Посилку буде автоматично прив&apos;язано до найближчого рейсу в цьому напрямку.
          </div>
        )}

        {/* Cost calculation */}
        <CostCalculator
          direction={direction}
          senderCountry={calcSenderCountry}
          // ТЗ docx 09.10.26: країна/спосіб доставки — з ОБРАНОЇ адреси Отримувача; для
          // UA→EU країну тарифу визначає рейс (як і на сервері).
          receiverCountry={
            (direction === 'ua_to_eu' && tripEuCountry) || selectedRecvAddr?.country || null
          }
          actualWeight={totalWeight}
          volumetricWeight={totalVolWeight}
          declaredValue={Number(declaredValue) || 0}
          declaredValueCurrency={declaredCurrency}
          insurance={insurance}
          onInsuranceAutoApplied={setInsuranceAuto}
          onInsuranceThreshold={setInsuranceThresholdEur}
          needsPackaging={needsPackaging || places.some(p => p.needsPackaging)}
          isDoorstepDelivery={canDoorstep && doorstepDelivery}
          isAddressDelivery={isAddressDeliveryPricing({ direction, receiverDeliveryMethod: recvDeliveryMethod })}
          isPickupPoint={isPickupPointPricing({ direction, collectionMethod: collection.method, receiverDeliveryMethod: recvDeliveryMethod })}
          isCourierPickup={direction === 'eu_to_ua' && collection.method === 'courier_pickup'}
          isMultiParcelPickup={!!collection.isMultiParcelPickup}
          parcelMoneyAmount={parcelMoneyEnabled ? Number(parcelMoneyAmount) || 0 : 0}
          receiverCity={recvCity}
          npSurcharge={npSurcharge}
        />

        {/* ТЗ docx 11.10.26 (Створення посилки — загальна зміна): послуги об'єднано під
            назвою «Додаткові послуги» і перенесено вниз — безпосередньо перед кнопкою
            «Створити відправлення» (так само у Клієнта). */}
        <Card>
          <CardHeader className="py-3 px-4">
            <CardTitle className="text-base">Додаткові послуги</CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-3">
            {/* Insurance — opt-in per ТЗ. % береться з тарифу. */}
            <div className="rounded-lg border p-3 bg-gray-50">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="insurance-cb"
                  checked={insurance || insuranceAuto}
                  disabled={insuranceAuto}
                  onCheckedChange={(c) => setInsurance(c === true)}
                />
                <Label htmlFor="insurance-cb" className="text-sm font-medium cursor-pointer">
                  Страхування{' '}
                  <FieldHint text="При активації до вартості посилки додається % від Оголошеної вартості." />
                </Label>
              </div>
              {insuranceAuto && (
                <div className="mt-1 text-xs text-amber-700">
                  Обовʼязкове: оголошена вартість перевищує {insuranceThresholdEur} € (ТЗ 08.10.26).
                </div>
              )}
              <div className="mt-1 text-xs text-gray-500">
                {insurance || insuranceAuto
                  ? (Number(declaredValue) > 0
                      ? `Сума страхування рахується автоматично — див. блок «Розрахунок вартості» вище.`
                      : 'Вкажіть оголошену вартість, щоб розрахувати страхування.')
                  : 'Не застраховано.'}
              </div>
            </div>

            {/* Packaging — opt-in per ТЗ. €/10кг береться з тарифу. */}
            <div className="rounded-lg border p-3 bg-gray-50">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="packaging-cb"
                  checked={needsPackaging}
                  onCheckedChange={(c) => setNeedsPackaging(c === true)}
                />
                <Label htmlFor="packaging-cb" className="text-sm font-medium cursor-pointer">
                  Пакування{' '}
                  <FieldHint text="Відмітьте, якщо пакунок не є у коробці, не є паралелепіпедом." />
                </Label>
              </div>
            </div>

            {/* ТЗ docx 01.07.26: «Доставка до порога будинку» — під Пакуванням.
                При відмічанні до суми додається doorstepPrice з тарифу напрямку.
                ТЗ docx 02.07.26 (D4): лише Європа→Україна + Адресна доставка. */}
            {canDoorstep && (
            <div className="rounded-lg border p-3 bg-gray-50">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="doorstep-cb"
                  checked={doorstepDelivery}
                  onCheckedChange={(c) => setDoorstepDelivery(c === true)}
                />
                <Label htmlFor="doorstep-cb" className="text-sm font-medium cursor-pointer">
                  Доставка до порога будинку{' '}
                  <FieldHint text="До вартості додається фіксована сума, задана в Тарифах для цього напрямку." />
                </Label>
              </div>
            </div>
            )}

            {/* «Пакет» — sender transfers cash to receiver. */}
            <div className="rounded-lg border p-3 bg-gray-50 space-y-2">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="parcel-money-cb"
                  checked={parcelMoneyEnabled}
                  onCheckedChange={(c) => {
                    const enabled = c === true;
                    setParcelMoneyEnabled(enabled);
                    if (!enabled) setParcelMoneyAmount('');
                  }}
                />
                <Label htmlFor="parcel-money-cb" className="text-sm font-medium cursor-pointer">
                  Пакет
                </Label>
              </div>
              {parcelMoneyEnabled && (
                <div>
                  {/* ТЗ §E10: слова «Сума передачі (EUR)» прибрано. */}
                  <Input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    value={parcelMoneyAmount}
                    onChange={(e) => setParcelMoneyAmount(e.target.value)}
                    placeholder="Сума у віконці «Пакет»"
                  />
                </div>
              )}
            </div>

            {/* ТЗ docx 04.11.26 (п.5): «Доплата за НП» — введена сума (EUR) додається до
                загальної вартості до оплати (див. «Розрахунок вартості»). */}
            <div className="rounded-lg border p-3 bg-gray-50 space-y-2">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="np-surcharge-cb"
                  checked={npSurchargeEnabled}
                  onCheckedChange={(c) => {
                    const enabled = c === true;
                    setNpSurchargeEnabled(enabled);
                    if (!enabled) setNpSurchargeAmount('');
                    else setTimeout(() => focusFlowElement(document.querySelector<HTMLElement>('[data-field="np-surcharge"]')), 30);
                  }}
                />
                <Label htmlFor="np-surcharge-cb" className="text-sm font-medium cursor-pointer">
                  Доплата за НП{' '}
                  <FieldHint text="Сума в євро, на яку збільшується загальна вартість до оплати за посилку." />
                </Label>
              </div>
              {npSurchargeEnabled && (
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    value={npSurchargeAmount}
                    onChange={(e) => setNpSurchargeAmount(e.target.value)}
                    placeholder="0.00"
                    className="max-w-[10rem]"
                    data-field="np-surcharge"
                  />
                  <span className="text-sm text-gray-600">EUR</span>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {error && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700">
            {error}
          </div>
        )}

        <Button type="submit" className="w-full h-12 text-base" disabled={saving}>
          {saving ? 'Створення...' : 'Створити відправлення'}
        </Button>
      </form>
    </div>
  );
}
