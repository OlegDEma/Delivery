import { loadNpSettings, npSettingsApiKey } from '@/lib/nova-poshta/settings';

// NP_API_URL у середовищі — лише для перевірок на підставному сервері (без реальних накладних).
const NP_API_URL = process.env.NP_API_URL || 'https://api.novaposhta.ua/v2.0/json/';

interface NPRequest {
  apiKey: string;
  modelName: string;
  calledMethod: string;
  methodProperties: Record<string, unknown>;
}

interface NPResponse<T = unknown> {
  success: boolean;
  data: T[];
  errors: string[];
  errorCodes?: string[];
  warnings: string[];
  info: { totalCount: number };
}

function getApiKey(): string {
  const key = process.env.NP_API_KEY;
  if (!key) throw new Error('NP_API_KEY is not set');
  return key;
}

/**
 * НП губить частину одночасних НОВИХ з'єднань (відповідь тоді йде 3–20 с замість 0,3 с), тож
 * довідники питаємо не більше ніж у 3 потоки, а загублену спробу швидко повторюємо.
 */
const MAX_DIRECTORY_CALLS = 3;
let directoryCalls = 0;
const directoryQueue: (() => void)[] = [];
async function inDirectoryQueue<T>(run: () => Promise<T>): Promise<T> {
  if (directoryCalls >= MAX_DIRECTORY_CALLS) await new Promise<void>((resolve) => directoryQueue.push(resolve));
  else directoryCalls++;
  try {
    return await run();
  } finally {
    // Місце переходить наступному в черзі; черга порожня — звільняється.
    const next = directoryQueue.shift();
    if (next) next(); else directoryCalls--;
  }
}

