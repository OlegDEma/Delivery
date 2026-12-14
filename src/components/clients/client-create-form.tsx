'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CapitalizeInput } from '@/components/shared/capitalize-input';
import { AddressInput } from '@/components/parcels/address-input';
import { PhoneInput } from '@/components/shared/phone-input';
import { FieldHint } from '@/components/shared/field-hint';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { COUNTRY_LABELS, type CountryCode } from '@/lib/constants/countries';
import { isCourierAllowed, isPostalAllowed } from '@/lib/utils/logistics-availability';
import { transliterateCity, normalizeCityForMatch } from '@/lib/utils/transliterate';
import { formatWorkingDays, type Weekday } from '@/lib/constants/collection';
import { withCountryCode, detectCountryByPhone } from '@/lib/utils/phone';
import { formatPostalCodeInput, postalInputMode } from '@/lib/utils/postal-code';
import { handleFlowEnter, focusNextFlowLater } from '@/lib/ui/focus-flow';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/lib/hooks/use-auth';
import { ClientServiceNote } from '@/components/clients/client-service-note';

/**
 * ТЗ (docx 14.05.26 §a): при «Виклик кур'єра» у формі Відправника оператор
 * відповідає «Це буде єдина посилка?». Відповідь — per-посилка (впливає на
 * мінімальний тариф), тож повертаємо її окремим meta-аргументом разом із
 * клієнтом, а батьківська форма /parcels/new кладе її у collection-стан.
 */
export interface ClientCreateMeta {
  isMultiParcelPickup?: boolean | null;
  /**
   * ТЗ docx 29.06.26 §1: обраний пункт збору/видачі — щоб у підсумку
   * Відправника показати КОНКРЕТНУ адресу пункту, а не лише фразу «Пункт збору».
   */
  pickupPoint?: {
    id: string;
    name: string | null;
    city: string;
    address: string;
    postalCode: string | null;
    workingHours: string | null;
    workingDays: Weekday[];
  } | null;
}

interface ClientCreateFormProps {
  onSuccess: (client: {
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
  }, meta?: ClientCreateMeta) => void;
  onCancel?: () => void;
  initialPhone?: string;
  /** Direction of the parcel — drives default country and phone code. */
  direction?: 'eu_to_ua' | 'ua_to_eu';
  /** Whether this client will be sender or receiver — affects default country. */
  role?: 'sender' | 'receiver';
  /** Default country preselected (overrides direction-based default). */
  defaultCountry?: CountryCode;
  /**
   * If present, the form opens in EDIT mode for an existing client (per ТЗ:
   * «При знаходженні потрібного Клієнта в пошуку, всі його дані відкриваються
   * у тій самій формі ... заповнена даними Клієнта, взятими з останньої
   * відправки. Якщо всі дані незмінні, Працівник має підтвердити актуальність
   * даних (кнопка "Зберегти")»). Submit PATCHes the existing client+address
   * instead of creating a new one.
   */
  initialData?: {
    id: string;
    phone: string;
    firstName: string;
    lastName: string;
    middleName: string | null;
    country: string | null;
    /** ТЗ docx 27.11.26 / 05.12.26: службова примітка (лише для Працівників). */
    notes?: string | null;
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
  };
  /**
   * ТЗ docx 21.08.26: дані ручної адреси, введеної у Маршрутному листі —
   * переносяться у форму при створенні посилки кнопкою «Створити посилку».
   * Це НЕ режим редагування (клієнта ще немає) — лише початкові значення.
   */
  prefillAddress?: {
    firstName?: string;
    lastName?: string;
    /** ТЗ docx 04.11.26 (п.6): по батькові — з даних Нової пошти. */
    middleName?: string;
    country?: string;
    city?: string;
    street?: string;
    building?: string;
    postalCode?: string;
    /** ТЗ docx 04.11.26 (п.6): посилка прийшла Новою поштою → спосіб «Пошта» + номер відділення. */
    deliveryMethod?: 'address' | 'np_warehouse' | 'pickup_point';
    npWarehouseNum?: string;
  };
  /** ТЗ docx 04.11.26 (п.1): форма — щоб діалог поставив курсор у перше віконце алгоритму. */
  formRef?: React.Ref<HTMLFormElement>;
  /**
   * ТЗ docx 04.11.26 (п.6): дані вже заповнено (з Нової пошти) — «Працівник повинен лише
   * зберегти ці дані», тож курсор одразу на «Зберегти».
   */
  startAtSave?: boolean;
}

function getDefaultCountry(
  direction: 'eu_to_ua' | 'ua_to_eu' | undefined,
  role: 'sender' | 'receiver' | undefined,
  override: CountryCode | undefined,
): CountryCode {
  if (override) return override;
  if (!direction || !role) return 'UA';
  // Per ТЗ: ua_to_eu uses «та країна, що була вибрана Працівником раніше» —
  // remember last selected EU country in localStorage.
  const lastEU = (typeof window !== 'undefined'
    && (localStorage.getItem('parcel:lastEuCountry') as CountryCode | null))
    || 'NL';
  if (direction === 'eu_to_ua') return role === 'receiver' ? 'UA' : lastEU;
  return role === 'sender' ? 'UA' : lastEU;
}

