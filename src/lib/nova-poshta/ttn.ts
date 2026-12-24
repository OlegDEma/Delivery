import { prisma } from '@/lib/prisma';
import { logger } from '@/lib/logger';
import type { Prisma } from '@/generated/prisma/client';
import { parcelParties } from '@/lib/parcels/party-snapshot';
import { isValidNpTtn } from '@/lib/parcels/ttn-reminder';
import { formatJourneyNumber } from '@/lib/utils/journey-number';
import { hasLatin, suggestCyrillicName } from '@/lib/utils/latin-name';
import { getNbuEurRate } from '@/lib/utils/nbu-rate';
import {
  npErrorText, saveInternetDocument, saveRecipient, saveRecipientAddress, type NpDocumentInput,
} from './client';
import { parseBuilding, resolveStreet, resolveWarehouse, type NpOption } from './resolve';
import { loadNpSettings, npSettingsApiKey, npSettingsProblem } from './settings';

/**
 * ТЗ docx 23.12.26 (п.5): «автоматично, натиснувши на одну кнопку, передати всі існуючі дані
 * нашої посилки в кабінет Нової пошти, створити там товарно транспортну накладну і номер ТТН
 * прикріпити до цієї посилки в нашій програмі… статус посилки міняється на „На Новій пошті“».
 *
 * planTtn — що саме піде в накладну (показуємо Працівнику біля кнопки) і чого бракує;
 * createTtnForParcel — створення накладної, прикріплення номера і зміна статусу.
 */

/** Найменший об'єм, який приймає НП (м³). */
const MIN_VOLUME = 0.0004;
/** Важче — у НП це «Вантаж», а не «Посилка». */
const PARCEL_MAX_WEIGHT = 30;
/** Зразок із ТЗ: «Оголошена цінність» 200 грн — якщо в посилці її не вказано. */
const DEFAULT_COST_UAH = 200;
const DEFAULT_DESCRIPTION = 'Побутові речі';

export interface TtnRow { label: string; value: string }

/** Адреса й ПІБ, уточнені Працівником біля кнопки (в посилці їх так не записано). */
export interface TtnAddress { choice?: string; city?: string; warehouse?: string; street?: string; building?: string; flat?: string; lastName?: string; firstName?: string }

const ADDRESS_KEYS = ['choice', 'city', 'warehouse', 'street', 'building', 'flat', 'lastName', 'firstName'] as const;
export function readTtnAddress(get: (key: string) => unknown): TtnAddress {
  const out: TtnAddress = {};
  for (const k of ADDRESS_KEYS) {
    const v = get(k);
    if (typeof v === 'string' && v.trim()) out[k] = v.trim().slice(0, 200);
  }
  return out;
}

export interface TtnPlan {
  /** Чи знайдено адресу в довіднику НП; ні — Працівник уточнює її біля кнопки. */
  addressFound: boolean;
  /** Адреса, за якою шукали, — для полів уточнення (null — уточнювати нічого). */
  address: { method: 'warehouse' | 'street'; city: string; warehouse: string; street: string; building: string; flat: string } | null;
  /** ПІБ у посилці латиницею — запис кирилицею для накладної (пропозиція або вже підтверджений). */
  name: { lastName: string; firstName: string } | null;
  /** Дані накладної для показу біля кнопки. */
  rows: TtnRow[];
  /** Чого бракує (порожньо — можна створювати). */
  problems: string[];
  /** Кілька однакових населених пунктів або вулиць — Працівник вибирає. */
  options: NpOption[];
  /** Кабінет НП ще не підключено (ключ вводить Суперадмін). */
  notConfigured: boolean;
}

interface PreparedTtn extends TtnPlan {
  doc: Omit<NpDocumentInput, 'Recipient' | 'RecipientAddress' | 'ContactRecipient'> | null;
  recipient: { firstName: string; lastName: string; middleName: string; phone: string } | null;
  /** Відділення — готовий код; адреса — створюємо в НП для Отримувача. */
  target: { warehouseRef: string } | { streetRef: string; building: string; flat: string } | null;
}

