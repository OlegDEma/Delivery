import { npCall, npErrorText, type NPStreet, type NPWarehouse } from './client';

/**
 * ТЗ docx 23.12.26 (п.5): адреса Отримувача з нашої посилки (місто текстом + номер відділення
 * або вулиця) → коди довідників Нової пошти. Довідники НП віддає і без ключа API.
 */
export interface NpSettlement {
  /** Код населеного пункту — ним Працівник уточнює, котрий із однакових назв мається на увазі. */
  ref: string;
  /** «м. Миколаїв, Львівська обл.» */
  label: string;
  /** CityRef для накладної. */
  cityRef: string;
  warehouses: number;
}

interface SettlementRow {
  Ref: string; Present: string; MainDescription: string; DeliveryCity: string; Warehouses: number | string;
  Area: string; Region: string;
}

export type ResolveResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; options?: NpSettlement[] };

const norm = (s: string) => s.toLowerCase().replace(/[’ʼ`‘]/g, "'").replace(/\s+/g, ' ').trim();

/** «м. Київ», «с. Іванівка, Одеська обл.» → назва + уточнення після коми. */
export function parseCityName(raw: string): { name: string; hint: string } {
  const [first, ...rest] = raw.split(/[,(]/);
  const name = first.replace(/^\s*(?:м|с|смт|селище|село|місто|с-ще)\.?\s+/i, '').trim();
  const hint = norm(rest.join(' ').replace(/[)]/g, ' ').replace(/(?:обл(?:асть)?|р-н|район)\.?/gi, ' '));
  return { name, hint };
}

/** Населений пункт України за назвою. Кілька однакових назв — повертаємо варіанти на вибір. */
async function findSettlements(rawCity: string): Promise<NpSettlement[]> {
  const { name, hint } = parseCityName(rawCity);
  if (name.length < 2) return [];
  const res = await npCall<{ Addresses: SettlementRow[] }>('AddressGeneral', 'searchSettlements', {
    CityName: name, Limit: '100', Page: '1',
  }, { keyOptional: true });
  if (!res.success) throw new Error(await npErrorText(res));
  let rows = (res.data[0]?.Addresses ?? []).filter((r) => norm(r.MainDescription) === norm(name) && r.DeliveryCity);
  if (hint) {
    const words = hint.split(' ').filter((w) => w.length > 2);
    const narrowed = rows.filter((r) => words.some((w) => norm(`${r.Area} ${r.Region}`).includes(w)));
    if (narrowed.length > 0) rows = narrowed;
  }
  return rows.map((r) => ({ ref: r.Ref, label: r.Present, cityRef: r.DeliveryCity, warehouses: Number(r.Warehouses) || 0 }));
}

/** Лише цифри номера: «25», «№25», «Відділення №25». */
export function warehouseNumber(raw: string | null | undefined): string | null {
  const m = /№\s*(\d+)/.exec(raw ?? '') ?? /(\d+)/.exec(raw ?? '');
  return m ? String(Number(m[1])) : null;
}

const isPostomat = (w: NPWarehouse) => /postomat/i.test(w.CategoryOfWarehouse ?? '') || /поштомат/i.test(w.Description);

async function warehouseIn(cityRef: string, number: string, preferPostomat: boolean): Promise<NPWarehouse | null> {
  const res = await npCall<NPWarehouse>('AddressGeneral', 'getWarehouses', { CityRef: cityRef, WarehouseId: number }, { keyOptional: true });
  if (!res.success) throw new Error(await npErrorText(res));
  const exact = res.data.filter((w) => String(w.Number) === number);
  return exact.find((w) => isPostomat(w) === preferPostomat) ?? exact[0] ?? null;
}

export interface NpWarehouseTarget { settlement: NpSettlement; warehouse: NPWarehouse; postomat: boolean }

/** Відділення/поштомат НП за містом і номером. */
export async function resolveWarehouse(
  city: string, rawNumber: string | null | undefined, opts: { settlementRef?: string | null; preferPostomat?: boolean } = {},
): Promise<ResolveResult<NpWarehouseTarget>> {
  const number = warehouseNumber(rawNumber);
  if (!number) return { ok: false, error: 'Не вказано номер відділення Нової пошти' };
  const all = await findSettlements(city);
  if (all.length === 0) return { ok: false, error: `Нова пошта не знає населеного пункту «${city}»` };
  let candidates = opts.settlementRef ? all.filter((s) => s.ref === opts.settlementRef) : all.filter((s) => s.warehouses > 0);
  if (candidates.length === 0) candidates = all;
  // Однакові назви (Миколаїв у двох областях) — лишаємо ті, де є відділення з таким номером.
  const hits = (await Promise.all(candidates.slice(0, 15).map(async (settlement) => {
    const warehouse = await warehouseIn(settlement.cityRef, number, !!opts.preferPostomat);
    return warehouse ? { settlement, warehouse, postomat: isPostomat(warehouse) } : null;
  }))).filter((h): h is NpWarehouseTarget => !!h);
  if (hits.length === 0) return { ok: false, error: `У «${city}» немає відділення Нової пошти №${number}` };
  if (hits.length > 1) {
    return {
      ok: false,
      error: `Населених пунктів «${parseCityName(city).name}» з відділенням №${number} кілька — виберіть потрібний`,
      options: hits.map((h) => h.settlement),
    };
  }
  return { ok: true, value: hits[0] };
}

export interface NpAddressTarget { settlement: NpSettlement; street: NPStreet }

/** Адресна доставка: вулиця з довідника НП. */
export async function resolveStreet(
  city: string, rawStreet: string | null | undefined, settlementRef?: string | null,
): Promise<ResolveResult<NpAddressTarget>> {
  const street = (rawStreet ?? '').replace(/^\s*(?:вул(?:иця)?|просп(?:ект)?|пр-т|бульв(?:ар)?|б-р|пров(?:улок)?|пл(?:оща)?)\.?\s+/i, '').trim();
  if (!street) return { ok: false, error: 'Не вказано вулицю Отримувача' };
  const all = await findSettlements(city);
  if (all.length === 0) return { ok: false, error: `Нова пошта не знає населеного пункту «${city}»` };
  let candidates = settlementRef ? all.filter((s) => s.ref === settlementRef) : all;
  if (candidates.length === 0) candidates = all;
  const hits = (await Promise.all(candidates.slice(0, 15).map(async (settlement) => {
    const res = await npCall<NPStreet>('AddressGeneral', 'getStreet', { CityRef: settlement.cityRef, FindByString: street, Limit: '50', Page: '1' }, { keyOptional: true });
    const match = res.data.find((s) => norm(s.Description) === norm(street)) ?? (res.data.length === 1 ? res.data[0] : null);
    return match ? { settlement, street: match } : null;
  }))).filter((h): h is NpAddressTarget => !!h);
  if (hits.length === 0) return { ok: false, error: `Нова пошта не знайшла вулицю «${street}» у «${city}»` };
  if (hits.length > 1) {
    return { ok: false, error: `Населених пунктів «${parseCityName(city).name}» кілька — виберіть потрібний`, options: hits.map((h) => h.settlement) };
  }
  return { ok: true, value: hits[0] };
}