export function ClientCreateForm({
  onSuccess,
  onCancel,
  initialPhone,
  direction,
  role,
  defaultCountry,
  initialData,
  prefillAddress,
  formRef,
  startAtSave = false,
}: ClientCreateFormProps) {
  const isEditMode = !!initialData;
  // ТЗ docx 21.08.26: країна з ручної адреси МЛ має пріоритет над дефолтом за напрямком.
  // ТЗ docx 09.10.26: у режимі редагування без адреси «потрібного боку» (ClientSearch
  // відфільтрував адреси іншої країни) — стартуємо з країни за напрямком, щоб нова
  // адреса не отримала країну протилежного боку.
  // ТЗ docx 18.11.26 («код країни відображається довільно»): новий клієнт з номером, набраним
  // з кодом країни («436641234567» / «+43…»), — країна адреси за кодом номера, якщо це країна
  // європейського боку напрямку (а не остання вибрана Працівником).
  const euSide = (direction === 'eu_to_ua' && role === 'sender') || (direction === 'ua_to_eu' && role === 'receiver');
  const phoneCountry = !initialData && euSide && !defaultCountry
    ? detectCountryByPhone(withCountryCode(initialPhone || '', null))
    : null;
  const initialCountry: CountryCode = (initialData?.addresses[0]?.country as CountryCode)
    || (initialData && initialData.addresses.length === 0 && direction && role
        ? getDefaultCountry(direction, role, defaultCountry)
        : null)
    || (initialData?.country as CountryCode)
    || (prefillAddress?.country as CountryCode)
    || (phoneCountry && phoneCountry !== 'UA' ? phoneCountry as CountryCode : null)
    || getDefaultCountry(direction, role, defaultCountry);
  // For eu_to_ua + receiver — country is locked to UA per ТЗ.
  const countryLocked = direction === 'eu_to_ua' && role === 'receiver';
  const initialAddr = initialData?.addresses[0] as
    (NonNullable<typeof initialData>['addresses'][number] & { pickupPointText?: string | null })
    | undefined;

  // ТЗ docx 12.10.26 («чому деякі телефони без коду країни?»): цифри з поля пошуку
  // («647863741») раніше потрапляли в стан як є — селектор показував 🇳🇱 +31, а в базу
  // йшов номер без коду. Тепер одразу доповнюємо кодом країни, яку показує селектор.
  const [phone, setPhone] = useState(() => withCountryCode(initialData?.phone || initialPhone || '', initialCountry));
  const [firstName, setFirstName] = useState(initialData?.firstName || prefillAddress?.firstName || '');
  const [lastName, setLastName] = useState(initialData?.lastName || prefillAddress?.lastName || '');
  const [middleName, setMiddleName] = useState(initialData?.middleName || prefillAddress?.middleName || '');
  // ТЗ docx 05.12.26: «Поле “Службова примітка” повинно бути присутнє зразу у формі створення
  // Нового Клієнта. Десь з самого початку. Напис “Службова примітка” має бути у відповідному полі
  // і замінятися введеною інформацією» (підказка в полі, без окремої назви). Вводить/змінює лише
  // Суперадмін (ТЗ 27.11.26), іншим Працівникам примітка лише показується.
  const { role: userRole } = useAuth();
  const canEditNote = userRole === 'super_admin';
  // Редагування: примітку змінюємо лише коли її поточне значення відоме (initialData.notes
  // передано, хай і null). Інакше порожнє поле при збереженні стерло б наявну примітку.
  const notesKnown = !initialData || initialData.notes !== undefined;
  const [notes, setNotes] = useState(initialData?.notes ?? '');
  const [country, setCountry] = useState<CountryCode>(initialCountry);
  const [deliveryMethodState, setDeliveryMethod] = useState<'address' | 'np_warehouse' | 'pickup_point'>(
    (initialAddr?.deliveryMethod as 'address' | 'np_warehouse' | 'pickup_point') || prefillAddress?.deliveryMethod || 'address'
  );
  // ТЗ docx 03.11.26 (п.1): чи Працівник сам обрав спосіб (тоді не підміняємо його дефолтом).
  const [methodTouched, setMethodTouched] = useState(false);
  // ТЗ docx 04.11.26 (п.1): тригери списків — від них курсор іде далі після вибору.
  const countryTriggerRef = useRef<HTMLButtonElement>(null);
  const methodTriggerRef = useRef<HTMLButtonElement>(null);
  const [postalCode, setPostalCode] = useState(initialAddr?.postalCode || prefillAddress?.postalCode || '');
  const [city, setCity] = useState(initialAddr?.city || prefillAddress?.city || '');
  const [street, setStreet] = useState(initialAddr?.street || prefillAddress?.street || '');
  const [building, setBuilding] = useState(initialAddr?.building || prefillAddress?.building || '');
  const [landmark, setLandmark] = useState(initialAddr?.landmark || '');
  const [npWarehouseNum, setNpWarehouseNum] = useState(initialAddr?.npWarehouseNum || prefillAddress?.npWarehouseNum || '');
  const [pickupPointText, setPickupPointText] = useState(initialAddr?.pickupPointText || '');
  // ТЗ §a: «Це буде єдина посилка?» — лише для Відправника при «Виклик
  // кур'єра» (deliveryMethod='address'). null = ще не відповіли.
  const [isMultiParcelPickup, setIsMultiParcelPickup] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // ТЗ (docx 13.06.26 §4/§5): «Пункт видачі/збору» — це вибір зі СПИСКУ
  // реальних точок з розділу Логістика для країни/міста, а не вільний текст.
  // Якщо для країни/міста точок немає — опція ховається.
  const [points, setPoints] = useState<{ id: string; name: string | null; country: string; city: string; address: string; postalCode: string | null; workingHours: string | null; workingDays: Weekday[] }[]>([]);
  const [selectedPointId, setSelectedPointId] = useState<string>('');
  // ТЗ (docx 14.05.26 §a): доступність «Виклик кур'єра»/«Пошта» для Відправника
  // визначається Логістикою (ServiceCity), а не хардкодом.
  const [serviceCities, setServiceCities] = useState<{ country: string; city: string; acceptsCourierPickup: boolean; acceptsPostal: boolean; target?: 'sender' | 'receiver' | 'both'; exceptions?: string[] }[]>([]);
  // ТЗ docx 18.11.26 («мають бути відображені Усі дані знайденого Клієнта»): довідники
  // завантажено — до цього автокорекція способу доставки не діє (інакше збережений «Пункт
  // видачі» знайденого клієнта перемикався на «Адресну доставку», поки пункти ще вантажились).
  const [pointsCountry, setPointsCountry] = useState<string | null>(null);
  const [citiesLoaded, setCitiesLoaded] = useState(false);

  useEffect(() => {
    if (!country) { setPoints([]); return; }
    let cancelled = false;
    fetch(`/api/collection-points?country=${encodeURIComponent(country)}`)
      .then(r => (r.ok ? r.json() : []))
      .then((list: { id: string; name: string | null; country: string; city: string; address: string; postalCode: string | null; workingHours: string | null; workingDays: Weekday[] }[]) => {
        if (!cancelled) { setPoints(Array.isArray(list) ? list : []); setPointsCountry(country); }
      })
      .catch(() => { if (!cancelled) { setPoints([]); setPointsCountry(country); } });
    return () => { cancelled = true; };
  }, [country]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/service-cities')
      .then(r => (r.ok ? r.json() : []))
      .then((list: { country: string; city: string; acceptsCourierPickup: boolean; acceptsPostal: boolean; target?: 'sender' | 'receiver' | 'both'; exceptions?: string[] }[]) => {
        if (!cancelled) { setServiceCities(Array.isArray(list) ? list : []); setCitiesLoaded(true); }
      })
      .catch(() => { if (!cancelled) { setServiceCities([]); setCitiesLoaded(true); } });
    return () => { cancelled = true; };
  }, []);

  // ТЗ (docx 14.05.26 §a): Пункти збору/видачі — САМЕ для вибраного
  // населеного пункту, без fallback на всю країну. Приклад: Венло (Venlo) —
  // у NL є точка в Amsterdam, але не у Венло, тож опція «Пункт збору» для
  // Венло НЕДОСТУПНА (список порожній → опцію ховаємо).
  // ТЗ docx 29.06.26 §3: для EU-країн порівнюємо за латинізованою назвою —
  // «Відень» (кирилицею) має співпасти з Логістикою, де записано «Wien».
  const cityMatch = transliterateCity(city, country);
  const cityNorm = normalizeCityForMatch(city, country);
  const cityPoints = cityNorm ? points.filter(p => p.city.trim().toLowerCase() === cityNorm) : [];
  const pointsToShow = cityPoints;
  const hasAnyPoints = cityPoints.length > 0;

  // ТЗ docx 03.11.26 (Створення посилки Працівником, п.1): «При виборі Способу доставки
  // завжди по замовчуванню вибирати Пункт видачі — якщо у вибраному населеному пункті такий
  // існує. У Відні Пункт видачі — по замовчуванню відмічати перший». Стосується Отримувача
  // з НОВОЮ адресою (у знайденого клієнта лишається спосіб його останньої відправки) і лише
  // поки Працівник сам не обрав інший спосіб. Похідне значення (не ефект) — спрацьовує і
  // тоді, коли пункти країни довантажились уже після введення міста.
  //
  // ТЗ docx 27.11.26: «При заповненні даних Відправника, якщо в його місті є пункт збору та
  // видачі — по замовчуванню обирати його як Спосіб відправки… Взагалі, абсолютно всюди де є
  // пункт збору — по замовчуванню пропонувати його — при будь яких напрямках та будь яких ролях
  // Клієнтів». Тепер — і для Відправника («Пункт збору» замість «Виклик кур'єра»), і для
  // знайденого клієнта (його попередній спосіб лишається в списку — один дотик).
  const pickupByDefault = !methodTouched && hasAnyPoints;
  const deliveryMethod: 'address' | 'np_warehouse' | 'pickup_point' = pickupByDefault ? 'pickup_point' : deliveryMethodState;
  const pointLabel = (pt: { name: string | null; city: string; address: string }) => pt.name || `${pt.city}, ${pt.address}`;
  // Перший пункт відмічено, поки Працівник не клікнув інший (і поки немає збереженого).
  const defaultPoint = deliveryMethod === 'pickup_point' && !selectedPointId && !pickupPointText
    ? cityPoints[0] ?? null
    : null;
  const effectivePointId = selectedPointId || defaultPoint?.id || '';
  const effectivePickupText = pickupPointText || (defaultPoint ? pointLabel(defaultPoint) : '');
  const effectivePostalCode = postalCode || defaultPoint?.postalCode || '';

  // ТЗ docx 05.12.26 (п.2): «При введенні коду країни у номері телефону у формі Відправника
  // автоматично повинна відображатись така ж країна у відповідному полі» (+43 → Австрія,
  // +31 → Нідерланди, +49 → Німеччина). Код, якого немає серед наших країн, країну не міняє.
  function handlePhoneChange(next: string) {
    setPhone(next);
    // Лише для сторони в Європі (Відправник Європа → Україна, Отримувач Україна → Європа) і лише
    // європейська країна: українці в Європі часто мають номер +380 — їхня країна лишається
    // європейською (те саме правило, що й для початкової країни вище, ТЗ 18.11.26).
    if (!euSide || countryLocked) return;
    const byPhone = detectCountryByPhone(next) as CountryCode | null;
    // Лише коли змінився сам код країни в номері (вибрали інший прапорець / ввели «+43»), а не
    // на кожну цифру: країну, яку Працівник обрав вручну, наступна правка номера не перебиває.
    const prevByPhone = detectCountryByPhone(phone);
    if (byPhone && byPhone !== prevByPhone && byPhone !== 'UA' && byPhone !== country && byPhone in COUNTRY_LABELS) {
      setCountry(byPhone);
      if (typeof window !== 'undefined') localStorage.setItem('parcel:lastEuCountry', byPhone);
    }
  }

  // Чи показувати питання про кількість посилок: відправник + «Виклик
  // кур'єра» (для нього address = виклик кур'єра, а не адресна доставка).
  const showMultiParcelQuestion = role === 'sender' && deliveryMethod === 'address';

  // ТЗ docx 29.06.26: обмеження можна задати ОКРЕМО для Відправника й Отримувача.
  // Тож і для отримувача консультуємо Логістику (default — доступно), а сторона
  // визначається роллю (Австрія: отримувач=пошта дозволено, відправник=ні).
  const side: 'sender' | 'receiver' = role === 'sender' ? 'sender' : 'receiver';
  const courierAvailable = isCourierAllowed(serviceCities, country, cityMatch, side);
  const postalAvailable = isPostalAllowed(serviceCities, country, cityMatch, side);

  // Авто-корекція способу: якщо поточний спосіб став недоступним у Логістиці
  // (зміна міста/країни/сторони), перемикаємось на перший доступний — щоб
  // спосіб не «залипав» у недоступному місті. ТЗ docx 29.06.26 — стосується і
  // Відправника, і Отримувача (обмеження тепер по стороні).
  const refsLoaded = citiesLoaded && pointsCountry === country;
  useEffect(() => {
    if (!refsLoaded) return;
    const avail = ([
      courierAvailable ? 'address' : null,
      postalAvailable ? 'np_warehouse' : null,
      hasAnyPoints ? 'pickup_point' : null,
    ].filter(Boolean)) as ('address' | 'np_warehouse' | 'pickup_point')[];
    if (avail.length > 0 && !avail.includes(deliveryMethod)) {
      setDeliveryMethod(avail[0]);
    }
  }, [role, courierAvailable, postalAvailable, hasAnyPoints, deliveryMethod, refsLoaded]);

  // Чи є для Відправника хоч один доступний спосіб (інакше місто не
  // обслуговується — треба додати його в Логістику).
  const senderHasNoMethod = role === 'sender' && !courierAvailable && !postalAvailable && !hasAnyPoints;

  // ТЗ (docx 13.06.26): «Назва міста автоматично починається з великої
  // букви». Капіталізуємо лише першу літеру, решту лишаємо як ввели (щоб не
  // ламати назви типу "San Marino"). Працює і для ручного вводу, і для
  // вибору з автокомпліту.
  const capCity = (v: string) => (v ? v.charAt(0).toUpperCase() + v.slice(1) : v);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSaving(true);

    // Per ТЗ (Client section): «Вулиця, номер дому, або номер складу Нової
    // пошти важливі лише для Отримувачів в Україні. Для Отримувачів у Європі
    // обов'язковими є: телефон, прізвище, ім'я, країна, населений пункт.»
    // Worker section: «Вулиця і Номер будинку ... для Отримувача обов'язкові,
    // для Відправника — ні». Combine both: strict only for receiver+UA.
    const strict = role === 'receiver' && country === 'UA';

    if (!city.trim()) {
      setError('Вкажіть населений пункт');
      setSaving(false);
      return;
    }

    if (deliveryMethod === 'np_warehouse') {
      if (strict && !npWarehouseNum.trim()) {
        setError('Для відділення в Україні вкажіть номер складу/поштомату');
        setSaving(false);
        return;
      }
    } else if (deliveryMethod === 'pickup_point') {
      // Pickup point text — обов'язкове в усіх випадках бо без нього метод
      // не має сенсу.
      if (!effectivePickupText.trim()) {
        setError('Вкажіть опис пункту збору');
        setSaving(false);
        return;
      }
    } else {
      if (strict && (!street.trim() || !building.trim())) {
        setError('Для отримувача в Україні вулиця та будинок обов\'язкові');
        setSaving(false);
        return;
      }
    }

    // ТЗ §a: «Вибір одного з чекбоксів обов'язковий» — при «Виклик кур'єра».
    if (showMultiParcelQuestion && isMultiParcelPickup === null) {
      setError('Оберіть «Одна посилка» або «Дві або більше посилок на різні адреси»');
      setSaving(false);
      return;
    }

    // Meta: відповідь про кількість посилок + обраний пункт збору/видачі
    // (ТЗ docx 29.06.26 §1 — щоб у підсумку показати адресу пункту).
    const selectedPoint = deliveryMethod === 'pickup_point'
      ? (points.find(p => p.id === effectivePointId) ?? null)
      : null;
    const meta: ClientCreateMeta | undefined =
      (showMultiParcelQuestion || selectedPoint)
        ? {
            isMultiParcelPickup: showMultiParcelQuestion ? isMultiParcelPickup : undefined,
            pickupPoint: selectedPoint
              ? {
                  id: selectedPoint.id,
                  name: selectedPoint.name,
                  city: selectedPoint.city,
                  address: selectedPoint.address,
                  postalCode: selectedPoint.postalCode,
                  workingHours: selectedPoint.workingHours,
                  workingDays: selectedPoint.workingDays,
                }
              : null,
          }
        : undefined;

    try {
      const baseAddress = {
        country,
        city,
        deliveryMethod,
        postalCode: effectivePostalCode.trim() || undefined,
      };
      const address =
        deliveryMethod === 'np_warehouse'
          ? { ...baseAddress, npWarehouseNum: npWarehouseNum || undefined }
          : deliveryMethod === 'pickup_point'
            ? { ...baseAddress, pickupPointText: effectivePickupText || undefined }
            : {
                ...baseAddress,
                street: street || undefined,
                building: building || undefined,
                landmark: landmark || undefined,
              };

      if (isEditMode && initialData) {
        // Per ТЗ: confirm/update existing client + their last-used address.
        // If nothing changed, this is just an idempotent confirm.
        const phoneChanged = phone !== initialData.phone;
        const nameChanged = firstName !== initialData.firstName
          || lastName !== initialData.lastName
          || (middleName || null) !== (initialData.middleName || null);
        // ТЗ docx 21.07.26 (п.1): країну існуючого клієнта теж можна змінити
        // (напр. UA→NL для Відправника). Раніше зміна країни губилась — оновлення
        // клієнта не спрацьовувало, а payload адреси не ніс country. Тепер
        // синхронізуємо і Client.country, і ClientAddress.country (саме адресну
        // країну читає підсумок). initialCountry = адреса.country || client.country.
        const countryChanged = country !== initialCountry;

        // ТЗ docx 15.07.26 (п.1): «допустимі будь-які комбінації, зберегти має
        // бути можливо». Телефон @unique (портал шукає клієнта по ньому), тож
        // не мутуємо чужий номер. Якщо оператор ввів номер, що вже належить
        // ІНШОМУ запису (типово — дублікат тієї ж особи) — не блокуємо, а
        // прив'язуємо посилку до власника номера (targetId) і вішаємо на нього
        // введену адресу. resolvedToOwner → адресу додаємо (не оновлюємо стару).
        let targetId = initialData.id;
        let resolvedToOwner = false;
        let createdSeparate = false;

        // ТЗ docx 05.12.26: службову примітку можна ввести/змінити і тут (лише Суперадмін).
        const notesChanged = canEditNote && notesKnown && notes.trim() !== (initialData.notes ?? '').trim();

        if (phoneChanged || nameChanged || countryChanged || notesChanged) {
          const r = await fetch(`/api/clients/${initialData.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'update',
              ...(phoneChanged ? { phone } : {}),
              // ТЗ docx 10.12.26: при зміні номера — і ПІБ (для окремої картки, див. keepRegisteredPhone).
              ...(nameChanged || (phoneChanged && role) ? { firstName, lastName, middleName: middleName || null } : {}),
              // ТЗ docx 21.07.26 (п.1): синхронізуємо Client.country при зміні.
              ...(countryChanged ? { country } : {}),
              ...(notesChanged ? { notes: notes.trim() } : {}),
              // ТЗ docx 10.12.26 (Різне, п.1): у формі сторони посилки номер картки
              // зареєстрованого користувача не перезаписуємо — сервер дасть окрему картку.
              ...(phoneChanged && role ? { keepRegisteredPhone: true } : {}),
            }),
          });
          if (!r.ok) {
            const d = await r.json().catch(() => ({}));
            if (r.status === 409 && d.conflictClientId) {
              targetId = d.conflictClientId as string;
              resolvedToOwner = true;
              createdSeparate = d.createdSeparate === true;
            } else {
              throw new Error(d.error || 'Помилка оновлення клієнта');
            }
          }
        }

        // Адреса: якщо лишились на початковому клієнті й у нього була адреса —
        // оновлюємо ту саму (щоб «останні дані» перезаписали попередні). Якщо
        // перескочили на власника номера (resolvedToOwner) або адреси не було —
        // додаємо введену адресу як нову.
        // ТЗ docx 26.07.26 (п.1): API може повернути НОВИЙ запис адреси (коли
        // стару вже використовує заморожена посилка) — запам'ятовуємо його id,
        // щоб нова посилка прив'язалась саме до нього.
        let savedAddressId: string | null = null;
        const addressBody = {
          // ТЗ docx 21.07.26 (п.1): зберігаємо змінену країну в адресу —
          // саме ClientAddress.country читає підсумок («Країна: …»).
          country,
          deliveryMethod,
          postalCode: effectivePostalCode.trim() || null,
          city,
          street: street || null,
          building: building || null,
          landmark: landmark || null,
          npWarehouseNum: deliveryMethod === 'np_warehouse' ? (npWarehouseNum || null) : null,
          pickupPointText: deliveryMethod === 'pickup_point' ? (effectivePickupText || null) : null,
        };
        if (!resolvedToOwner && initialAddr?.id) {
          const r = await fetch(`/api/clients/${targetId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'updateAddress', addressId: initialAddr.id, address: addressBody }),
          });
          if (!r.ok) {
            const d = await r.json().catch(() => ({}));
            throw new Error(d.error || 'Помилка оновлення адреси');
          }
          const saved = await r.json().catch(() => null);
          savedAddressId = saved?.id ?? initialAddr.id;
        } else {
          const r = await fetch(`/api/clients/${targetId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'addAddress', address: addressBody }),
          });
          if (!r.ok) {
            const d = await r.json().catch(() => ({}));
            throw new Error(d.error || 'Помилка збереження адреси');
          }
          const saved = await r.json().catch(() => null);
          savedAddressId = saved?.id ?? null;
        }

        // Re-fetch the (possibly resolved) client so caller has fresh data.
        const fresh = await fetch(`/api/clients/${targetId}`).then(r => r.ok ? r.json() : null);
        // ТЗ docx 26.07.26 (п.1): ставимо збережену адресу ПЕРШОЮ, щоб
        // handleSenderSelect/handleReceiverSelect (беруть addresses[0]) прив'язали
        // нову посилку саме до неї (а не до старої, яку лишили незмінною).
        if (fresh && Array.isArray(fresh.addresses) && savedAddressId) {
          fresh.addresses = [
            ...fresh.addresses.filter((a: { id: string }) => a.id === savedAddressId),
            ...fresh.addresses.filter((a: { id: string }) => a.id !== savedAddressId),
          ];
        }
        toast.success(
          createdSeparate
            ? 'Попередній номер належить користувачу кабінету — для цього номера створено окрему картку клієнта'
            : resolvedToOwner
            ? `Використано наявного клієнта з цим номером${fresh ? `: ${fresh.lastName} ${fresh.firstName}` : ''}`
            : 'Дані підтверджено'
        );
        onSuccess(fresh || initialData, meta);
        return;
      }

      const res = await fetch('/api/clients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone,
          firstName,
          lastName,
          middleName: middleName || undefined,
          country,
          address,
          // ТЗ docx 05.12.26: службова примітка одразу при створенні (лише Суперадмін).
          ...(canEditNote && notes.trim() ? { notes: notes.trim() } : {}),
        }),
      });

      if (res.ok) {
        const data = await res.json();
        toast.success('Клієнта створено');
        onSuccess(data, meta);
      } else {
        const data = await res.json().catch(() => null);
        // ТЗ docx 15.07.26 / скарга 28.09.26: номер уже зайнятий — не блокуємо
        // роботу, а підхоплюємо наявну картку клієнта (як при редагуванні).
        if (res.status === 409 && data?.conflictClientId) {
          const owner = await fetch(`/api/clients/${data.conflictClientId}`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null);
          if (owner) {
            toast.info('Клієнт з таким номером уже є — підставили його дані');
            onSuccess(owner, meta);
            return;
          }
        }
        setError(data?.error || 'Помилка створення клієнта');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Помилка мережі');
    } finally {
      setSaving(false);
    }
  }

  // Bold/underlined section title for visual distinction (per ТЗ — назви полів виразніші).
  const SectionTitle = ({ children }: { children: React.ReactNode }) => (
    <p className="text-sm font-bold text-blue-700 underline underline-offset-4 mb-2">{children}</p>
  );

  // ТЗ §E7/§E9: замість «Адреса» — «Спосіб доставки» (Отримувач) /
  // «Спосіб відправки» (Відправник), з трьома названими опціями.
  // Значення enum (address/np_warehouse/pickup_point) незмінні —
  // міняються лише підписи залежно від ролі.
  const methodSectionTitle =
    role === 'sender' ? 'Спосіб відправки'
    : role === 'receiver' ? 'Спосіб доставки'
    : 'Адреса';
  const methodLabels: Record<'address' | 'np_warehouse' | 'pickup_point', string> =
    role === 'sender'
      ? { address: 'Виклик кур\'єра', np_warehouse: 'Пошта', pickup_point: 'Пункт збору' }
      : { address: 'Адресна доставка', np_warehouse: 'Пошта', pickup_point: 'Пункт видачі' };

  return (
    // ТЗ docx 04.11.26 (п.1): Enter / «Далі» переводить курсор за алгоритмом (data-flow).
    <form ref={formRef} onSubmit={handleSubmit} onKeyDown={handleFlowEnter} className="space-y-3">
      {/* ТЗ docx 05.12.26: службова примітка — на самому початку форми; «Службова примітка» —
          підказкою в полі (зникає, щойно вводять текст). */}
      {canEditNote && notesKnown ? (
        <Textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Службова примітка"
          aria-label="Службова примітка"
          rows={2}
          maxLength={2000}
          className="bg-yellow-50 border-yellow-300 placeholder:text-yellow-700/70"
        />
      ) : (
        <ClientServiceNote note={initialData?.notes} />
      )}
      <PhoneInput
        label="Телефон"
        required
        value={phone}
        onChange={handlePhoneChange}
        defaultCountry={initialCountry}
      />
      <div className="grid grid-cols-2 gap-2">
        <div>
          <Label>Прізвище *</Label>
          <CapitalizeInput value={lastName} onChange={setLastName} required data-flow="" data-flow-start={isEditMode || startAtSave ? undefined : ''} enterKeyHint="next" />
        </div>
        <div>
          <Label>Ім&apos;я *</Label>
          <CapitalizeInput value={firstName} onChange={setFirstName} required data-flow="" enterKeyHint="next" />
        </div>
      </div>
      <div>
        <Label>По батькові</Label>
        <CapitalizeInput value={middleName} onChange={setMiddleName} />
      </div>
      <div>
        <Label>Країна {countryLocked && <span className="text-xs text-gray-500">(за напрямком)</span>}</Label>
        <Select
          value={country}
          onValueChange={(v) => {
            const next = (v ?? 'UA') as CountryCode;
            setCountry(next);
            // Per ТЗ: remember last EU country selected.
            if (next !== 'UA' && typeof window !== 'undefined') {
              localStorage.setItem('parcel:lastEuCountry', next);
            }
            // ТЗ docx 04.11.26 (п.1): Країна → Населений пункт.
            focusNextFlowLater(countryTriggerRef.current);
          }}
          disabled={countryLocked}
        >
          <SelectTrigger ref={countryTriggerRef} data-flow=""><SelectValue>{COUNTRY_LABELS[country]}</SelectValue></SelectTrigger>
          <SelectContent>
            {(Object.entries(COUNTRY_LABELS) as [CountryCode, string][])
              // Per ТЗ: «Інші країни відсутні» when country is locked by direction.
              .filter(([code]) => !countryLocked || code === country)
              .map(([code, name]) => (
                <SelectItem key={code} value={code}>{name}</SelectItem>
              ))}
          </SelectContent>
        </Select>
      </div>

      {/* ТЗ (docx 13.06.26 §4/§5): «Після поля Країна іде поле Населений
          пункт (обов'язкове)». Місто йде ЗРАЗУ після країни, а вже потім —
          «Спосіб» + «Індекс». Місто авто-капіталізується (перша буква). */}
      <div>
        <Label>Населений пункт *</Label>
        {/* Автокомпліт міста з історії — «Am» → «Amsterdam». Активний лише
            коли вибрана країна, бо API звужує по country. */}
        {country ? (
          <AddressInput
            field="city"
            country={country}
            value={city}
            onChange={(v) => setCity(capCity(v))}
            required
            flow
          />
        ) : (
          <CapitalizeInput value={city} onChange={setCity} required data-flow="" enterKeyHint="next" />
        )}
      </div>

      {/* «Спосіб» + «Індекс» — після Населеного пункту. Дубль назви методу
          нижче прибрано — селектор уже показує вибране. */}
      <div className="border-t pt-3 grid grid-cols-[1fr_9rem] gap-2 items-end">
        <div>
          <SectionTitle>{methodSectionTitle}</SectionTitle>
          <Select
            value={deliveryMethod}
            onValueChange={(v) => {
              setDeliveryMethod((v ?? 'address') as 'address' | 'np_warehouse' | 'pickup_point');
              setMethodTouched(true);
              // ТЗ docx 04.11.26 (п.1): далі — перше віконце обраного способу.
              focusNextFlowLater(methodTriggerRef.current);
            }}
          >
            <SelectTrigger ref={methodTriggerRef} data-flow="">
              <SelectValue>{methodLabels[deliveryMethod]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {/* ТЗ docx 14.05.26 §a: «Виклик кур'єра» (sender=address) ховаємо,
                  якщо в Логістиці для міста немає кур'єра. Для отримувача
                  courierAvailable=true (роль), тож «Адресна доставка» завжди є. */}
              {courierAvailable && (
                <SelectItem value="address">{methodLabels.address}</SelectItem>
              )}
              {/* ТЗ docx 14.05.26 §a: «Пошта» (sender=np_warehouse) ховаємо,
                  якщо в Логістиці для країни пошта не передбачена. Для
                  отримувача postalAvailable=true (роль) — «Пошта» завжди є. */}
              {postalAvailable && (
                <SelectItem value="np_warehouse">{methodLabels.np_warehouse}</SelectItem>
              )}
              {/* ТЗ §4: «Пункт» показуємо лише якщо для країни/міста є точки в
                  Логістиці (або якщо він уже вибраний — щоб не зник). */}
              {(hasAnyPoints || deliveryMethod === 'pickup_point') && (
                <SelectItem value="pickup_point">{methodLabels.pickup_point}</SelectItem>
              )}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>
            Індекс <FieldHint text="Поштовий код, призначений даній адресі." />
          </Label>
          <Input
            value={effectivePostalCode}
            // ТЗ docx 12.10.26: NL-індекс — «1234 AB» (пробіл після цифр, літери великі).
            onChange={(e) => setPostalCode(formatPostalCodeInput(e.target.value, postalCode, country))}
            placeholder={country === 'NL' ? '1234 AB' : '00-000'}
            // ТЗ docx 18.11.26: цифри — цифрова клавіатура (NL-індекс з літерами — звичайна).
            inputMode={postalInputMode(country)}
            // ТЗ docx 04.11.26 (п.1): Індекс — у ланцюжку лише для Адресної доставки / Виклику
            // кур'єра (для Пошти — одразу номер складу, для пункту — перша адреса).
            data-flow={deliveryMethod === 'address' ? '' : undefined}
            enterKeyHint="next"
          />
        </div>
      </div>

      {/* ТЗ docx 14.05.26 §a: якщо для обраного міста Відправника в Логістиці
          немає жодного способу (ні кур'єра, ні пошти, ні пункту збору) —
          місто не обслуговується. Підказуємо додати його в Логістику. */}
      {senderHasNoMethod && (
        <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
          Для «{city || 'цього міста'}» немає доступних способів відправки.
          Додайте місто в розділі «Логістика → Міста обслуговування / Пункти збору».
        </div>
      )}

      <div className="space-y-2">
        {deliveryMethod === 'np_warehouse' && (
          <div>
            {/* ТЗ docx 20.06.26: Відправник «Пошта» → «Номер складу» (§10);
                Отримувач «Пошта» → «Номер складу/поштомату» (§20). */}
            {/* ТЗ docx 10.12.26 (Різне, п.1): «Номер складу» обов'язковий лише для Отримувача в
                Україні (як і перевірка при збереженні, strict). Раніше атрибут required стояв
                завжди — браузер не давав зберегти Відправника (напр. Львів, «Пошта»), якого
                Клієнт оформив без номера складу (у формі Клієнта Україна → Європа його не питають). */}
            <Label>{role === 'sender' ? 'Номер складу' : 'Номер складу/поштомату'}{role === 'receiver' && country === 'UA' ? ' *' : ''}</Label>
            {/* ТЗ docx 09.10.26 (п.7): «Номер складу» — цифрова клавіатура. */}
            <Input value={npWarehouseNum} onChange={(e) => setNpWarehouseNum(e.target.value)} inputMode="numeric" required={role === 'receiver' && country === 'UA'} data-flow="" enterKeyHint="next" />
          </div>
        )}

        {deliveryMethod === 'pickup_point' && (
          <div>
            <Label>{role === 'sender' ? 'Пункт збору' : 'Пункт видачі'} *</Label>
            {/* ТЗ §4/§5: список реальних точок з Логістики для країни/міста. */}
            {pointsToShow.length > 0 ? (
              <div className="space-y-1.5">
                {pointsToShow.map((p, pi) => {
                  const label = pointLabel(p);
                  // ТЗ docx 29.06.26 §2: рівно ОДИН пункт. Підсвітка — по id
                  // обраного пункту (а не по назві): у Відні 3 пункти можуть мати
                  // однакову назву «Відень», і матч по назві підсвічував би всі
                  // одразу. pickupPointText — лише фолбек для edit-режиму, поки
                  // жодного пункту ще не клікнуто (selectedPointId порожній).
                  const sel = effectivePointId ? effectivePointId === p.id : pickupPointText === label;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      // ТЗ docx 04.11.26 (п.1): Пункт видачі/збору → перша адреса → «Зберегти».
                      data-flow={pi === 0 ? '' : undefined}
                      // ТЗ docx 29.06.26 §2: при виборі пункту його поштовий код
                      // авто-вставляється в поле «Індекс».
                      onClick={() => {
                        setSelectedPointId(p.id);
                        setPickupPointText(label);
                        if (p.postalCode) setPostalCode(p.postalCode);
                      }}
                      className={cn(
                        'w-full text-left border rounded-lg p-2 text-sm transition-all',
                        sel ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-200' : 'border-gray-200 hover:bg-gray-50'
                      )}
                    >
                      <div className="font-medium">{label}</div>
                      {p.name && <div className="text-xs text-gray-500">{p.city}, {p.address}</div>}
                      {/* ТЗ docx 29.06.26 §2: години роботи — щоб полегшити вибір. */}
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
                Для «{city || 'цього міста'}» немає пунктів у розділі Логістика. Виберіть інший спосіб.
              </div>
            )}
          </div>
        )}

        {deliveryMethod === 'address' && (() => {
          // Per ТЗ: street + building required only for Receiver in UA.
          const strict = role === 'receiver' && country === 'UA';
          return (
            <>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>Вулиця {strict && '*'}</Label>
                {country ? (
                  <AddressInput
                    field="street"
                    country={country}
                    value={street}
                    onChange={setStreet}
                    required={strict}
                    flow
                  />
                ) : (
                  <CapitalizeInput value={street} onChange={setStreet} required={strict} data-flow="" enterKeyHint="next" />
                )}
              </div>
              <div>
                <Label>Будинок {strict && '*'}</Label>
                <Input value={building} onChange={(e) => setBuilding(e.target.value)} required={strict} data-flow="" enterKeyHint="next" />
              </div>
            </div>
            <div>
              <Label>Орієнтир</Label>
              <Input value={landmark} onChange={(e) => setLandmark(e.target.value)} placeholder="Біля магазину..." />
            </div>

            {/* ТЗ §a: «Виклик кур'єра» → «Це буде єдина посилка?». Вибір
                обов'язковий — впливає на мінімальний тариф за кожну посилку. */}
            {showMultiParcelQuestion && (
              <div className="bg-amber-50 border border-amber-200 rounded p-2 space-y-1.5">
                <div className="text-xs font-medium text-amber-900">
                  Це буде єдина посилка?
                </div>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={isMultiParcelPickup === false}
                    onChange={() => setIsMultiParcelPickup(false)}
                    // ТЗ docx 04.11.26 (п.1): Виклик кур'єра → … будинок → «Одна посилка» → «Зберегти».
                    data-flow=""
                  />
                  Одна посилка
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={isMultiParcelPickup === true}
                    onChange={() => setIsMultiParcelPickup(true)}
                  />
                  Дві або більше посилок на різні адреси
                </label>
                {isMultiParcelPickup === null && (
                  <div className="text-[11px] text-amber-700">
                    Відповідь обов&apos;язкова — від неї залежить мінімальна вартість посилки.
                  </div>
                )}
              </div>
            )}
            </>
          );
        })()}
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex gap-2">
        {onCancel && (
          <Button type="button" variant="outline" className="flex-1" onClick={onCancel}>
            Скасувати
          </Button>
        )}
        {/* ТЗ docx 04.11.26 (п.1): «кнопка Зберегти (підсвічується)» — коли курсор дійшов до
            неї, вона підсвічена, і Enter зберігає. У знайденого клієнта курсор одразу тут —
            Працівнику лишається підтвердити дані. */}
        <Button
          type="submit"
          className={cn(onCancel ? 'flex-1' : 'w-full', 'focus:ring-4 focus:ring-amber-400 focus:ring-offset-1 focus:bg-amber-600')}
          disabled={saving}
          data-flow="save"
          data-flow-start={isEditMode || startAtSave ? '' : undefined}
        >
          {saving ? 'Збереження...' : 'Зберегти'}
        </Button>
      </div>
    </form>
  );
}