const PARCEL_SELECT = {
  id: true, status: true, direction: true, npTtn: true, journeyNumber: true,
  description: true, declaredValue: true, declaredValueCurrency: true,
  totalWeight: true, totalVolumetricWeight: true, totalPlacesCount: true, deletedAt: true,
  senderSnapshot: true, receiverSnapshot: true,
  sender: { select: { firstName: true, lastName: true, middleName: true, phone: true } },
  receiver: { select: { firstName: true, lastName: true, middleName: true, phone: true } },
  senderAddress: true, receiverAddress: true,
  places: { select: { weight: true, length: true, width: true, height: true, volume: true }, orderBy: { placeNumber: 'asc' } },
} satisfies Prisma.ParcelSelect;
type TtnParcel = Prisma.ParcelGetPayload<{ select: typeof PARCEL_SELECT }>;

/** Чому кнопки для цієї посилки немає (null — ТТН можна створити). */
export function ttnNotAllowedReason(p: { direction: string; status: string; npTtn: string | null }): string | null {
  if (p.direction !== 'eu_to_ua') return 'ТТН Нової пошти створюється лише для посилок в Україну';
  if (isValidNpTtn(p.npTtn)) return `До посилки вже прикріплено ТТН ${p.npTtn}`;
  if (p.status !== 'at_lviv_warehouse') return 'ТТН створюється, коли посилка має статус «На складі у Львові»';
  return null;
}

/** «+38 067 111-22-33» → «380671112233»; null — не український номер. */
function npPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  const full = digits.length === 10 && digits.startsWith('0') ? `38${digits}` : digits;
  return /^380\d{9}$/.test(full) ? full : null;
}

function volumeM3(p: TtnParcel): number {
  const sum = p.places.reduce((s, pl) => {
    const dims = Number(pl.length) * Number(pl.width) * Number(pl.height) / 1_000_000;
    return s + (dims > 0 ? dims : Number(pl.volume) || 0);
  }, 0);
  // Розмірів немає — з об'ємної ваги (у програмі вона = об'єм × 250).
  const v = sum > 0 ? sum : (Number(p.totalVolumetricWeight) || 0) / 250;
  return Math.max(MIN_VOLUME, Math.ceil(v * 10_000 - 1e-6) / 10_000);
}

function kyivToday(): string {
  return new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
}

