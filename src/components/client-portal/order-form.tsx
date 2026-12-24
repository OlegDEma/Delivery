'use client';

import { useState, useEffect, useRef } from "react";
import { declaredCurrencyFor } from '@/lib/constants/declared-currency';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { NO_TRIP_MESSAGE, OPERATOR_PHONE } from '@/lib/parcels/no-trip';
import { clientTripLabel } from '@/lib/parcels/client-trip-label';
import { CollectionBlock } from '@/components/parcels/collection-block';
// ТЗ docx 21.09.26 (п.5): клієнт має бачити вартість ДО «Створити замовлення».
import { CostCalculator } from '@/components/parcels/cost-calculator';
import { AddressInput } from '@/components/parcels/address-input';
import { PhoneInput } from '@/components/shared/phone-input';
import { FieldHint } from '@/components/shared/field-hint';
import { CapitalizeInput } from '@/components/shared/capitalize-input';
import { getPricingBillableWeight } from '@/lib/utils/volumetric';
import { normalizeCityForMatch } from '@/lib/utils/transliterate';
import { isCourierAllowed, isPostalAllowed, isPickupPointAllowed, type ServiceRule } from '@/lib/utils/logistics-availability';
import { formatWorkingDays, type Weekday } from '@/lib/constants/collection';
import { isPickupPointPricing } from '@/lib/utils/pricing-flags';
import { INSURANCE_AUTO_THRESHOLD_EUR } from '@/lib/constants/insurance';
import { displayParcelNumber, PLACE_MARKING_TEXT } from '@/lib/parcels/display-number';
import { PlaceMarkingNotice } from '@/components/parcels/place-marking-notice';
import { formatPostalCodeInput, postalInputMode } from '@/lib/utils/postal-code';
import { BarcodeScanButton } from '@/components/shared/barcode-scan-button';
import { OrderExtras } from '@/components/client-portal/order-extras';
import { TTN_AFTER_SHIPPING_REMINDER, isValidNpTtn } from '@/lib/parcels/ttn-reminder';
import { PackingGuideLink } from '@/components/client-portal/packing-guide-link';
import { ukrainianNamesError } from '@/lib/utils/ukrainian-name';
import { formatWeight } from '@/lib/utils/format';

/**
 * ТЗ docx 27.11.26: напис для Клієнта на початку блоку «Отримувач» (дослівно з ТЗ).
 * Вгорі, а не в кінці форми Отримувача: його читають ДО того, як вводити дані, і він не
 * губиться серед полів (відповідь на питання клієнта в ТЗ).
 */
// ТЗ docx 05.12.26: закреслену частину («…або вкладіть його у файл і приклейте на коробку — так
// Ваша посилка точно не загубиться») прибрано.
const RECEIVER_SHEET_NOTICE =
  'Продублюйте дану інформацію про Отримувача на окремому листку (ОБОВ’ЯЗКОВО ДРУКОВАНИМИ ЛІТЕРАМИ) і покладіть цей листок у Вашу посилку на самий верх.';

/**
 * ТЗ docx 27.11.26: стан форми, що зберігається в «Моїх чернетках» (api/client-portal/drafts).
 */
interface OrderDraftPayload {
  direction?: string;
  senderPhone?: string; senderFirstName?: string; senderLastName?: string; senderMiddleName?: string;
  senderCountry?: string; senderCity?: string; senderPostalCode?: string;
  receiverPhone?: string; receiverFirstName?: string; receiverLastName?: string; receiverMiddleName?: string;
  receiverCountry?: string; receiverCity?: string; receiverPostalCode?: string;
  receiverDeliveryMethod?: string; receiverMethodTouched?: boolean;
  receiverPickupPointText?: string; receiverPickupPointId?: string;
  receiverStreet?: string; receiverBuilding?: string; receiverLandmark?: string; receiverNpWarehouse?: string;
  shipmentType?: string; description?: string; clientNote?: string; declaredValue?: string;
  insurance?: boolean; insuranceDeclined?: boolean; needsPackaging?: boolean; doorstepDelivery?: boolean;
  places?: PlaceData[];
  payerChoice?: string | null; paymentMethod?: string; paymentInUkraine?: boolean;
  npTtn?: string;
}

interface PlaceData {
  weight: string;
  length: string;
  width: string;
  height: string;
}

// ТЗ docx 02.07.26 (D6): у Клієнта немає поля «об'єм» — лише Д/Ш/В.
const emptyPlace = (): PlaceData => ({ weight: '', length: '', width: '', height: '' });

function volWeight(p: PlaceData): number {
  const l = Number(p.length) || 0, w = Number(p.width) || 0, h = Number(p.height) || 0;
  if (l > 0 && w > 0 && h > 0) return Number(((l * w * h) / 4000).toFixed(2));
  return 0;
}

interface PricingConfig {
  id: string;
  country: string;
  direction: string;
  collectionDays: string[];
  // ТЗ docx 02.07.26 (D7): правило розрахункової ваги з Тарифів.
  weightType?: 'actual' | 'volumetric' | 'average' | 'custom';
  weightCustomFactualFraction?: number;
}

const DAY_MAP: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
};

const DAY_LABELS: Record<string, string> = {
  sunday: 'неділя', monday: 'понеділок', tuesday: 'вівторок', wednesday: 'середа',
  thursday: 'четвер', friday: "п'ятниця", saturday: 'субота',
};

// ТЗ docx 04.10.26 (п.3): максимальна довжина нотатки Клієнта.
const CLIENT_NOTE_MAX = 150;

/** Деталі замовлення з GET /api/client-portal/orders/[id] — лише поля, потрібні формі. */
interface EditableOrder {
  status: string;
  canClientEdit?: boolean;
  /** ТЗ docx 26.10.26: відповідь «Ви вже передали…?» з історії посилки (null — не відповідали). */
  handedOver?: boolean | null;
  direction: string;
  shipmentType: string;
  description: string | null;
  clientNote: string | null;
  declaredValue: string | number | null;
  insuranceApplied: boolean;
  needsPackaging: boolean;
  doorstepDelivery: boolean;
  payer: string;
  paymentMethod: string;
  paymentInUkraine: boolean;
  collectionMethod: string | null;
  collectionPointId: string | null;
  collectionDate: string | null;
  collectionAddress: string | null;
  npTtn: string | null;
  sender: { firstName: string; lastName: string; middleName: string | null; phone: string };
  receiver: { firstName: string; lastName: string; middleName: string | null; phone: string };
  senderAddress: {
    country: string | null; city: string; postalCode: string | null;
    street: string | null; building: string | null; landmark: string | null;
  } | null;
  receiverAddress: {
    country: string; city: string; postalCode: string | null; deliveryMethod: string;
    street: string | null; building: string | null; landmark: string | null;
    npWarehouseNum: string | null; pickupPointText: string | null;
  } | null;
  places: { weight: string | number | null; length: string | number | null; width: string | number | null; height: string | number | null }[];
}

const numStr = (v: string | number | null | undefined) => (v == null || v === '' ? '' : String(Number(v)));

/**
 * Форма замовлення Клієнта: створення (/new-order) і редагування (/my-orders/[id]/edit).
 *
 * ТЗ docx 20.10.26 (Створення посилки Клієнтом): «надати можливість Клієнту редагування
 * посилки після її створення… кнопка „Редагувати“, яка дає можливість змінювати будь-які
 * дані посилки (прізвища та імена, адреси, розміри, вагу, оголошену вартість)… лише до
 * зміни статусу на „Прийнята до перевезення“». Редагування — та сама форма з тими ж
 * перевірками, заповнена даними замовлення. Незмінні лише напрямок і країни сторін:
 * від них залежать рейс, номер у поїздці та ІТН (за ТЗ 12.10.26 ІТН не змінюється ніколи).
 */