export async function npCall<T = unknown>(
  modelName: string,
  calledMethod: string,
  methodProperties: Record<string, unknown> = {},
  /** Трекінг ТТН НП віддає і без ключа API — тоді ключ необовʼязковий. */
  options: { keyOptional?: boolean; apiKey?: string } = {},
): Promise<NPResponse<T>> {
  const body: NPRequest = {
    apiKey: options.apiKey ?? (options.keyOptional ? (process.env.NP_API_KEY || '') : getApiKey()),
    modelName,
    calledMethod,
    methodProperties,
  };

  const send = (timeoutMs: number) => fetch(NP_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  // Довідники лише читаємо — обрив зв'язку повторюємо. Запити з ключем (створення
  // накладної) НЕ повторюємо ніколи: перша спроба могла пройти, і накладних стало б дві.
  const res = options.keyOptional
    ? await inDirectoryQueue(() => send(2_500).catch(() => send(4_000)).catch(() => send(12_000)))
    : await send(25_000);

  if (!res.ok) {
    throw new Error(`Nova Poshta API error: ${res.status}`);
  }

  return res.json();
}

// ============================================================
// Address methods
// ============================================================

export interface NPCity {
  Ref: string;
  Description: string;
  DescriptionRu: string;
  Area: string;
  AreaDescription: string;
  SettlementType: string;
  SettlementTypeDescription: string;
}

export interface NPWarehouse {
  Ref: string;
  SiteKey: string;
  Description: string;
  DescriptionRu: string;
  Number: string;
  CityRef: string;
  CityDescription: string;
  TypeOfWarehouse: string;
  ShortAddress: string;
  Phone: string;
  PlaceMaxWeightAllowed: string;
  CategoryOfWarehouse: string;
}

export interface NPStreet {
  Ref: string;
  Description: string;
  StreetsTypeRef: string;
  StreetsType: string;
}

/** Search cities by name */
export async function searchCities(query: string, limit = 20) {
  return npCall<NPCity>('AddressGeneral', 'searchSettlements', {
    CityName: query,
    Limit: String(limit),
    Page: '1',
  }, { keyOptional: true });
}

/** Get cities (full list or filtered) */
export async function getCities(findByString?: string, ref?: string) {
  return npCall<NPCity>('Address', 'getCities', {
    ...(findByString && { FindByString: findByString }),
    ...(ref && { Ref: ref }),
    Limit: '20',
    Page: '1',
  }, { keyOptional: true });
}

/** Get warehouses for a city */
export async function getWarehouses(cityRef: string, findByString?: string, typeOfWarehouseRef?: string) {
  return npCall<NPWarehouse>('AddressGeneral', 'getWarehouses', {
    CityRef: cityRef,
    ...(findByString && { FindByString: findByString }),
    ...(typeOfWarehouseRef && { TypeOfWarehouseRef: typeOfWarehouseRef }),
    Limit: '50',
    Page: '1',
  }, { keyOptional: true });
}

// ============================================================
// Document (TTN) methods
// ============================================================

export interface NPCounterparty {
  Ref: string;
  Description: string;
  FirstName: string;
  LastName: string;
  MiddleName: string;
  Phone: string;
}

export interface NPContactPerson {
  Ref: string;
  Description: string;
  FirstName: string;
  LastName: string;
  MiddleName: string;
  Phones: string;
}

export interface NPTTNResult {
  Ref: string;
  CostOnSite: number;
  EstimatedDeliveryDate: string;
  IntDocNumber: string;
  TypeDocument: string;
}

/** Get sender counterparty (your company) */
export async function getSenderCounterparty(apiKey: string) {
  return npCall<NPCounterparty>('Counterparty', 'getCounterparties', {
    CounterpartyProperty: 'Sender',
    Page: '1',
  }, { apiKey });
}

/** Get contact persons for counterparty */
export async function getContactPersons(apiKey: string, counterpartyRef: string) {
  return npCall<NPContactPerson>('Counterparty', 'getCounterpartyContactPersons', {
    Ref: counterpartyRef,
    Page: '1',
  }, { apiKey });
}

/** ТЗ docx 23.12.26 (п.5): поля накладної (InternetDocument.save) — як у формі кабінету НП. */
export interface NpDocumentInput {
  PayerType: 'Sender' | 'Recipient';
  PaymentMethod: 'Cash' | 'NonCash';
  /** Дата відправлення дд.мм.рррр (за Києвом). */
  DateTime: string;
  CargoType: 'Parcel' | 'Cargo';
  ServiceType: 'WarehouseWarehouse' | 'WarehousePostomat' | 'WarehouseDoors';
  /** «Загальна вага», кг. */
  Weight: string;
  /** «Загальний об'єм», м³. */
  VolumeGeneral: string;
  /** «Кількість місць». */
  SeatsAmount: string;
  Description: string;
  /** «Оголошена цінність», грн. */
  Cost: string;
  /** «Внутрішній номер відправлення» — наш номер посилки в поїздці. */
  InfoRegClientBarcodes?: string;
  CitySender: string; Sender: string; SenderAddress: string; ContactSender: string; SendersPhone: string;
  CityRecipient: string; Recipient: string; RecipientAddress: string; ContactRecipient: string; RecipientsPhone: string;
  /** Розміри — обов'язкові лише для поштомата. */
  OptionsSeat?: { volumetricWidth: string; volumetricLength: string; volumetricHeight: string; weight: string }[];
}

export async function saveInternetDocument(apiKey: string, doc: NpDocumentInput) {
  return npCall<NPTTNResult>('InternetDocument', 'save', { ...doc }, { apiKey });
}

/** Отримувач — приватна особа: НП повертає його код і код контактної особи. */
export async function saveRecipient(apiKey: string, p: { firstName: string; lastName: string; middleName: string; phone: string }) {
  return npCall<{ Ref: string; ContactPerson?: { data?: { Ref: string }[] } }>('Counterparty', 'save', {
    FirstName: p.firstName, LastName: p.lastName, MiddleName: p.middleName, Phone: p.phone, Email: '',
    CounterpartyType: 'PrivatePerson', CounterpartyProperty: 'Recipient',
  }, { apiKey });
}

/** Адреса Отримувача для доставки кур'єром НП. */
export async function saveRecipientAddress(apiKey: string, p: { counterpartyRef: string; streetRef: string; building: string; flat: string }) {
  return npCall<{ Ref: string }>('Address', 'save', {
    CounterpartyRef: p.counterpartyRef, StreetRef: p.streetRef, BuildingNumber: p.building, Flat: p.flat,
  }, { apiKey });
}

// ── Помилки НП — українською ──────────────────────────────────────────────
let messageTexts: { at: number; map: Map<string, string> } | null = null;

/** Довідник текстів помилок НП (віддається без ключа); кеш — доба. */
async function npMessageTexts(): Promise<Map<string, string>> {
  if (messageTexts && Date.now() - messageTexts.at < 86_400_000) return messageTexts.map;
  const res = await npCall<{ MessageCode: string; MessageDescriptionUA: string }>('CommonGeneral', 'getMessageCodeText', {}, { keyOptional: true });
  const map = new Map(res.data.map((m) => [m.MessageCode, m.MessageDescriptionUA]));
  messageTexts = { at: Date.now(), map };
  return map;
}

/** Зрозумілий текст помилки з відповіді НП. */
export async function npErrorText(res: { errors?: string[]; errorCodes?: string[] }): Promise<string> {
  const codes = res.errorCodes ?? [];
  if (codes.some((c) => c === '20000201204' || c === '20000200068') || (res.errors ?? []).some((e) => /api key/i.test(e))) {
    return 'Нова пошта не приймає ключ API: він недійсний або термін його дії закінчився. Створіть у кабінеті новий ключ і введіть його в «Адміністрування → Нова пошта».';
  }
  let texts = new Map<string, string>();
  try { texts = await npMessageTexts(); } catch { /* довідник недоступний — покажемо текст НП як є */ }
  const lines = (res.errors ?? []).map((e, i) => texts.get(codes[i]) || e).filter(Boolean);
  return lines.length > 0 ? lines.join('; ') : 'Нова пошта відхилила запит без пояснення';
}

// ============================================================
// Tracking methods
// ============================================================

export interface NPTrackingInfo {
  Number: string;
  StatusCode: string;
  Status: string;
  WarehouseRecipient: string;
  CityRecipient: string;
  RecipientDateTime: string;
  ScheduledDeliveryDate: string;
  ActualDeliveryDate: string;
}

/** Track document by TTN number */
export async function trackDocument(documentNumber: string) {
  return npCall<NPTrackingInfo>('TrackingDocument', 'getStatusDocuments', {
    Documents: [{ DocumentNumber: documentNumber }],
  }, { keyOptional: true });
}

/** Track multiple documents */
export async function trackDocuments(documentNumbers: string[]) {
  return npCall<NPTrackingInfo>('TrackingDocument', 'getStatusDocuments', {
    Documents: documentNumbers.map(n => ({ DocumentNumber: n })),
  }, { keyOptional: true });
}

// ============================================================
// ТЗ docx 04.11.26 (п.6): дані Відправника з ТТН
// ============================================================

/**
 * Телефон Отримувача, на який клієнти відправляють посилки до Європи (ФОП у Львові —
 * той самий номер, що в інструкції «Відправка поштою»). Нова пошта віддає ПІБ і телефон
 * сторін у getStatusDocuments лише тоді, коли в запиті вказано телефон відправника або
 * отримувача цієї ТТН. Можна перевизначити змінною середовища NP_RECIPIENT_PHONE.
 */
const NP_RECIPIENT_PHONE = (process.env.NP_RECIPIENT_PHONE || '380673320502').replace(/\D/g, '');

/** Поля getStatusDocuments, які потрібні для Відправника (решту відповіді ігноруємо). */
interface NPStatusFull {
  Number?: string;
  StatusCode?: string;
  Status?: string;
  PhoneSender?: string;
  SenderFullNameEW?: string;
  SenderFullName?: string;
  CounterpartySenderDescription?: string;
  CitySender?: string;
  WarehouseSender?: string;
  SenderAddress?: string;
  /** ТЗ docx 18.11.26: оголошена цінність (грн). */
  AnnouncedPrice?: number | string;
}

export interface NpTtnSender {
  ttn: string;
  phone: string | null;
  lastName: string | null;
  firstName: string | null;
  middleName: string | null;
  city: string | null;
  warehouseNumber: string | null;
  /** Текст відділення як у НП («Відділення №5 (до 30 кг): вул. …») — для показу. */
  warehouseText: string | null;
  /** ТЗ docx 18.11.26: «Оголошена цінність теж має бути перенесена» — сума в грн з накладної. */
  announcedPrice: number | null;
  /**
   * ТЗ docx 18.11.26: накладну оформлено з кабінету ФОП — НП замість Відправника віддає
   * ПІБ і телефон самого ФОП. Тоді phone/ПІБ порожні (не підставляємо дані ФОП), а їх
   * читаємо з наклейки (кадр сканування) або вписує Працівник.
   */
  senderHidden: boolean;
}

/** «Відділення №5 (до 30 кг): …», «Пункт приймання-видачі №1234», «Поштомат №5678» → номер. */
export function npWarehouseNumberFromText(text: string | null | undefined): string | null {
  const m = /№\s*(\d+)/.exec(text ?? '');
  return m ? m[1] : null;
}

/** «Шевченко Тарас Григорович» → прізвище / ім'я / по батькові (порядок як у НП). */
export function splitNpFullName(full: string | null | undefined) {
  const parts = (full ?? '').trim().split(/\s+/).filter(Boolean);
  return {
    lastName: parts[0] ?? null,
    firstName: parts[1] ?? null,
    middleName: parts.length > 2 ? parts.slice(2).join(' ') : null,
  };
}

/**
 * ТЗ docx 04.11.26 (п.6): «Ми скануємо номер ТТН і отримуємо по API з Нової пошти всі
 * реквізити даної посилки. З цих реквізитів вибираються дані Відправника: номер
 * телефону, прізвище, ім'я, місто відправлення, номер пошти».
 *
 * Повертає null, якщо ТТН у НП не знайдено. Кидає помилку, якщо НП недоступна.
 */
export async function getNpTtnSender(ttn: string): Promise<NpTtnSender | null> {
  const number = ttn.replace(/\D/g, '');
  const ask = async (phone: string, key?: string) => {
    const r = await npCall<NPStatusFull>('TrackingDocument', 'getStatusDocuments', {
      Documents: [{ DocumentNumber: number, Phone: phone }],
    }, { keyOptional: true, ...(key ? { apiKey: key } : {}) });
    const row = r.data?.[0];
    // StatusCode 3 — «Номер не знайдено».
    return r.success && row && row.StatusCode !== '3' ? row : null;
  };
  // ТЗ docx 30.12.26 (п.12): з ключем API кабінету і БЕЗ телефону НП віддає справжнього
  // Відправника (перевірено 30.12.26 на накладних, що їдуть до нас). Із нашим телефоном у запиті
  // для частини накладних приходили дані самого ФОП — через це форма й лишалась порожньою.
  // Ключа немає або він не спрацював — давній спосіб: без ключа, з телефоном отримувача ТТН.
  const key = npSettingsApiKey(await loadNpSettings()) || process.env.NP_API_KEY;
  const byKey = key ? await ask('', key).catch(() => null) : null;
  const d = byKey?.PhoneSender ? byKey : (await ask(NP_RECIPIENT_PHONE)) ?? byKey;
  if (!d) return null;
  const name = splitNpFullName(d.SenderFullNameEW || d.SenderFullName || d.CounterpartySenderDescription);
  const phoneDigits = (d.PhoneSender ?? '').replace(/\D/g, '');
  const warehouseText = d.WarehouseSender || d.SenderAddress || null;
  const phone = phoneDigits ? `+${phoneDigits.startsWith('380') ? phoneDigits : `38${phoneDigits}`}` : null;
  // ТЗ docx 18.11.26: «при скануванні будь якого номера ТТН відображаються одні і ті ж
  // стандартні дані» — це дані самого ФОП (накладна оформлена з його кабінету, справжній
  // Відправник — лише на наклейці). Такі ПІБ/телефон не віддаємо як дані Відправника.
  const senderHidden = !!phone && phone.replace(/\D/g, '') === NP_RECIPIENT_PHONE;
  const announced = Number(d.AnnouncedPrice);
  return {
    ttn: number,
    phone: senderHidden ? null : phone,
    ...(senderHidden ? { lastName: null, firstName: null, middleName: null } : name),
    city: d.CitySender?.trim() || null,
    // Окремого номера відділення відправника НП не віддає — беремо з «Відділення №5 …».
    warehouseNumber: npWarehouseNumberFromText(warehouseText),
    warehouseText,
    announcedPrice: Number.isFinite(announced) && announced > 0 ? announced : null,
    senderHidden,
  };
}