async function prepare(p: TtnParcel, input: TtnAddress): Promise<PreparedTtn> {
  const settings = await loadNpSettings();
  const settingsProblem = npSettingsProblem(settings);
  const problems: string[] = [];
  let options: NpOption[] = [];
  const { receiver } = parcelParties(p);
  const addr = receiver.address;

  const phone = npPhone(receiver.phone);
  if (!phone) problems.push(`Телефон Отримувача «${receiver.phone}» — не український номер (+380…)`);
  if (!receiver.lastName.trim() || !receiver.firstName.trim()) problems.push('Не вказано прізвище або імʼя Отримувача');
  // НП приймає ПІБ лише кирилицею; запис із латиниці підтверджує Працівник.
  const latinName = hasLatin(receiver.lastName) || hasLatin(receiver.firstName);
  const name = latinName ? {
    lastName: input.lastName ?? suggestCyrillicName(receiver.lastName), firstName: input.firstName ?? suggestCyrillicName(receiver.firstName),
  } : null;
  if (name && (!input.lastName || !input.firstName || hasLatin(input.lastName) || hasLatin(input.firstName))) {
    problems.push('Імʼя Отримувача записано латиницею, а Нова пошта приймає лише кирилицю — перевірте запис нижче і натисніть «Перевірити»');
  }
  const lastName = (name ?? receiver).lastName.trim();
  const firstName = (name ?? receiver).firstName.trim();
  const middleName = hasLatin(receiver.middleName) ? '' : receiver.middleName?.trim() ?? '';

  const places = Math.max(1, p.totalPlacesCount || p.places.length);
  const weight = Number(p.totalWeight) || p.places.reduce((s, pl) => s + (Number(pl.weight) || 0), 0);
  if (!(weight > 0)) problems.push('Не вказано вагу посилки');
  const volume = volumeM3(p);

  // «Оголошена цінність» у НП — у гривнях; у посилці з Європи — у євро (за курсом НБУ).
  let cost = DEFAULT_COST_UAH;
  const declared = Number(p.declaredValue) || 0;
  if (declared > 0) {
    if (p.declaredValueCurrency === 'UAH') cost = Math.round(declared);
    else {
      const rate = await getNbuEurRate();
      if (rate) cost = Math.max(1, Math.round(declared * rate));
      else problems.push('Не вдалося отримати курс НБУ для оголошеної вартості — спробуйте ще раз');
    }
  }

  // Куди: відділення/поштомат або адреса.
  let target: PreparedTtn['target'] = null;
  let cityRef = '';
  let serviceType: NpDocumentInput['ServiceType'] = 'WarehouseWarehouse';
  let targetLabel = '';
  const method = addr?.deliveryMethod ?? null;
  const city = input.city ?? addr?.city ?? '';
  const parsed = parseBuilding(input.building ?? addr?.building, input.flat ?? (input.building ? '' : addr?.apartment));
  const address: TtnPlan['address'] = method === 'pickup_point' ? null : {
    method: method === 'address' ? 'street' : 'warehouse', city,
    warehouse: input.warehouse ?? addr?.npWarehouseNum ?? addr?.npPoshtamatNum ?? '',
    street: input.street ?? addr?.street ?? '', building: parsed.building, flat: parsed.flat,
  };
  let cityLabel = city;
  if (!city) problems.push('Не вказано населений пункт Отримувача');
  else if (method === 'pickup_point') problems.push('Отримувач забирає посилку з пункту видачі — Нова пошта не потрібна');
  else {
    try {
      const r = method === 'address'
        ? await resolveStreet(city, address?.street, input.choice)
        : await resolveWarehouse(city, address?.warehouse, {
            choice: input.choice, preferPostomat: method === 'np_poshtamat' || (!addr?.npWarehouseNum && !!addr?.npPoshtamatNum),
          });
      if (!r.ok) {
        problems.push(r.error);
        options = r.options ?? [];
      } else {
        cityRef = r.value.settlement.cityRef;
        cityLabel = r.value.settlement.label;
        if ('warehouse' in r.value) {
          target = { warehouseRef: r.value.warehouse.Ref };
          targetLabel = r.value.warehouse.Description;
          if (r.value.postomat) {
            serviceType = 'WarehousePostomat';
            if (places > 1) problems.push('У поштомат можна відправити лише одне місце — змініть відділення Отримувача');
          }
        } else {
          serviceType = 'WarehouseDoors';
          targetLabel = `${r.value.street.StreetsType} ${r.value.street.Description}, ${parsed.building}${parsed.flat ? `, кв. ${parsed.flat}` : ''}`;
          if (!parsed.building) problems.push('Не вказано номер будинку Отримувача');
          target = { streetRef: r.value.street.Ref, building: parsed.building, flat: parsed.flat };
        }
      }
    } catch (e) {
      logger.error('np.resolve_failed', e, { parcelId: p.id });
      problems.push('Довідник Нової пошти зараз недоступний — спробуйте за хвилину');
    }
  }

  const description = p.description?.trim() || DEFAULT_DESCRIPTION;
  const internalNo = p.journeyNumber != null ? formatJourneyNumber(p.journeyNumber) : '';
  const rows: TtnRow[] = [
    { label: 'Одержувач', value: [lastName, firstName, middleName].filter(Boolean).join(' ') + `, ${receiver.phone}` },
    { label: 'Куди', value: [cityLabel, targetLabel].filter(Boolean).join(' — ') || '—' },
    { label: 'Опис', value: description },
    { label: 'Оголошена цінність', value: `${cost} грн` },
    { label: 'Вага / обʼєм / місць', value: `${weight || '—'} кг / ${volume} м³ / ${places}` },
    { label: 'Внутрішній номер', value: internalNo || '—' },
  ];
  if (!settingsProblem) {
    rows.push(
      { label: 'Відправник', value: `${settings.contactName ?? settings.senderName ?? ''}, ${settings.cityName ?? ''}, ${settings.warehouseName ?? ''}` },
      { label: 'Платник за доставку', value: `${settings.payerType === 'Recipient' ? 'Отримувач' : 'Відправник'}, ${settings.paymentMethod === 'NonCash' ? 'безготівка' : 'готівка'}` },
    );
  }

  const seats = p.places[0];
  const doc: PreparedTtn['doc'] = settingsProblem || problems.length > 0 || !phone ? null : {
    PayerType: settings.payerType === 'Recipient' ? 'Recipient' : 'Sender',
    PaymentMethod: settings.paymentMethod === 'NonCash' ? 'NonCash' : 'Cash',
    DateTime: kyivToday(),
    CargoType: weight > PARCEL_MAX_WEIGHT ? 'Cargo' : 'Parcel',
    ServiceType: serviceType,
    Weight: String(Math.max(0.1, weight)),
    VolumeGeneral: String(volume),
    SeatsAmount: String(places),
    Description: description,
    Cost: String(cost),
    ...(internalNo && { InfoRegClientBarcodes: internalNo }),
    CitySender: settings.cityRef!, Sender: settings.senderRef!, SenderAddress: settings.warehouseRef!,
    ContactSender: settings.contactRef!, SendersPhone: settings.contactPhone!,
    CityRecipient: cityRef, RecipientsPhone: phone,
    ...(serviceType === 'WarehousePostomat' && {
      OptionsSeat: [{
        volumetricWidth: String(Number(seats?.width) || 10), volumetricLength: String(Number(seats?.length) || 10),
        volumetricHeight: String(Number(seats?.height) || 10), weight: String(Math.max(0.1, weight)),
      }],
    }),
  };
  return {
    rows, problems, options, address, name, addressFound: !!target && (method !== 'address' || !!parsed.building), notConfigured: !!settingsProblem, doc, target,
    recipient: phone ? {
      firstName, lastName, middleName, phone,
    } : null,
  };
}