export function OrderForm({ editId }: { editId?: string }) {
  const router = useRouter();
  const isEdit = !!editId;
  // ТЗ docx 20.10.26: стан завантаження замовлення для редагування.
  const [editState, setEditState] = useState<'loading' | 'ready' | 'locked' | 'error'>(isEdit ? 'loading' : 'ready');
  const [editWarnings, setEditWarnings] = useState<string[]>([]);
  const [editSaved, setEditSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ behavior: "auto", block: "center" });
  }, [error]);
  // ТЗ docx 26.10.26: після створення — номер, id (перехід у замовлення: фото, нотатка, ТТН)
  // і нагадування про ТТН, якщо посилка йде Новою поштою, а номера ще немає.
  // ТЗ docx 10.12.26: + рейс, до якого прив'язано посилку (у підсумковому повідомленні).
  const [created, setCreated] = useState<{ id: string; number: string; internalNumber: string; journeyNumber: number | null; ttnReminder: string | null; trip: { country: string; direction: string; departureDate: string } | null } | null>(null);
  const [successTtn, setSuccessTtn] = useState('');
  const [successTtnState, setSuccessTtnState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [successTtnError, setSuccessTtnError] = useState('');
  const [pricingConfigs, setPricingConfigs] = useState<PricingConfig[]>([]);
  // ТЗ docx 02.07.26 (D8): правила Логістики — щоб ховати заборонені для
  // Країни/НП способи доставки Отримувача (Адресна/Пошта).
  const [serviceCities, setServiceCities] = useState<ServiceRule[]>([]);
  const [collectionDayWarning, setCollectionDayWarning] = useState('');

  // ТЗ: клієнт має свідомо вибрати напрямок — без дефолту.
  const [direction, setDirection] = useState('');
  // ТЗ docx 27.11.26: «Мої чернетки» — id відкритої чернетки (?draft=…) і стан збереження.
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftSaving, setDraftSaving] = useState(false);
  const [draftSaved, setDraftSaved] = useState(false);

  // Sender (client fills about themselves)
  const [senderPhone, setSenderPhone] = useState('+');
  const [senderFirstName, setSenderFirstName] = useState('');
  const [senderLastName, setSenderLastName] = useState('');
  const [senderMiddleName, setSenderMiddleName] = useState('');
  const [senderCountry, setSenderCountry] = useState('NL');
  const [senderCity, setSenderCity] = useState('');
  const [senderPostalCode, setSenderPostalCode] = useState('');

  // Receiver
  const [receiverPhone, setReceiverPhone] = useState('+');
  const [receiverFirstName, setReceiverFirstName] = useState('');
  const [receiverLastName, setReceiverLastName] = useState('');
  const [receiverMiddleName, setReceiverMiddleName] = useState('');
  const [receiverCountry, setReceiverCountry] = useState('');
  const [receiverCity, setReceiverCity] = useState('');
  const [receiverPostalCode, setReceiverPostalCode] = useState('');
  // ТЗ §4: «Пункт видачі» — вибір зі списку реальних точок для отримувача.
  const [receiverPickupPointText, setReceiverPickupPointText] = useState('');
  // ТЗ docx 29.06.26 §2: id обраного пункту видачі — для коректної підсвітки
  // (пункти можуть мати однакову назву, тож матч по назві підсвічує всі).
  const [receiverPickupPointId, setReceiverPickupPointId] = useState('');
  const [receiverPoints, setReceiverPoints] = useState<{ id: string; name: string | null; country: string; city: string; address: string; postalCode: string | null; workingHours: string | null; workingDays: Weekday[] }[]>([]);
  const [receiverStreet, setReceiverStreet] = useState('');
  // ТЗ (docx 20.06.26 §19): «Адресна доставка» Отримувача = Вулиця + Будинок +
  // Орієнтир (ідентично формі Працівника).
  const [receiverBuilding, setReceiverBuilding] = useState('');
  const [receiverLandmark, setReceiverLandmark] = useState('');
  const [receiverDeliveryMethod, setReceiverDeliveryMethod] = useState('address');
  // ТЗ docx 27.11.26: «абсолютно всюди де є пункт збору — по замовчуванню пропонувати його»
  // (і Отримувачу). Поки Клієнт сам не обрав спосіб — у місті з пунктом видачі стоїть пункт.
  const [receiverMethodTouched, setReceiverMethodTouched] = useState(false);
  const [receiverNpWarehouse, setReceiverNpWarehouse] = useState('');

  // Parcel
  const [shipmentType, setShipmentType] = useState('parcels_cargo');
  // ТЗ docx 09.10.26 (п.4): опис за замовчуванням — «Побутові речі» (можна змінити).
  const [description, setDescription] = useState('Побутові речі');
  const [declaredValue, setDeclaredValue] = useState('');
  // Per ТЗ — opt-in services. Прихований 3% автоматичний бонус скасовано.
  const [insurance, setInsurance] = useState(false);
  // ТЗ docx 21.09.26 (п.4): понад поріг (для UA→EU — гривневий еквівалент) страхування
  // вмикається автоматично.
  const [insuranceAuto, setInsuranceAuto] = useState(false);
  // ТЗ docx 23.12.26 (п.3): «Необхідно мати можливість як відмітити чекбокс так і зняти його
  // відмічення» — понад поріг галочка ставиться сама, але Клієнт може її зняти.
  const [insuranceDeclined, setInsuranceDeclined] = useState(false);
  const insuranceOn = insurance || (insuranceAuto && !insuranceDeclined);
  function handleInsuranceToggle(on: boolean) {
    setInsurance(on);
    // Відмова діє лише проти автоматичного ввімкнення: зняли галочку при малій вартості, а
    // потім вписали більшу — правило порогу (ТЗ 08.10.26) спрацює як завжди.
    setInsuranceDeclined(!on && insuranceAuto);
  }
  // Редагування замовлення, оформленого без страхування: перший розрахунок за збереженою
  // вартістю показує «понад поріг» — отже, галочку знімали, лишаємо знятою.
  const loadedWithoutInsurance = useRef(false);
  function handleInsuranceAuto(above: boolean) {
    setInsuranceAuto(above);
    if (above && loadedWithoutInsurance.current) setInsuranceDeclined(true);
    loadedWithoutInsurance.current = false;
  }
  // ТЗ docx 08.10.26: поріг автострахування — з тарифу напрямку (через калькулятор);
  // константа — лише значення, поки тариф ще не завантажено.
  const [insuranceThresholdEur, setInsuranceThresholdEur] = useState(INSURANCE_AUTO_THRESHOLD_EUR);
  const [needsPackaging, setNeedsPackaging] = useState(false);
  // ТЗ docx 01.07.26: opt-in чекбокс «Доставка до порога будинку» (клієнт теж бачить).
  const [doorstepDelivery, setDoorstepDelivery] = useState(false);
  // ТЗ docx 02.07.26 (D4): доступна лише Європа→Україна + Адресна доставка Отримувача.
  // (canDoorstep — нижче, від способу доставки з урахуванням пункту за замовчуванням.)
  // ТЗ docx 11.10.26 (п.2): послуга «Пакування» видима Клієнту лише для «Європа→Україна».
  const canPackaging = direction === 'eu_to_ua';
  // ТЗ docx 21.09.26 (п.4): для напрямку Україна→Європа оголошена вартість —
  // у гривнях (як у формі Працівника), для Європа→Україна — в EUR. Раніше
  // клієнту завжди писало «(EUR)», і гривнева сума йшла на сервер як EUR.
  // ТЗ docx 19.11.26: «оголошена вартість завжди виражається у валюті країни, звідки йде
  // посилка» — лише за напрямком (не за країною Відправника), як у формі Працівника.
  const declaredCurrency: 'EUR' | 'UAH' = declaredCurrencyFor(direction);
  const declaredCurrencyLabel = declaredCurrency === 'UAH' ? 'грн' : 'EUR';
  // ТЗ §E10: «Поле "Пакет" при заповненні Клієнтом відсутнє» — опція
  // з'являється лише коли оформлює Працівник. У клієнтському порталі не
  // показуємо і не відправляємо.
  const [places, setPlaces] = useState<PlaceData[]>([emptyPlace()]);
  // ТЗ docx 09.10.26 (п.5): платник за замовчуванням — «Україна→Європа» Отримувач,
  // «Європа→Україна» Відправник; поки Клієнт не обрав сам — слідуємо за напрямком.
  const [payerChoice, setPayerChoice] = useState<string | null>(null);
  const payer = payerChoice ?? (direction === 'ua_to_eu' ? 'receiver' : 'sender');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [paymentInUkraine, setPaymentInUkraine] = useState(false);

  // Collection (pickup_point | courier_pickup | external_shipping | direct_to_driver)
  // ТЗ docx 10.12.26: без вибору за замовчуванням — «Пункт збору» обирає блок «Як Ви передасте»,
  // лише коли пункт є в місті Відправника (autoPickupDefault).
  const [collectionMethod, setCollectionMethod] = useState<string>('');
  const [collectionPointId, setCollectionPointId] = useState('');
  const [collectionDate, setCollectionDate] = useState('');
  const [collectionAddress, setCollectionAddress] = useState('');
  // ТЗ (docx 14.05.26 §b): умовні поля «Як ви передасте». Кур'єр →
  // Вулиця/Будинок/Орієнтир; Пошта → Номер складу. На submit складаємо їх в
  // єдиний рядок collectionAddress (бекенд приймає один рядок).
  const [collectionStreet, setCollectionStreet] = useState('');
  const [collectionBuilding, setCollectionBuilding] = useState('');
  const [collectionLandmark, setCollectionLandmark] = useState('');
  const [collectionWarehouse, setCollectionWarehouse] = useState('');
  // ТЗ docx 03.10.26 (п.2): номер ТТН Нової пошти, який Клієнт вводить при
  // способі передачі «Пошта». Зберігається в посилці (parcels.np_ttn).
  const [npTtn, setNpTtn] = useState('');
  // ТЗ docx 04.10.26 (п.3): нотатка — вільний текст до 150 знаків.
  const [clientNote, setClientNote] = useState('');
  // ТЗ docx 27.11.26: питання «Ви вже передали своє відправлення «Посилочці»?» (з «Як ви
  // передали нам посилку? Кур'єром / Поштою») з форми прибрано. Україна → Європа — посилка
  // передається Новою поштою, а відправлення створюється лише з номером ТТН (інакше —
  // чернетка, «Мої чернетки»).
  const needsTtn = direction === 'ua_to_eu';
  const ttnValid = isValidNpTtn(npTtn);
  // ТЗ docx 04.10.26: чи є рейс до вибраної країни (посилка до нього прив'яжеться
  // автоматично). Ключ «напрямок:країна» — щоб не показати застарілу відповідь.
  const [tripCheck, setTripCheck] = useState<{ key: string; hasTrip: boolean } | null>(null);

  // Автопідставляння країн за напрямком (ТЗ §E8). Виноситься в колбек,
  // щоб не дзеркалити стейт у useEffect — react-hooks/set-state-in-effect.
  // eu_to_ua: Відправник у ЄС, Отримувач в Україні.
  // ua_to_eu: Відправник в Україні, Отримувач у ЄС.
  function handleDirectionChange(next: string) {
    setDirection(next);
    if (next === 'eu_to_ua') {
      if (!receiverCountry) setReceiverCountry('UA');
      // Відправник у ЄС — повертаємо дефолт, якщо стояла Україна.
      if (senderCountry === 'UA') setSenderCountry('NL');
    } else if (next === 'ua_to_eu') {
      if (receiverCountry === 'UA') setReceiverCountry('');
      // Відправник в Україні — код телефону +380 підставиться автоматично.
      setSenderCountry('UA');
    }
    // ТЗ docx 27.11.26: Україна → Європа — лише Новою поштою (за номером ТТН). Європа → Україна —
    // ТЗ docx 10.12.26: «Пункт збору» блок «Як Ви передасте» обирає сам, якщо він є в місті
    // Відправника; інакше Клієнт обирає спосіб сам.
    setCollectionMethod(next === 'ua_to_eu' ? 'external_shipping' : '');
    setCollectionPointId('');
  }

  // EU-країна маршруту: для EU→UA — країна Відправника, для UA→EU — Отримувача.
  const euCountry = direction === 'eu_to_ua' ? senderCountry : direction === 'ua_to_eu' ? receiverCountry : '';
  const tripKey = direction && euCountry && euCountry !== 'UA' ? `${direction}:${euCountry}` : '';
  useEffect(() => {
    if (!tripKey) return;
    const [dir, country] = tripKey.split(':');
    let cancelled = false;
    fetch(`/api/client-portal/nearest-trip?direction=${dir}&country=${country}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { trip: unknown } | null) => {
        if (!cancelled && d) setTripCheck({ key: tripKey, hasTrip: !!d.trip });
      })
      .catch(() => { /* мережа — попередження просто не покажемо */ });
    return () => { cancelled = true; };
  }, [tripKey]);
  const noTripForCountry = !!tripKey && tripCheck?.key === tripKey && !tripCheck.hasTrip;

  useEffect(() => {
    fetch('/api/pricing').then(r => r.ok ? r.json() : []).then(setPricingConfigs);
    fetch('/api/service-cities').then(r => r.ok ? r.json() : []).then(setServiceCities);

    // ТЗ docx 20.10.26: редагування — заповнюємо форму даними самого замовлення.
    if (editId) {
      fetch(`/api/client-portal/orders/${editId}`)
        .then(r => (r.ok ? r.json() : null))
        .then((o: EditableOrder | null) => {
          if (!o) { setEditState('error'); return; }
          if (!o.canClientEdit) { setEditState('locked'); return; }
          const ra = o.receiverAddress;
          const sa = o.senderAddress;
          setDirection(o.direction);
          setReceiverPhone(o.receiver.phone);
          setReceiverFirstName(o.receiver.firstName);
          setReceiverLastName(o.receiver.lastName);
          setReceiverMiddleName(o.receiver.middleName ?? '');
          setReceiverCountry(ra?.country ?? (o.direction === 'eu_to_ua' ? 'UA' : ''));
          setReceiverCity(ra?.city ?? '');
          setReceiverPostalCode(ra?.postalCode ?? '');
          setReceiverDeliveryMethod(ra?.deliveryMethod || 'address');
          setReceiverStreet(ra?.street ?? '');
          setReceiverBuilding(ra?.building ?? '');
          setReceiverLandmark(ra?.landmark ?? '');
          setReceiverNpWarehouse(ra?.npWarehouseNum ?? '');
          setReceiverPickupPointText(ra?.pickupPointText ?? '');
          setSenderPhone(o.sender.phone);
          setSenderFirstName(o.sender.firstName);
          setSenderLastName(o.sender.lastName);
          setSenderMiddleName(o.sender.middleName ?? '');
          setSenderCountry(sa?.country ?? (o.direction === 'ua_to_eu' ? 'UA' : 'NL'));
          setSenderCity(sa?.city ?? '');
          setSenderPostalCode(sa?.postalCode ?? '');
          setShipmentType(o.shipmentType || 'parcels_cargo');
          setDescription(o.description ?? '');
          setClientNote(o.clientNote ?? '');
          setDeclaredValue(numStr(o.declaredValue));
          setInsurance(o.insuranceApplied);
          loadedWithoutInsurance.current = !o.insuranceApplied;
          setNeedsPackaging(o.needsPackaging);
          setDoorstepDelivery(o.doorstepDelivery);
          setPlaces(o.places.length > 0
            ? o.places.map(p => ({ weight: numStr(p.weight), length: numStr(p.length), width: numStr(p.width), height: numStr(p.height) }))
            : [emptyPlace()]);
          setPayerChoice(o.payer);
          setPaymentMethod(o.paymentMethod);
          setPaymentInUkraine(o.paymentInUkraine);
          setCollectionMethod(o.collectionMethod ?? '');
          setCollectionPointId(o.collectionPointId ?? '');
          setCollectionDate(o.collectionDate ? o.collectionDate.slice(0, 10) : '');
          setCollectionAddress(o.collectionAddress ?? '');
          // Вулиця/будинок/орієнтир «Виклику курʼєра» зберігаються в адресі Відправника.
          if (o.collectionMethod === 'courier_pickup') {
            setCollectionStreet(sa?.street ?? '');
            setCollectionBuilding(sa?.building ?? '');
            setCollectionLandmark(sa?.landmark ?? '');
          }
          setNpTtn(o.npTtn ?? '');
          // Збережений спосіб доставки Отримувача не підміняємо пунктом за замовчуванням.
          setReceiverMethodTouched(true);
          setEditState('ready');
        })
        .catch(() => setEditState('error'));
      return;
    }

    // ТЗ docx 27.11.26: відкрили чернетку з «Моїх чернеток» (?draft=…) — форма з її даними.
    const openDraftId = new URLSearchParams(window.location.search).get('draft');
    if (openDraftId) {
      fetch(`/api/client-portal/drafts/${openDraftId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { id: string; payload: OrderDraftPayload } | null) => {
          if (!d) { setError('Чернетку не знайдено — можливо, її вже видалено або з неї створено відправлення.'); return; }
          setDraftId(d.id);
          applyDraft(d.payload);
        })
        .catch(() => setError('Не вдалося відкрити чернетку'));
      return;
    }

    // Prefill «Відправник (ваші дані)» — ім'я / прізвище / телефон /
    // країна / місто з профілю клієнта + його основної адреси.
    fetch('/api/client-portal/me').then(r => r.ok ? r.json() : null).then((me: {
      firstName: string; lastName: string; phone: string;
      country: string | null; city: string | null;
    } | null) => {
      if (!me) return;
      if (me.phone) setSenderPhone(me.phone);
      if (me.firstName) setSenderFirstName(me.firstName);
      if (me.lastName) setSenderLastName(me.lastName);
      if (me.country) setSenderCountry(me.country);
      if (me.city) setSenderCity(me.city);
    });
  }, [editId]);

  // ТЗ docx 27.11.26: «Мої чернетки» — стан форми в чернетку і назад.
  function draftPayload(): OrderDraftPayload {
    return {
      direction,
      senderPhone, senderFirstName, senderLastName, senderMiddleName, senderCountry, senderCity, senderPostalCode,
      receiverPhone, receiverFirstName, receiverLastName, receiverMiddleName, receiverCountry, receiverCity, receiverPostalCode,
      receiverDeliveryMethod: recvMethod, receiverMethodTouched,
      receiverPickupPointText: recvPickupText, receiverPickupPointId: recvPickupId,
      receiverStreet, receiverBuilding, receiverLandmark, receiverNpWarehouse,
      shipmentType, description, clientNote, declaredValue,
      insurance, insuranceDeclined, needsPackaging, doorstepDelivery, places,
      payerChoice, paymentMethod, paymentInUkraine, npTtn,
    };
  }
  function applyDraft(d: OrderDraftPayload) {
    const str = (v: unknown, dflt = '') => (typeof v === 'string' ? v : dflt);
    setDirection(str(d.direction));
    setSenderPhone(str(d.senderPhone, '+')); setSenderFirstName(str(d.senderFirstName)); setSenderLastName(str(d.senderLastName));
    setSenderMiddleName(str(d.senderMiddleName)); setSenderCountry(str(d.senderCountry, 'UA')); setSenderCity(str(d.senderCity));
    setSenderPostalCode(str(d.senderPostalCode));
    setReceiverPhone(str(d.receiverPhone, '+')); setReceiverFirstName(str(d.receiverFirstName)); setReceiverLastName(str(d.receiverLastName));
    setReceiverMiddleName(str(d.receiverMiddleName)); setReceiverCountry(str(d.receiverCountry)); setReceiverCity(str(d.receiverCity));
    setReceiverPostalCode(str(d.receiverPostalCode));
    setReceiverDeliveryMethod(str(d.receiverDeliveryMethod, 'address'));
    setReceiverMethodTouched(d.receiverMethodTouched === true);
    setReceiverPickupPointText(str(d.receiverPickupPointText)); setReceiverPickupPointId(str(d.receiverPickupPointId));
    setReceiverStreet(str(d.receiverStreet)); setReceiverBuilding(str(d.receiverBuilding)); setReceiverLandmark(str(d.receiverLandmark));
    setReceiverNpWarehouse(str(d.receiverNpWarehouse));
    setShipmentType(str(d.shipmentType, 'parcels_cargo')); setDescription(str(d.description, 'Побутові речі'));
    setClientNote(str(d.clientNote)); setDeclaredValue(str(d.declaredValue));
    setInsurance(d.insurance === true); setInsuranceDeclined(d.insuranceDeclined === true); setNeedsPackaging(d.needsPackaging === true); setDoorstepDelivery(d.doorstepDelivery === true);
    if (Array.isArray(d.places) && d.places.length > 0) {
      setPlaces(d.places.slice(0, 10).map((p) => ({ weight: str(p?.weight), length: str(p?.length), width: str(p?.width), height: str(p?.height) })));
    }
    setPayerChoice(typeof d.payerChoice === 'string' ? d.payerChoice : null);
    setPaymentMethod(str(d.paymentMethod, 'cash')); setPaymentInUkraine(d.paymentInUkraine === true);
    setNpTtn(str(d.npTtn));
    if (d.direction === 'ua_to_eu') setCollectionMethod('external_shipping');
  }

  async function saveDraft() {
    setError('');
    if (!direction) { setError('Виберіть напрямок'); return; }
    setDraftSaving(true);
    try {
      const res = await fetch(draftId ? `/api/client-portal/drafts/${draftId}` : '/api/client-portal/drafts', {
        method: draftId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: draftPayload() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) { setError(data?.error || 'Не вдалося зберегти чернетку. Спробуйте ще раз.'); return; }
      if (data?.id) setDraftId(data.id);
      setDraftSaved(true);
    } catch {
      setError('Немає звʼязку з сервером. Перевірте інтернет і спробуйте ще раз.');
    } finally {
      setDraftSaving(false);
    }
  }

  // ТЗ docx 02.07.26 (D8): якщо поточний спосіб доставки Отримувача став
  // недоступним за Логістикою (Адресна/Пошта заборонені для Країни/НП) —
  // перемикаємо на перший доступний, щоб не відправити заборонену опцію.
  // ТЗ docx 12.07.26: те саме для «Пункт видачі» (заборона acceptsPickupPoint)
  // — інакше збережений вибір обходив би заборону при зміні міста.
  useEffect(() => {
    const cityNorm = normalizeCityForMatch(receiverCity, receiverCountry);
    const allowed: string[] = [];
    if (isCourierAllowed(serviceCities, receiverCountry, cityNorm, 'receiver')) allowed.push('address');
    if (isPostalAllowed(serviceCities, receiverCountry, cityNorm, 'receiver')) allowed.push('np_warehouse');
    if (isPickupPointAllowed(serviceCities, receiverCountry, cityNorm, 'receiver')) allowed.push('pickup_point');
    if (
      allowed.length > 0 &&
      (receiverDeliveryMethod === 'address' || receiverDeliveryMethod === 'np_warehouse' || receiverDeliveryMethod === 'pickup_point') &&
      !allowed.includes(receiverDeliveryMethod)
    ) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setReceiverDeliveryMethod(allowed[0]);
      // Обраний пункт видачі більше не валідний — чистимо, щоб не
      // відправити його разом із новим способом.
      if (receiverDeliveryMethod === 'pickup_point') {
        setReceiverPickupPointId('');
        setReceiverPickupPointText('');
      }
    }
  }, [serviceCities, receiverCountry, receiverCity, receiverDeliveryMethod]);

  // ТЗ docx 09.07.26: коли відправник в Україні, «Пункт збору» недоступний
  // (в UA пунктів збору немає — вони суто європейські). Стандартний дефолт
  // collectionMethod='pickup_point' у цьому разі скидаємо, щоб клієнт свідомо
  // обрав доступний спосіб і не було відправлено приховану опцію.
  // ТЗ docx 12.07.26: те саме, коли «Пункт збору» ЗАБОРОНЕНО для міста/країни
  // Відправника у «Містах обслуговування».
  useEffect(() => {
    const senderCityNorm = normalizeCityForMatch(senderCity, senderCountry);
    const pickupAllowed = senderCountry !== 'UA' &&
      isPickupPointAllowed(serviceCities, senderCountry, senderCityNorm, 'sender');
    if (!pickupAllowed && collectionMethod === 'pickup_point') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCollectionMethod('');
      setCollectionPointId('');
    }
  }, [senderCountry, senderCity, serviceCities, collectionMethod]);

  // ТЗ §4: точки видачі для країни отримувача — для опції «Пункт видачі».
  useEffect(() => {
    if (!receiverCountry) { setReceiverPoints([]); return; }
    let cancelled = false;
    fetch(`/api/collection-points?country=${encodeURIComponent(receiverCountry)}`)
      .then(r => (r.ok ? r.json() : []))
      .then((list) => { if (!cancelled) setReceiverPoints(Array.isArray(list) ? list : []); })
      .catch(() => { if (!cancelled) setReceiverPoints([]); });
    return () => { cancelled = true; };
  }, [receiverCountry]);

  function validateCollectionDate(dateStr: string) {
    if (!dateStr) { setCollectionDayWarning(''); return; }
    const config = pricingConfigs.find(c => c.country === senderCountry && c.direction === direction);
    if (!config || !config.collectionDays || config.collectionDays.length === 0) {
      setCollectionDayWarning('');
      return;
    }
    const date = new Date(dateStr + 'T12:00:00');
    const dayOfWeek = date.getDay();
    const allowedDayNums = config.collectionDays.map(d => DAY_MAP[d]).filter(n => n !== undefined);
    if (!allowedDayNums.includes(dayOfWeek)) {
      const allowedLabels = config.collectionDays.map(d => DAY_LABELS[d] || d).join(', ');
      setCollectionDayWarning(`Увага: збір у країні ${senderCountry} відбувається тільки: ${allowedLabels}. Обрана дата може бути недоступна.`);
    } else {
      setCollectionDayWarning('');
    }
  }

  function handleCollectionDateChange(dateStr: string) {
    setCollectionDate(dateStr);
    if (collectionMethod === 'courier_pickup') {
      validateCollectionDate(dateStr);
    }
  }

  function addPlace() {
    if (places.length >= 10) return;
    setPlaces([...places, emptyPlace()]);
  }

  function updatePlace(i: number, field: keyof PlaceData, val: string) {
    const u = [...places];
    u[i] = { ...u[i], [field]: val };
    setPlaces(u);
  }

  function removePlace(i: number) {
    if (places.length <= 1) return;
    setPlaces(places.filter((_, idx) => idx !== i));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (!direction) {
      setError('Виберіть напрямок'); return;
    }
    if (!receiverPhone || !receiverFirstName || !receiverLastName || !receiverCountry || !receiverCity) {
      setError('Заповніть обов\'язкові дані отримувача: телефон, прізвище, ім\'я, країна, населений пункт'); return;
    }
    // ТЗ §b: валідація за обраним способом доставки (як у Працівника).
    // «Пошта» → Номер складу/поштомату обов'язковий; «Пункт видачі» → точка
    // обрана; «Адресна доставка» → вулиця обов'язкова лише для UA.
    if (recvMethod === 'np_warehouse') {
      if (!receiverNpWarehouse.trim()) {
        setError('Вкажіть номер складу/поштомату'); return;
      }
    } else if (recvMethod === 'pickup_point') {
      if (!recvPickupText.trim()) {
        setError('Виберіть пункт видачі зі списку'); return;
      }
    } else if (receiverCountry === 'UA' && (!receiverStreet.trim() || !receiverBuilding.trim())) {
      setError('Для отримувача в Україні вкажіть вулицю та будинок'); return;
    }
    // ТЗ docx 02.07.26 (D6): у Клієнта немає поля «об'єм» — тож для кожного
    // місця з вагою мають бути вказані довжина, ширина ТА висота.
    {
      const badPlace = places.findIndex(p => {
        if (Number(p.weight) <= 0) return false;
        const hasDims = Number(p.length) > 0 && Number(p.width) > 0 && Number(p.height) > 0;
        return !hasDims;
      });
      if (badPlace !== -1) {
        setError(`Місце ${badPlace + 1}/${places.length}: вкажіть довжину, ширину та висоту — об'ємна вага не може бути нульовою`);
        return;
      }
      if (!places.some(p => Number(p.weight) > 0)) {
        setError("Вкажіть вагу хоча б одного місця"); return;
      }
    }
    // Перевірка 15.09.26: спосіб передачі посилки — обовʼязковий. Раніше форма
    // відправляла порожнє значення, сервер відповідав технічною помилкою, і клієнт
    // не розумів, що робити.
    // Аудит 01.10.26: місто Відправника не було обовʼязковим у формі, тож сервер
    // віддавав сирий текст валідатора «senderCity: Обовʼязкове поле».
    if (!senderCity.trim()) {
      setError('Вкажіть Ваш населений пункт у розділі «Відправник»'); return;
    }
    // ТЗ docx 27.11.26: Україна → Європа — відправлення лише з номером ТТН (інакше — чернетка).
    if (needsTtn && !isEdit && !ttnValid) {
      setError(npTtn.trim()
        ? 'Номер ТТН Нової пошти — 14 цифр. Перевірте номер угорі форми.'
        : 'Введіть номер ТТН Вашої посилки угорі форми або збережіть чернетку («Зберегти в чернетки»).');
      return;
    }
    // ТЗ docx 27.11.26: прізвище та ім'я — лише українськими літерами.
    const nameError = ukrainianNamesError({
      senderFirstName, senderLastName, senderMiddleName, receiverFirstName, receiverLastName, receiverMiddleName,
    });
    if (nameError) { setError(nameError); return; }
    if (!collectionMethod) {
      setError("Оберіть, як Ви передасте нам посилку (розділ «Як Ви передасте нам посилку?»)"); return;
    }
    if (collectionMethod === 'pickup_point' && !collectionPointId) {
      setError('Оберіть пункт збору (розділ «Як Ви передасте нам посилку?») або інший спосіб передачі'); return;
    }
    // ТЗ docx 26.10.26: номер ТТН більше не обовʼязковий (якщо його немає — нагадаємо після
    // оформлення), але введений номер має бути справжнім номером НП.
    if (direction === 'ua_to_eu' && collectionMethod === 'external_shipping' && npTtn.trim() && !isValidNpTtn(npTtn)) {
      setError('Номер ТТН Нової пошти — 14 цифр. Перевірте номер або залиште поле порожнім і введіть його пізніше.'); return;
    }
    // ТЗ docx 08.10.26: «При створенні посилки Клієнт повинен ввести оголошену вартість».
    if (!(Number(declaredValue) > 0)) {
      setError(`Вкажіть оголошену вартість посилки (${declaredCurrencyLabel})`); return;
    }
    setSaving(true);

    // ТЗ §b: умовні поля «Як ви передасте» складаємо в єдиний рядок
    // collectionAddress (бекенд приймає одне текстове поле). Кур'єр →
    // «Вулиця, буд. N (Орієнтир)»; Пошта → «Склад №N».
    let composedCollectionAddress = collectionAddress;
    if (collectionMethod === 'courier_pickup') {
      const parts = [
        collectionStreet.trim(),
        collectionBuilding.trim() ? `буд. ${collectionBuilding.trim()}` : '',
      ].filter(Boolean);
      composedCollectionAddress = parts.join(', ');
      if (collectionLandmark.trim()) {
        composedCollectionAddress = composedCollectionAddress
          ? `${composedCollectionAddress} (${collectionLandmark.trim()})`
          : `(${collectionLandmark.trim()})`;
      }
    } else if (collectionMethod === 'external_shipping') {
      composedCollectionAddress = collectionWarehouse.trim() ? `Склад №${collectionWarehouse.trim()}` : '';
    }

    // Перевірка перед запуском 21.09.26: обрив звʼязку або не-JSON відповідь
    // (напр. сторінка помилки хостингу) лишали кнопку у стані «Створення...»
    // без жодного повідомлення — ловимо й показуємо зрозумілий текст.
    try {
      // ТЗ docx 20.10.26: редагування — те саме тіло, PUT на замовлення.
      const res = await fetch(editId ? `/api/client-portal/orders/${editId}` : '/api/client-portal/orders', {
        method: editId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction, shipmentType, description,
          declaredValue: declaredValue ? Number(declaredValue) : undefined,
          declaredValueCurrency: declaredCurrency,
          insurance: insuranceOn, insuranceDeclined: insuranceDeclined && !insuranceOn, needsPackaging: canPackaging && needsPackaging,
          // ТЗ docx 02.07.26 (D4): не застосовуємо doorstep, якщо опція недоступна.
          doorstepDelivery: canDoorstep && doorstepDelivery,
          // «Пакет» недоступний клієнту (ТЗ §E10) — не відправляємо.
          payer, paymentMethod, paymentInUkraine,
          senderPhone, senderFirstName, senderLastName, senderMiddleName, senderCountry, senderCity, senderPostalCode: senderPostalCode.trim(),
          // Перевірка 22.09.26: адреса з блоку «Виклик курʼєра» — і в адресу відправника
          // (картка посилки, Маршрутний лист), а не лише у текстовий collectionAddress.
          senderStreet: collectionMethod === 'courier_pickup' ? collectionStreet.trim() || undefined : undefined,
          senderBuilding: collectionMethod === 'courier_pickup' ? collectionBuilding.trim() || undefined : undefined,
          senderLandmark: collectionMethod === 'courier_pickup' ? collectionLandmark.trim() || undefined : undefined,
          receiverPhone, receiverFirstName, receiverLastName, receiverMiddleName, receiverCountry, receiverCity, receiverPostalCode: recvPostal.trim(),
          // ТЗ docx 27.11.26: спосіб — з урахуванням пункту видачі за замовчуванням.
          receiverStreet, receiverBuilding, receiverLandmark, receiverDeliveryMethod: recvMethod, receiverNpWarehouse,
          receiverPickupPointText: recvMethod === 'pickup_point' ? recvPickupText : receiverPickupPointText,
          places: places.map(p => ({
            weight: Number(p.weight) || 0,
            length: Number(p.length) || undefined,
            width: Number(p.width) || undefined,
            height: Number(p.height) || undefined,
          })),
          collectionMethod, collectionPointId, collectionDate,
          // ТЗ docx 03.10.26 (п.2, п.4): ТТН зберігаємо в посилці (лише для відправки поштою).
          npTtn: collectionMethod === 'external_shipping' ? npTtn.replace(/\s/g, '') || undefined : undefined,
          // ТЗ docx 04.10.26 (п.3): нотатка Клієнта.
          clientNote: clientNote.trim() || undefined,
          // ТЗ docx 27.11.26: відправлення з чернетки — сервер прибирає її з «Моїх чернеток».
          draftId: draftId || undefined,
          collectionAddress: composedCollectionAddress,
        }),
      });

      if (res.ok && editId) {
        const data = await res.json().catch(() => null);
        setEditWarnings(Array.isArray(data?.warnings) ? data.warnings : []);
        setEditSaved(true);
      } else if (res.ok) {
        const parcel = await res.json();
        // ТЗ docx 26.10.26: посилка йде Новою поштою (UA→EU), а ТТН ще немає — нагадування:
        // «Ні» → «Після відправки посилки Новою поштою…»; «Так» → «Ви не ввели номер ТТН…».
        // Відповідь createParcel не містить npTtn — беремо номер, який форма щойно відправила.
        const ttnMissing = direction === 'ua_to_eu' && collectionMethod === 'external_shipping' && !npTtn.replace(/\s/g, '');
        // ТЗ docx 12.10.26: без старого порядкового номера — номер у поїздці замість нього.
        setCreated({
          id: parcel.id,
          number: displayParcelNumber(parcel.internalNumber, parcel.journeyNumber),
          internalNumber: parcel.internalNumber,
          journeyNumber: parcel.journeyNumber ?? null,
          ttnReminder: ttnMissing ? TTN_AFTER_SHIPPING_REMINDER : null,
          trip: parcel.trip ?? null,
        });
      } else {
        const data = await res.json().catch(() => null);
        setError(data?.error || (editId ? 'Не вдалося зберегти зміни. Спробуйте ще раз.' : 'Не вдалося створити замовлення. Спробуйте ще раз.'));
      }
    } catch {
      setError('Немає звʼязку з сервером. Перевірте інтернет і спробуйте ще раз.');
    } finally {
      setSaving(false);
    }
  }

  // ТЗ docx 26.10.26: ТТН можна ввести одразу на екрані «Замовлення створено» (або пізніше
  // в самому замовленні).
  async function saveSuccessTtn() {
    if (!created) return;
    if (!isValidNpTtn(successTtn)) { setSuccessTtnError('Номер ТТН Нової пошти — 14 цифр'); return; }
    setSuccessTtnState('saving');
    setSuccessTtnError('');
    try {
      const res = await fetch(`/api/client-portal/orders/${created.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ npTtn: successTtn.replace(/\s/g, '') }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setSuccessTtnError(data?.error || 'Не вдалося зберегти ТТН');
        setSuccessTtnState('idle');
        return;
      }
      setSuccessTtnState('saved');
    } catch {
      setSuccessTtnError('Немає звʼязку з сервером. Спробуйте ще раз.');
      setSuccessTtnState('idle');
    }
  }

  const totalWeight = places.reduce((s, p) => s + (Number(p.weight) || 0), 0);
  // ТЗ docx 02.07.26 (D7): показуємо Розрахункову вагу за правилом з Тарифів.
  // Тариф беремо з країни, що визначає ціну: eu_to_ua → відправник (EU),
  // ua_to_eu → отримувач (EU).
  const totalVolWeight = places.reduce((s, p) => s + volWeight(p), 0);
  const billedCountry = direction === 'eu_to_ua' ? senderCountry : receiverCountry;
  const weightCfg = pricingConfigs.find(c => c.country === billedCountry && c.direction === direction);
  // ТЗ docx 10.12.26 (п.5–6): правило — лише з тарифу (без підстановки 50/50), значення ціле —
  // той самий розрахунок, що й на сервері.
  const billableWeight = weightCfg?.weightType
    ? getPricingBillableWeight(totalWeight, totalVolWeight, weightCfg.weightType, weightCfg.weightCustomFactualFraction)
    : null;

  const DIRECTION_LABELS: Record<string, string> = { eu_to_ua: 'З Європи в Україну', ua_to_eu: 'З України в Європу' };
  const COUNTRY_LABELS: Record<string, string> = { NL: 'Нідерланди', AT: 'Австрія', DE: 'Німеччина', UA: 'Україна' };
  const COLLECTION_METHOD_LABELS: Record<string, string> = { collection_point: 'Пункт збору', courier_pickup: "Виклик кур'єра" };
  // ТЗ (docx 14.05.26 §b): «Спосіб доставки» Отримувача = рівно 3 опції як у
  // Працівника: Адресна доставка / Пошта / Пункт видачі (без «Поштомату»).
  const DELIVERY_METHOD_LABELS: Record<string, string> = { address: 'Адресна доставка', np_warehouse: 'Пошта', pickup_point: 'Пункт видачі' };

  // ТЗ §b: Пункти видачі — САМЕ для вибраної країни ТА населеного пункту, без
  // fallback на всю країну. Якщо для міста точок немає — опція ховається.
  // ТЗ docx 29.06.26 §3: порівнюємо за латинізованою назвою (Відень→Wien).
  const recvCityNorm = normalizeCityForMatch(receiverCity, receiverCountry);
  const recvCityPoints = recvCityNorm ? receiverPoints.filter(p => p.city.trim().toLowerCase() === recvCityNorm) : [];
  const recvPointsToShow = recvCityPoints;
  const recvHasPoints = recvCityPoints.length > 0;
  // ТЗ docx 02.07.26 (D8): доступність способів доставки Отримувача за Логістикою
  // (Адресна доставка = кур'єр; Пошта = поштова відправка). Заборонені — ховаємо.
  const recvCourierAllowed = isCourierAllowed(serviceCities, receiverCountry, recvCityNorm, 'receiver');
  const recvPostalAllowed = isPostalAllowed(serviceCities, receiverCountry, recvCityNorm, 'receiver');
  // ТЗ docx 12.07.26: «Пункт видачі» Отримувача теж можна заборонити в
  // «Містах обслуговування» — тоді опцію ховаємо, навіть якщо точки існують.
  const recvPickupAllowed = isPickupPointAllowed(serviceCities, receiverCountry, recvCityNorm, 'receiver');
  // ТЗ docx 27.11.26: «абсолютно всюди де є пункт збору — по замовчуванню пропонувати його»: у
  // місті з пунктом видачі (і поки Клієнт сам не обрав спосіб) — «Пункт видачі», перший пункт
  // відмічено, його індекс — в «Індекс» (як при кліку на пункт). Похідні значення, не ефект.
  const recvAutoPickup = !receiverMethodTouched && !isEdit && recvHasPoints && recvPickupAllowed;
  const recvMethod = recvAutoPickup ? 'pickup_point' : receiverDeliveryMethod;
  const recvDefaultPoint = recvMethod === 'pickup_point' && !receiverPickupPointId && !receiverPickupPointText
    ? recvCityPoints[0] ?? null
    : null;
  const recvPickupText = receiverPickupPointText || (recvDefaultPoint ? (recvDefaultPoint.name || `${recvDefaultPoint.city}, ${recvDefaultPoint.address}`) : '');
  const recvPickupId = receiverPickupPointId || recvDefaultPoint?.id || '';
  const recvPostal = receiverPostalCode || recvDefaultPoint?.postalCode || '';
  // ТЗ docx 02.07.26 (D4): «Доставка до порога» — лише Європа→Україна + Адресна доставка.
  const canDoorstep = direction === 'eu_to_ua' && recvMethod === 'address';
  const SHIPMENT_TYPE_LABELS: Record<string, string> = { parcels_cargo: 'Посилки та вантажі', documents: 'Документи', tires_wheels: 'Шини та диски' };
  const PAYER_LABELS: Record<string, string> = { sender: 'Відправник', receiver: 'Отримувач' };
  const PAYMENT_METHOD_LABELS: Record<string, string> = { cash: 'Готівка', cashless: 'Безготівка' };

  // ТЗ docx 20.10.26: стани редагування — завантаження, недоступно, збережено.
  if (isEdit && editState !== 'ready') {
    return (
      <div className="max-w-lg mx-auto text-center py-12 space-y-4">
        {editState === 'loading' ? (
          <div className="text-gray-500">Завантаження…</div>
        ) : (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-amber-900">
            {editState === 'locked'
              ? 'Замовлення вже прийнято до перевезення — змінити його може лише оператор.'
              : 'Замовлення не знайдено.'}
          </div>
        )}
        {editState !== 'loading' && (
          <Link href={`/my-orders/${editId}`}><Button variant="outline">Назад до замовлення</Button></Link>
        )}
      </div>
    );
  }

  if (editSaved) {
    return (
      <div className="max-w-lg mx-auto text-center py-12">
        <div className="bg-green-50 border border-green-200 rounded-lg p-6 mb-6">
          <h2 className="text-xl font-bold text-green-800 mb-2">Зміни збережено</h2>
          <p className="text-green-700">Кур&apos;єр перевірить Ваші дані.</p>
        </div>
        {editWarnings.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 mb-6 text-sm text-amber-900 text-left space-y-1">
            {editWarnings.map((w, i) => <div key={i}>⚠️ {w}</div>)}
          </div>
        )}
        <Button onClick={() => router.push(`/my-orders/${editId}`)} className="w-full h-12 text-base">
          Переглянути замовлення
        </Button>
      </div>
    );
  }

  // ТЗ docx 27.11.26: чернетку збережено (Україна → Європа без номера ТТН).
  if (draftSaved) {
    return (
      <div className="max-w-lg mx-auto text-center py-12">
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-6 mb-6">
          <h2 className="text-xl font-bold text-blue-800 mb-2">Чернетку збережено</h2>
          <p className="text-blue-700">
            Коли відправите посилку Новою поштою, відкрийте чернетку в «Моїх чернетках», введіть номер ТТН
            і натисніть «Створити відправлення».
          </p>
        </div>
        <Button onClick={() => router.push('/my-drafts')} className="w-full h-12 text-base mb-2">
          Мої чернетки
        </Button>
        <Button variant="outline" onClick={() => setDraftSaved(false)} className="w-full">
          Повернутись до чернетки
        </Button>
      </div>
    );
  }

  if (created) {
    return (
      <div className="max-w-lg mx-auto text-center py-12">
        <div className="bg-green-50 border border-green-200 rounded-lg p-6 mb-6">
          <h2 className="text-xl font-bold text-green-800 mb-2">Замовлення створено</h2>
          <p className="text-green-700">
            {/* Перевірка 15.09.26: SWC «зʼїдав» пробіл після номера («…2026сформовано») — ставимо явно. */}
            {/* Перевірка 28.10.26: без рейсу номера в поїздці немає, і «N» прилипав до міста
                («NUtrecht 1») — знак номера лише перед самим номером. */}
            Попереднє відправлення {/^\d/.test(created.number) ? `№${created.number}` : created.number}{' '}сформовано. Кур&apos;єр перевірить Ваші дані.
          </p>
          {/* ТЗ docx 10.12.26: «у підсумковому повідомленні обов'язково має відображатись до якого
              рейсу прив'язана посилка». Рейсу немає — пояснення, що робити. */}
          {created.trip ? (
            <p className="mt-3 text-base font-semibold text-green-900" data-testid="created-trip">
              🚐 Рейс: {clientTripLabel(created.trip)}
            </p>
          ) : (
            <p className="mt-3 text-sm text-amber-800">{NO_TRIP_MESSAGE}</p>
          )}
        </div>
        {/* ТЗ docx 26.10.26: «Ні» + «Відправка поштою» — після «Створити відправлення» одна фраза
            «Після відправки посилки Новою поштою… введіть номер ТТН…»; «Так» + «Поштою» без ТТН —
            нагадування ще раз після оформлення. Номер можна ввести тут або пізніше в замовленні. */}
        {created.ttnReminder && successTtnState !== 'saved' && (
          <div className="text-left mb-6 space-y-2">
            <p className="text-sm font-semibold text-orange-700 bg-orange-50 border border-orange-200 rounded px-3 py-2 leading-snug">
              📌 {created.ttnReminder}
            </p>
            <div className="flex gap-2 items-center flex-wrap">
              <Input
                value={successTtn}
                onChange={(e) => setSuccessTtn(e.target.value)}
                placeholder="Номер ТТН, 14 цифр"
                inputMode="numeric"
                className="font-mono flex-1 min-w-[10rem]"
              />
              <BarcodeScanButton onResult={(ttn) => setSuccessTtn(ttn)} label="Фото ТТН" />
              <Button type="button" onClick={saveSuccessTtn} disabled={successTtnState === 'saving' || !successTtn.trim()}>
                {successTtnState === 'saving' ? 'Збереження…' : 'Зберегти ТТН'}
              </Button>
            </div>
            {successTtnError && <p className="text-xs text-red-600">{successTtnError}</p>}
          </div>
        )}
        {successTtnState === 'saved' && (
          <p className="text-sm text-green-700 mb-6">Номер ТТН збережено — за ним ми знайдемо Вашу посилку.</p>
        )}
        {/* ТЗ docx 23.12.26 (п.4): що саме написати фломастером на кожному місці. */}
        <PlaceMarkingNotice internalNumber={created.internalNumber} journeyNumber={created.journeyNumber} className="mb-6 text-left" />
        {/* ТЗ docx 27.11.26: ще раз — листок з даними Отримувача (найважливіше, щоб посилка не загубилась). */}
        <p className="text-sm font-semibold text-red-800 bg-red-50 border-2 border-red-300 rounded-lg px-3 py-2 mb-6 text-left leading-snug">
          📝 Не забудьте: {RECEIVER_SHEET_NOTICE}
        </p>
        {/* ТЗ docx 26.10.26 (п.1) + відповідь клієнта 30.10.26 «НЕ ВИКОНАНО»: фото посилки і
            нотатку — одразу при створенні, як у Працівника (а не лише в самому замовленні). */}
        <div className="text-left mb-6">
          <div className="text-sm text-gray-700 mb-2">Додайте фото посилки або нотатку для нас:</div>
          <OrderExtras orderId={created.id} />
        </div>
        <Button onClick={() => router.push(`/my-orders/${created.id}`)} className="w-full h-12 text-base mb-2">
          Переглянути замовлення
        </Button>
        <Button variant="outline" onClick={() => router.push('/my-orders')} className="w-full">
          Мої замовлення
        </Button>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-2xl font-bold mb-2">{isEdit ? 'Редагування замовлення' : 'Нове замовлення'}</h1>
      {/* ТЗ docx 27.11.26: «Перше що має побачити Клієнт під словами “Нове замовлення” — це
          фраза-посилання “Ознайомтесь як правильно запакувати Вашу посилку”» (з поверненням у форму). */}
      {!isEdit && <div><PackingGuideLink /></div>}
      {/* ТЗ docx 20.10.26: напрямок і країни сторін у готовому замовленні незмінні. */}
      {isEdit && (
        <p className="text-sm text-gray-600 mb-3 max-w-lg">
          Змініть потрібні дані і натисніть «Зберегти зміни». Напрямок і країни Відправника та Отримувача
          змінити не можна — для цього оформіть нове замовлення.
        </p>
      )}
      {draftId && !isEdit && (
        <p className="text-sm text-blue-800 bg-blue-50 border border-blue-200 rounded px-3 py-2 mb-3 max-w-lg">
          Це чернетка з «Моїх чернеток». Введіть номер ТТН — і створіть відправлення.
        </p>
      )}
      <form onSubmit={handleSubmit} className="space-y-4 max-w-lg">

        {/* ТЗ docx 27.11.26: «Почати створювати посилку Клієнт повинен з свідомого вибору
            напрямку… Потрібно підсвітити вікно, на якому Клієнт повинен клікнути і вибрати
            напрямок». Замість випадаючого списку — дві великі кнопки з країнами; поки напрямок
            не вибрано, вікно підсвічене, а решта форми прихована. Після вибору — чітким текстом,
            звідки і куди йде посилка. */}
        <Card className={cn(!direction && 'border-2 border-orange-400 ring-4 ring-orange-200 animate-pulse')}>
          <CardHeader className="py-3 px-4">
            <CardTitle className="text-base">
              {direction ? 'Напрямок' : '👉 Спершу виберіть напрямок посилки'}
            </CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {(['eu_to_ua', 'ua_to_eu'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  disabled={isEdit}
                  onClick={() => handleDirectionChange(d)}
                  aria-pressed={direction === d}
                  className={cn(
                    'rounded-lg border-2 px-3 py-3 text-left transition-colors disabled:cursor-not-allowed',
                    direction === d
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-gray-300 bg-white hover:border-blue-400 hover:bg-blue-50',
                    isEdit && direction !== d && 'opacity-40',
                  )}
                >
                  <div className="text-base font-bold">{d === 'eu_to_ua' ? '🇪🇺 → 🇺🇦' : '🇺🇦 → 🇪🇺'}</div>
                  <div className="text-sm font-medium">{DIRECTION_LABELS[d]}</div>
                </button>
              ))}
            </div>
            {direction && (
              <p className="text-sm font-semibold text-blue-800">
                {direction === 'ua_to_eu'
                  ? 'Ви відправляєте посилку з України до Європи (Нідерланди, Австрія, Німеччина).'
                  : 'Ви відправляєте посилку з Європи в Україну.'}
              </p>
            )}
          </CardContent>
        </Card>

        {!direction && !isEdit && (
          <p className="text-sm text-gray-600 px-1">Після вибору напрямку відкриється форма замовлення.</p>
        )}

        {/* ТЗ docx 27.11.26 (Україна → Європа): «повинно з'явитись вікно “Введіть номер ТТН Вашої
            посилки”… Якщо Клієнт пропустить це вікно — дозволити ввести усі дані, але не дати
            “натиснути” “Створити відправлення”» — тоді замовлення зберігається чернеткою. */}
        {needsTtn && (
          <Card className={cn(!ttnValid && 'border-2 border-orange-400')}>
            <CardHeader className="py-3 px-4">
              <CardTitle className="text-base">Введіть номер ТТН Вашої посилки</CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-4 pt-0 space-y-2">
              <div className="flex gap-2 items-center">
                <Input
                  value={npTtn}
                  onChange={(e) => setNpTtn(e.target.value)}
                  placeholder="Номер ТТН Нової пошти, 14 цифр"
                  inputMode="numeric"
                  className="font-mono"
                  aria-label="Номер ТТН Нової пошти"
                />
                {/* Номер можна сфотографувати — розпізнається і стає у віконце цифрами. */}
                <BarcodeScanButton onResult={(ttn) => setNpTtn(ttn)} label="Фото ТТН" />
              </div>
              {npTtn.trim() && !ttnValid && (
                <p className="text-xs text-red-600">Номер ТТН Нової пошти — 14 цифр.</p>
              )}
              {!ttnValid && !isEdit && (
                <p className="text-xs text-gray-600">
                  Ще не відправили посилку Новою поштою і не маєте номера ТТН? Заповніть усі дані і натисніть
                  «Зберегти в чернетки» внизу форми. Відправлення створите, коли введете номер ТТН
                  (розділ «Мої чернетки»).
                </p>
              )}
            </CardContent>
          </Card>
        )}

        {(!!direction || isEdit) && (<>
        {/* Receiver — ТЗ (docx 14.05.26 §b): порядок став
            напрямок → Отримувач → Відправник → «Як ви передасте». */}
        <Card>
          <CardHeader className="py-3 px-4">
            <CardTitle className="text-base text-blue-600">Отримувач</CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-2">
            {/* ТЗ docx 27.11.26: «При переході Клієнтом до заповнення даних Отримувача Клієнт повинен
                побачити чітко видимий напис» — угорі блоку, до полів: його читають перед заповненням. */}
            <p className="text-sm font-semibold text-red-800 bg-red-50 border-2 border-red-300 rounded-lg px-3 py-2 leading-snug" role="note">
              📝 {RECEIVER_SHEET_NOTICE}
            </p>
            <PhoneInput
              label="Телефон"
              required
              value={receiverPhone}
              onChange={setReceiverPhone}
              defaultCountry={(receiverCountry as 'UA' | 'NL' | 'AT' | 'DE') || 'UA'}
            />
            <div className="grid grid-cols-2 gap-2">
              {/* ТЗ docx 27.11.26: прізвище та ім'я — лише українською. */}
              <div><Label>Прізвище *</Label><CapitalizeInput value={receiverLastName} onChange={setReceiverLastName} required ukrainianOnly /></div>
              <div><Label>Ім&apos;я *</Label><CapitalizeInput value={receiverFirstName} onChange={setReceiverFirstName} required ukrainianOnly /></div>
            </div>
            <div><Label>По батькові</Label><CapitalizeInput value={receiverMiddleName} onChange={setReceiverMiddleName} ukrainianOnly /></div>
            <div>
              <Label>Країна *</Label>
              <Select value={receiverCountry} onValueChange={(v) => setReceiverCountry(v ?? '')} disabled={isEdit}>
                <SelectTrigger>
                  <SelectValue>
                    {receiverCountry ? COUNTRY_LABELS[receiverCountry] : <span className="text-gray-400">Виберіть країну…</span>}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="UA">Україна</SelectItem>
                  <SelectItem value="NL">Нідерланди</SelectItem>
                  <SelectItem value="AT">Австрія</SelectItem>
                  <SelectItem value="DE">Німеччина</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              {/* ТЗ §4: «Населений пункт» (як у формі Працівника) + авто-велика
                  перша буква. */}
              <Label>Населений пункт *</Label>
              <AddressInput
                field="city"
                country={receiverCountry}
                value={receiverCity}
                onChange={(v) => setReceiverCity(v ? v.charAt(0).toUpperCase() + v.slice(1) : v)}
                required
              />
            </div>
            {/* ТЗ §4: поле «Індекс» після Населеного пункту. */}
            <div>
              <Label>Індекс</Label>
              {/* ТЗ docx 12.10.26: NL-індекс — «1234 AB» (пробіл після цифр, літери великі). */}
              <Input value={recvPostal} onChange={(e) => setReceiverPostalCode(formatPostalCodeInput(e.target.value, recvPostal, receiverCountry))} placeholder={receiverCountry === 'NL' ? '1234 AB' : '00-000'} inputMode={postalInputMode(receiverCountry)} />
            </div>
            {/* ТЗ §b: «Спосіб доставки» = рівно 3 опції як у Працівника:
                Адресна доставка / Пошта / Пункт видачі. «Пункт видачі» — лише
                якщо для країни/міста є точки в Логістиці (інакше ховаємо). */}
            {receiverCountry && (
              <div>
                <Label>Спосіб доставки</Label>
                <Select value={recvMethod} onValueChange={(v) => { setReceiverMethodTouched(true); setReceiverDeliveryMethod(v ?? 'address'); }}>
                  <SelectTrigger><SelectValue>{DELIVERY_METHOD_LABELS[recvMethod]}</SelectValue></SelectTrigger>
                  <SelectContent>
                    {/* ТЗ docx 02.07.26 (D8): заборонені для Країни/НП способи ховаємо. */}
                    {(recvCourierAllowed || recvMethod === 'address') && (
                      <SelectItem value="address">Адресна доставка</SelectItem>
                    )}
                    {(recvPostalAllowed || recvMethod === 'np_warehouse') && (
                      <SelectItem value="np_warehouse">Пошта</SelectItem>
                    )}
                    {((recvHasPoints && recvPickupAllowed) || recvMethod === 'pickup_point') && (
                      <SelectItem value="pickup_point">Пункт видачі</SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </div>
            )}
            {recvMethod === 'np_warehouse' && (
              <div><Label>Номер складу/поштомату *</Label><Input value={receiverNpWarehouse} onChange={(e) => setReceiverNpWarehouse(e.target.value)} placeholder="1" inputMode="numeric" /></div>
            )}
            {recvMethod === 'pickup_point' && (
              <div>
                <Label>Пункт видачі *</Label>
                {recvPointsToShow.length > 0 ? (
                  <div className="space-y-1.5">
                    {recvPointsToShow.map((p) => {
                      const label = p.name || `${p.city}, ${p.address}`;
                      const sel = recvPickupId ? recvPickupId === p.id : recvPickupText === label;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          // ТЗ docx 29.06.26 §2: при виборі пункту його індекс
                          // авто-вставляється в «Індекс» Отримувача; підсвітка по id.
                          onClick={() => {
                            setReceiverPickupPointId(p.id);
                            setReceiverPickupPointText(label);
                            if (p.postalCode) setReceiverPostalCode(p.postalCode);
                          }}
                          className={`w-full text-left border rounded-lg p-2 text-sm transition-all ${sel ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-200' : 'border-gray-200 hover:bg-gray-50'}`}
                        >
                          <div className="font-medium">{label}</div>
                          {p.name && <div className="text-xs text-gray-500">{p.city}, {p.address}</div>}
                          {/* ТЗ docx 29.06.26 §2: години роботи. */}
                          {p.workingDays?.length > 0 && (
                            <div className="text-xs text-gray-500">
                              📅 {formatWorkingDays(p.workingDays)}{p.workingHours ? ` · ${p.workingHours}` : ''}
                            </div>
                          )}
                          {p.postalCode && <div className="text-xs text-gray-400">Індекс: {p.postalCode}</div>}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
                    Для «{receiverCity || 'цього міста'}» немає пунктів видачі. Виберіть інший спосіб.
                  </div>
                )}
              </div>
            )}
            {/* ТЗ §19: «Адресна доставка» = Вулиця / Будинок / Орієнтир (як у Працівника). */}
            {(recvMethod === 'address') && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label>Вулиця{receiverCountry === 'UA' && ' *'}</Label>
                    <AddressInput field="street" country={receiverCountry} value={receiverStreet} onChange={setReceiverStreet} />
                  </div>
                  <div>
                    <Label>Будинок{receiverCountry === 'UA' && ' *'}</Label>
                    <Input value={receiverBuilding} onChange={(e) => setReceiverBuilding(e.target.value)} />
                  </div>
                </div>
                <div>
                  <Label>Орієнтир</Label>
                  <Input value={receiverLandmark} onChange={(e) => setReceiverLandmark(e.target.value)} placeholder="Біля магазину..." />
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {/* Sender — ТЗ §b: після «Отримувач», перед «Як ви передасте». */}
        <Card>
          <CardHeader className="py-3 px-4">
            {/* ТЗ docx 10.12.26 (Різне, п.1): Відправником може бути й інша людина (напр.
                Отримувач у Європі оформлює посилку для Відправника в Україні) — сервер бере
                саме цей номер. За замовчуванням підставлено Ваш номер. */}
            <CardTitle className="text-base text-green-600">Відправник</CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-2">
            <PhoneInput
              label="Телефон"
              required
              value={senderPhone}
              onChange={setSenderPhone}
              defaultCountry={(senderCountry as 'UA' | 'NL' | 'AT' | 'DE') || 'UA'}
            />
            <div className="grid grid-cols-2 gap-2">
              {/* ТЗ docx 27.11.26: прізвище та ім'я — лише українською. */}
              <div><Label>Прізвище *</Label><CapitalizeInput value={senderLastName} onChange={setSenderLastName} required ukrainianOnly /></div>
              <div><Label>Ім&apos;я *</Label><CapitalizeInput value={senderFirstName} onChange={setSenderFirstName} required ukrainianOnly /></div>
            </div>
            <div><Label>По батькові</Label><CapitalizeInput value={senderMiddleName} onChange={setSenderMiddleName} ukrainianOnly /></div>
            <div>
              <Label>Країна</Label>
              <Select value={senderCountry} onValueChange={(v) => setSenderCountry(v ?? 'NL')} disabled={isEdit}>
                <SelectTrigger><SelectValue>{COUNTRY_LABELS[senderCountry]}</SelectValue></SelectTrigger>
                <SelectContent>
                  <SelectItem value="NL">Нідерланди</SelectItem>
                  <SelectItem value="AT">Австрія</SelectItem>
                  <SelectItem value="DE">Німеччина</SelectItem>
                  <SelectItem value="UA">Україна</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Населений пункт *</Label>
              <AddressInput
                field="city"
                country={senderCountry}
                value={senderCity}
                onChange={(v) => setSenderCity(v ? v.charAt(0).toUpperCase() + v.slice(1) : v)}
              />
            </div>
            {/* ТЗ §b: поле «Індекс» після Населеного пункту. Умовні поля
                способу передачі (Вулиця/Будинок/Орієнтир, Номер складу) тепер
                живуть у картці «Як ви передасте» нижче. */}
            <div>
              <Label>Індекс</Label>
              <Input value={senderPostalCode} onChange={(e) => setSenderPostalCode(formatPostalCodeInput(e.target.value, senderPostalCode, senderCountry))} placeholder={senderCountry === 'NL' ? '1234 AB' : '00-000'} inputMode={postalInputMode(senderCountry)} />
            </div>
          </CardContent>
        </Card>

        {/* ТЗ (docx 14.05.26 §b): «Як ви передасте нам посилку?» — остання з
            трьох карток (після «Відправник»). Має бути РОЗГОРНУТА (усі способи
            видно). Умовні поля: Виклик кур'єра → Вулиця/Будинок/Орієнтир;
            Пошта → Номер складу; Пункт збору → перелік для країни/міста. */}
        {/* ТЗ docx 27.11.26: для «Україна → Європа» посилка передається Новою поштою за номером
            ТТН (вікно ТТН угорі форми) — блок вибору способу передачі не показуємо. */}
        {!!direction && !needsTtn && (
          <Card>
            <CardHeader className="py-3 px-4">
              <CardTitle className="text-base">Як Ви передасте нам посилку?</CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-4 pt-0">
              <CollectionBlock
                senderCountry={senderCountry}
                senderCity={senderCity}
                value={{
                  method: (collectionMethod as 'pickup_point' | 'courier_pickup' | 'external_shipping' | 'direct_to_driver' | '') || '',
                  pointId: collectionPointId,
                  date: collectionDate,
                  address: collectionAddress,
                  street: collectionStreet,
                  building: collectionBuilding,
                  landmark: collectionLandmark,
                  warehouseNum: collectionWarehouse,
                  npTtn,
                }}
                onChange={(next) => {
                  setCollectionMethod(next.method);
                  setCollectionPointId(next.pointId);
                  setCollectionDate(next.date);
                  setCollectionAddress(next.address);
                  setCollectionStreet(next.street ?? '');
                  setCollectionBuilding(next.building ?? '');
                  setCollectionLandmark(next.landmark ?? '');
                  setCollectionWarehouse(next.warehouseNum ?? '');
                  setNpTtn(next.npTtn ?? '');
                  // ТЗ docx 29.06.26 §2: при виборі пункту збору його поштовий
                  // код авто-вставляється в «Індекс» Відправника.
                  if (next.method === 'pickup_point' && next.postalCode) {
                    setSenderPostalCode(next.postalCode);
                  }
                  if (next.method === 'courier_pickup' && next.date) {
                    validateCollectionDate(next.date);
                  } else {
                    setCollectionDayWarning('');
                  }
                }}
                clientFacing
                // ТЗ docx 26.10.26: ТТН у цьому блоці — лише при редагуванні (посилку вже відправлено).
                showUaTtn={isEdit}
                // ТЗ docx 10.12.26: пункт збору в місті Відправника — за замовчуванням (нове замовлення).
                autoPickupDefault={!isEdit}
              />
              {collectionDayWarning && (
                <p className="text-xs text-amber-600 mt-2">{collectionDayWarning}</p>
              )}
            </CardContent>
          </Card>
        )}

        {/* Parcel */}
        <Card>
          <CardHeader className="py-3 px-4"><CardTitle className="text-base">Відправлення</CardTitle></CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-2">
            <div>
              <Label>Вид відправлення <FieldHint text="Виберіть тип відправлення з випадаючого списку: Посилки та вантажі, Документи або Шини та диски" /></Label>
              <Select value={shipmentType} onValueChange={(v) => setShipmentType(v ?? 'parcels_cargo')}>
                <SelectTrigger><SelectValue>{SHIPMENT_TYPE_LABELS[shipmentType]}</SelectValue></SelectTrigger>
                <SelectContent>
                  <SelectItem value="parcels_cargo">Посилки та вантажі</SelectItem>
                  <SelectItem value="documents">Документи</SelectItem>
                  <SelectItem value="tires_wheels">Шини та диски</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {shipmentType === 'parcels_cargo' && (
              <div><Label>Опис відправлення <FieldHint text="Опишіть що саме відправляється: побутові речі, продукти харчування, будівельні матеріали тощо" /></Label><Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Побутові речі, продукти..." rows={2} /></div>
            )}
            {/* ТЗ docx 04.10.26 (п.3): «Додати можливість створити нотатку (поле для
                вільного тексту на 150 знаків)». Нотатку бачить і Працівник. */}
            <div>
              <Label>Нотатка <FieldHint text="Будь-яка додаткова інформація для нас: коли зручно зателефонувати, що врахувати тощо" /></Label>
              <Textarea
                value={clientNote}
                onChange={(e) => setClientNote(e.target.value.slice(0, CLIENT_NOTE_MAX))}
                maxLength={CLIENT_NOTE_MAX}
                placeholder="Напр. телефонуйте після 18:00"
                rows={2}
              />
              <div className="text-[11px] text-gray-400 text-right mt-0.5">{clientNote.length}/{CLIENT_NOTE_MAX}</div>
            </div>
            <div>
              <Label>Оголошена вартість ({declaredCurrencyLabel}) * <FieldHint text="Оцініть вартість своєї посилки" /></Label>
              <Input type="number" inputMode="decimal" step="0.01" min="0" value={declaredValue} onChange={(e) => setDeclaredValue(e.target.value)} />
              {/* ТЗ docx 27.11.26 (скріншот «Поки що забрати дане попередження»): попередження
                  «Відповідальність фірми обмежується величиною оголошеної вартості…» (ТЗ 08.10.26)
                  прибрано. Оголошена вартість лишається обов'язковою. */}
            </div>

          </CardContent>
        </Card>

        {/* Places */}
        <Card>
          <CardHeader className="py-3 px-4">
            <div className="flex justify-between items-center">
              {/* ТЗ §E11: вкладка зветься «Параметри відправлення» (однаково
                  для Працівника і Клієнта) та йде після «Відправлення». */}
              <CardTitle className="text-base">Параметри відправлення ({places.length})</CardTitle>
              {/* ТЗ docx 11.10.26 (п.1): «+» і «Додати місце» — внизу, під місцем (див. нижче). */}
            </div>
          </CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-3">
            {places.map((p, i) => (
              <div key={i} className="border rounded p-2 space-y-2">
                <div className="flex justify-between items-center">
                  {/* ТЗ docx 23.12.26 (п.4): одразу видно, котре місце зі скількох. */}
                  <span className="text-sm font-medium">Місце {i + 1}/{places.length}</span>
                  {places.length > 1 && <Button type="button" variant="ghost" size="sm" onClick={() => removePlace(i)} className="text-red-500">&times;</Button>}
                </div>
                {/* ТЗ docx 23.12.26 (п.4): «чітко видимий», шрифт трохи більший, але не перебиває вагу/розміри. */}
                <p className="text-[13px] font-bold text-gray-900 leading-snug">{PLACE_MARKING_TEXT}</p>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  <div><Label className="text-xs">Вага (кг)</Label><Input type="number" inputMode="decimal" step="0.01" value={p.weight} onChange={(e) => updatePlace(i, 'weight', e.target.value)} /></div>
                  <div><Label className="text-xs">Довжина (см)</Label><Input type="number" inputMode="decimal" value={p.length} onChange={(e) => updatePlace(i, 'length', e.target.value)} /></div>
                  <div><Label className="text-xs">Ширина (см)</Label><Input type="number" inputMode="decimal" value={p.width} onChange={(e) => updatePlace(i, 'width', e.target.value)} /></div>
                  <div><Label className="text-xs">Висота (см)</Label><Input type="number" inputMode="decimal" value={p.height} onChange={(e) => updatePlace(i, 'height', e.target.value)} /></div>
                </div>
                {/* ТЗ docx 02.07.26 (D6): поле «об'єм» у Клієнта прибрано — лише Д/Ш/В. */}
                {volWeight(p) > 0 && <div className="text-xs text-gray-500">Об&apos;ємна вага: {volWeight(p)} кг</div>}
              </div>
            ))}
            {/* ТЗ docx 11.10.26 (п.1): «+ Додати місце» — під останнім місцем (як у Працівника). */}
            <Button type="button" variant="outline" size="sm" onClick={addPlace} disabled={places.length >= 10} className="w-full">
              + Додати місце
            </Button>
            {/* ТЗ docx 02.07.26 (D7): Фактична / Об'ємна / Розрахункова вага. */}
            <div className="text-sm space-y-0.5 border-t pt-2 mt-1">
              <div className="flex justify-between"><span className="text-gray-500">Фактична вага</span><span>{formatWeight(totalWeight)}</span></div>
              {totalVolWeight > 0 && (
                <div className="flex justify-between"><span className="text-gray-500">Об&apos;ємна вага</span><span>{formatWeight(totalVolWeight)}</span></div>
              )}
              {billableWeight !== null && (
                <div className="flex justify-between font-medium"><span>Розрахункова вага</span><span>{formatWeight(billableWeight)}</span></div>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Payment */}
        <Card>
          <CardHeader className="py-3 px-4"><CardTitle className="text-base">Оплата</CardTitle></CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-2">
            <Select value={payer} onValueChange={(v) => setPayerChoice(v ?? null)}>
              <SelectTrigger><SelectValue>{PAYER_LABELS[payer]}</SelectValue></SelectTrigger>
              <SelectContent>
                <SelectItem value="sender">Відправник</SelectItem>
                <SelectItem value="receiver">Отримувач</SelectItem>
              </SelectContent>
            </Select>
            <Select value={paymentMethod} onValueChange={(v) => { setPaymentMethod(v ?? 'cash'); if (v === 'cashless') setPaymentInUkraine(true); }}>
              <SelectTrigger><SelectValue>{PAYMENT_METHOD_LABELS[paymentMethod]}</SelectValue></SelectTrigger>
              <SelectContent>
                <SelectItem value="cash">Готівка</SelectItem>
                <SelectItem value="cashless">Безготівка</SelectItem>
              </SelectContent>
            </Select>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={paymentInUkraine} onCheckedChange={(c) => { setPaymentInUkraine(c === true); if (c) setPaymentMethod('cashless'); else setPaymentMethod('cash'); }} />
              Оплата в Україні
            </label>
          </CardContent>
        </Card>

        {/* ТЗ docx 21.09.26 (п.5): «Клієнт повинен бачити ВАРТІСТЬ, яку він
            повинен сплатити за послугу» — блок стоїть після «Оплати», щоб
            клієнт погодився з сумою і лише тоді тиснув «Створити замовлення».
            Компонент — той самий, що у Працівника і в готовій посилці, тож
            сума збігається з тією, яку буде виставлено. */}
        {!!direction && totalWeight > 0 && (
          <Card>
            <CardHeader className="py-3 px-4"><CardTitle className="text-base">Вартість</CardTitle></CardHeader>
            <CardContent className="px-4 pb-4 pt-0">
              <CostCalculator
                direction={direction}
                senderCountry={senderCountry || null}
                receiverCountry={receiverCountry || null}
                actualWeight={totalWeight}
                volumetricWeight={totalVolWeight}
                declaredValue={Number(declaredValue) || 0}
                declaredValueCurrency={declaredCurrency}
                insurance={insurance}
                insuranceDeclined={insuranceDeclined}
                needsPackaging={canPackaging && needsPackaging}
                isDoorstepDelivery={canDoorstep && doorstepDelivery}
                // ТЗ docx 21.09.26 (п.3): вартість рахується згідно ВИБРАНОЇ
                // клієнтом опції доставки Отримувача.
                isAddressDelivery={recvMethod === 'address'}
                isPickupPoint={isPickupPointPricing({ direction, collectionMethod, receiverDeliveryMethod: recvMethod })}
                isCourierPickup={direction === 'eu_to_ua' && collectionMethod === 'courier_pickup'}
                receiverCity={receiverCity || null}
                clientFacing
                onInsuranceAutoApplied={handleInsuranceAuto}
                onInsuranceThreshold={setInsuranceThresholdEur}
              />
            </CardContent>
          </Card>
        )}

        {/* ТЗ docx 04.10.26: рейсу до вибраної країни немає — попереджаємо до
            створення (замовлення створити все одно можна; рейс прив'яжеться, щойно
            його заведуть). */}
        {noTripForCountry && (
          <div className="bg-orange-50 border border-orange-200 rounded-lg p-3 text-sm text-orange-800">
            ⚠️ {NO_TRIP_MESSAGE.replace(OPERATOR_PHONE, '')}
            <a href={`tel:${OPERATOR_PHONE}`} className="font-semibold underline">{OPERATOR_PHONE}</a>
          </div>
        )}

        {/* Перевірка 15.09.26: помилка стояла внизу довгої форми поза екраном —
            клієнт її не бачив. Тепер при появі помилки прокручуємо до неї. */}
        {error && <div ref={errorRef} className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700 scroll-mt-28">{error}</div>}

        {/* ТЗ docx 11.10.26 (Створення посилки — загальна зміна): послуги об'єднано під
            назвою «Додаткові послуги» і перенесено вниз — безпосередньо перед кнопкою
            «Створити відправлення». */}
        <Card>
          <CardHeader className="py-3 px-4"><CardTitle className="text-base">Додаткові послуги</CardTitle></CardHeader>
          <CardContent className="px-4 pb-4 pt-0">
            {/* Додаткові послуги — кожна вмикається чекбоксом, % і суми
                визначаються тарифом для напрямку. Тексти підказок — per ТЗ §E10. */}
            <div className="space-y-2">
              {/* ТЗ docx 08.10.26: понад поріг з Тарифів (20 €) страхування вмикається
                  автоматично; ТЗ docx 23.12.26 (п.3): але галочку можна зняти. */}
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={insuranceOn}
                  onCheckedChange={(c) => handleInsuranceToggle(c === true)}
                />
                Страхування <FieldHint text="У разі загибелі посилки відшкодовується лише сума страхування. Відмітьте чекбокс, якщо бажаєте застрахувати посилку згідно оголошеної вартості" />
              </label>
              {insuranceAuto && insuranceOn && (
                <p className="text-xs text-gray-500 pl-6">
                  Увімкнено, бо оголошена вартість понад {insuranceThresholdEur} €. Якщо страхування не потрібне — зніміть галочку.
                </p>
              )}
              {canPackaging && (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={needsPackaging} onCheckedChange={(c) => setNeedsPackaging(c === true)} />
                  Пакування <FieldHint text="Відмітьте, якщо пакунок не є у коробці" />
                </label>
              )}
              {/* ТЗ docx 01.07.26: «Доставка до порога будинку» — під Пакуванням.
                  ТЗ docx 02.07.26 (D4): лише Європа→Україна + Адресна доставка. */}
              {canDoorstep && (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={doorstepDelivery} onCheckedChange={(c) => setDoorstepDelivery(c === true)} />
                  Доставка до порога будинку <FieldHint text="До вартості додається фіксована сума з Тарифів для цього напрямку." />
                </label>
              )}
              {/* Per ТЗ §E10: «Поле "Пакет" при заповненні Клієнтом
                  відсутнє». Опція з'являється лише коли посилку оформлює
                  Працівник. Тому в клієнтському порталі чекбокс «Пакет»
                  не рендеримо взагалі. */}
            </div>
          </CardContent>
        </Card>

        {/* ТЗ docx 27.11.26 (Україна → Європа): без номера ТТН «Створити відправлення» не
            натискається — замовлення зберігається чернеткою («Мої чернетки»). */}
        {needsTtn && !ttnValid && !isEdit && (
          <p className="text-sm text-orange-800 bg-orange-50 border border-orange-200 rounded px-3 py-2">
            Щоб створити відправлення, введіть номер ТТН угорі форми. Поки номера немає — збережіть чернетку.
          </p>
        )}
        <Button type="submit" className="w-full h-12 text-base" disabled={saving || (needsTtn && !ttnValid && !isEdit)}>
          {/* ТЗ docx 11.10.26: кнопка зветься «Створити відправлення» (як у Працівника). */}
          {isEdit
            ? (saving ? 'Збереження...' : 'Зберегти зміни')
            : (saving ? 'Створення...' : 'Створити відправлення')}
        </Button>
        {needsTtn && !isEdit && (
          <Button type="button" variant="outline" className="w-full h-11" onClick={saveDraft} disabled={draftSaving || saving}>
            {draftSaving ? 'Збереження…' : draftId ? 'Зберегти зміни в чернетці' : 'Зберегти в чернетки'}
          </Button>
        )}
        {isEdit && (
          <Link href={`/my-orders/${editId}`} className="block">
            <Button type="button" variant="outline" className="w-full">Скасувати</Button>
          </Link>
        )}

        <p className="text-xs text-gray-400 text-center">
          {isEdit
            ? 'Змінювати замовлення можна, поки його не прийнято до перевезення.'
            : <>Після створення замовлення кур&apos;єр перевірить Ваші дані та підтвердить відправлення.</>}
        </p>
        </>)}
      </form>
    </div>
  );
}