export async function planTtn(parcelId: string, address: TtnAddress): Promise<TtnPlan | null> {
  const p = await prisma.parcel.findFirst({ where: { id: parcelId, deletedAt: null }, select: PARCEL_SELECT });
  if (!p) return null;
  const { doc, recipient, target, ...plan } = await prepare(p, address);
  void doc; void recipient; void target;
  return plan;
}

export type CreateTtnResult =
  | { ok: true; ttn: string; estimatedDelivery: string | null; cost: number | null }
  | { ok: false; status: number; error: string };

const LOG_ACTION = 'create_ttn';
/** Скільки часу незавершена спроба не дає почати другу (подвійний клік, дві вкладки). */
const PENDING_MS = 90_000;

export async function createTtnForParcel(parcelId: string, userId: string, address: TtnAddress): Promise<CreateTtnResult> {
  const p = await prisma.parcel.findFirst({ where: { id: parcelId, deletedAt: null }, select: PARCEL_SELECT });
  if (!p) return { ok: false, status: 404, error: 'Посилку не знайдено' };
  const reason = ttnNotAllowedReason(p);
  if (reason) return { ok: false, status: 409, error: reason };
  const settings = await loadNpSettings();
  const settingsProblem = npSettingsProblem(settings);
  const apiKey = npSettingsApiKey(settings);
  if (settingsProblem || !apiKey) {
    return { ok: false, status: 409, error: `${settingsProblem}. Суперадмін вводить це в «Адміністрування → Нова пошта».` };
  }
  const plan = await prepare(p, address);
  if (!plan.doc || !plan.recipient || !plan.target) {
    return { ok: false, status: 422, error: plan.problems.join('; ') };
  }

  // Друга накладна на ту саму посилку — зайва оплата, тож спробу «бронюємо» під блокуванням рядка.
  const logId = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM parcels WHERE id = ${parcelId}::uuid FOR UPDATE`;
    const fresh = await tx.parcel.findUniqueOrThrow({ where: { id: parcelId }, select: { direction: true, status: true, npTtn: true } });
    if (ttnNotAllowedReason(fresh)) return null;
    const pending = await tx.npSyncLog.findFirst({
      where: { parcelId, action: LOG_ACTION, success: null, createdAt: { gt: new Date(Date.now() - PENDING_MS) } },
      select: { id: true },
    });
    if (pending) return null;
    const log = await tx.npSyncLog.create({ data: { parcelId, action: LOG_ACTION, requestPayload: { ...plan.doc } }, select: { id: true } });
    return log.id;
  });
  if (!logId) return { ok: false, status: 409, error: 'ТТН для цієї посилки вже створюється або створено — оновіть сторінку' };
  const finishLog = (data: Prisma.NpSyncLogUpdateInput) =>
    prisma.npSyncLog.update({ where: { id: logId }, data }).catch((e) => logger.error('np.log_failed', e, { parcelId }));
  const fail = async (status: number, error: string): Promise<CreateTtnResult> => {
    await finishLog({ success: false, errorMessage: error.slice(0, 1000) });
    return { ok: false, status, error };
  };

  // 1. Отримувач (і його адреса для кур'єрської доставки) у кабінеті НП.
  let recipientRef = '', contactRef = '', recipientAddress = '';
  try {
    const rec = await saveRecipient(apiKey, plan.recipient);
    if (!rec.success || !rec.data[0]) return await fail(422, `Нова пошта не прийняла Отримувача: ${await npErrorText(rec)}`);
    recipientRef = rec.data[0].Ref;
    contactRef = rec.data[0].ContactPerson?.data?.[0]?.Ref ?? '';
    if ('warehouseRef' in plan.target) recipientAddress = plan.target.warehouseRef;
    else {
      const a = await saveRecipientAddress(apiKey, { counterpartyRef: recipientRef, ...plan.target });
      if (!a.success || !a.data[0]) return await fail(422, `Нова пошта не прийняла адресу: ${await npErrorText(a)}`);
      recipientAddress = a.data[0].Ref;
    }
  } catch (e) {
    logger.error('np.recipient_failed', e, { parcelId });
    return fail(502, 'Нова пошта не відповідає. Накладну НЕ створено — спробуйте за хвилину.');
  }

  // 2. Накладна.
  let ttn = '', estimatedDelivery: string | null = null, cost: number | null = null;
  try {
    const res = await saveInternetDocument(apiKey, {
      ...plan.doc, Recipient: recipientRef, RecipientAddress: recipientAddress, ContactRecipient: contactRef,
    });
    const created = res.data?.[0];
    if (!res.success || !created?.IntDocNumber) return await fail(422, `Нова пошта не створила накладну: ${await npErrorText(res)}`);
    ttn = String(created.IntDocNumber);
    estimatedDelivery = created.EstimatedDeliveryDate || null;
    cost = Number(created.CostOnSite) || null;
    await finishLog({ success: true, responsePayload: JSON.parse(JSON.stringify(created)) });
  } catch (e) {
    logger.error('np.save_document_failed', e, { parcelId });
    // Запит пішов, відповіді немає: накладна могла створитись — наосліп не повторюємо.
    return fail(502, 'Нова пошта не відповіла вчасно. Перевірте в кабінеті Нової пошти, чи зʼявилась накладна: якщо так — впишіть її номер у посилку («+ ТТН»), якщо ні — натисніть кнопку ще раз.');
  }

  // 3. Номер — у посилку, статус «На Новій пошті».
  try {
    const previous = p.npTtn?.trim();
    await prisma.parcel.update({
      where: { id: parcelId },
      data: {
        npTtn: ttn,
        status: 'at_nova_poshta',
        statusHistory: {
          create: {
            status: 'at_nova_poshta', changedById: userId,
            notes: `Створено ТТН Нової пошти ${ttn}${previous ? ` (раніше в посилці було «${previous}»)` : ''}`,
          },
        },
      },
    });
  } catch (e) {
    logger.error('np.attach_failed', e, { parcelId, ttn });
    return { ok: false, status: 500, error: `Накладну створено (ТТН ${ttn}), але номер не записався в посилку. Впишіть його вручну («+ ТТН») — другу накладну не створюйте.` };
  }
  logger.audit('parcel.np_ttn_created', { parcelId, userId, ttn });
  return { ok: true, ttn, estimatedDelivery, cost };
}
