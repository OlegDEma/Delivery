import { npCall, npErrorText, type NPStreet, type NPWarehouse } from './client';

/**
 * ТЗ docx 23.12.26 (п.5): адреса Отримувача з нашої посилки (місто текстом + номер відділення
 * або вулиця) → коди довідників Нової пошти. Довідники НП віддає і без ключа API.
 *
 * Адреси вписують люди: «Львiв» з латинською «i», «1-ша Тестова» (у НП «1-а»), «Тестова обл.,
 * Приклад, …», «буд. 1/2 Кв. 3». Однозначний збіг беремо самі; сумнівний — ЗАВЖДИ на вибір
 * Працівника (помилка тут = посилка поїде не туди).
 */
export interface NpSettlement {
  ref: string;
  /** «м. Миколаїв, Львівська обл.» */
  label: string;
  /** CityRef для накладної. */
  cityRef: string;
  warehouses: number;
}

/** Варіант на вибір Працівника; ref повертається в запиті як choice. */
export interface NpOption { ref: string; label: string }

interface SettlementRow {
  Ref: string; Present: string; MainDescription: string; DeliveryCity: string; Warehouses: number | string;
  Area: string; Region: string;
}

export type ResolveResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; options?: NpOption[] };

const LATIN = 'ABCEHIKMOPTXYaceiopxyï';
const CYRILLIC = 'АВСЕНІКМОРТХУасеіорхуї';

/** Латинські літери-двійники всередині українського слова («Львiв») → кириличні. */
export function fixLookalikes(s: string): string {
  return s.replace(/[\p{L}'’ʼ-]+/gu, (word) => (
    /[а-яіїєґ]/i.test(word) ? [...word].map((ch) => { const i = LATIN.indexOf(ch); return i >= 0 ? CYRILLIC[i] : ch; }).join('') : word
  ));
}

const norm = (s: string) => fixLookalikes(s).toLowerCase().replace(/[’ʼ`‘]/g, "'").replace(/\s+/g, ' ').trim();

/** Паралельно, але не більше `size` запитів до НП одночасно. */
async function mapLimited<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(fn)));
  return out;
}

const AREA_RE = /(?:^|\s)(?:обл(?:асть)?|р-н|район|громада)(?:\.|\s|$)/i;

/** «м. Київ», «с. Іванівка, Одеська обл.», «Тестова обл., Приклад, …» → назва + уточнення. */
export function parseCityName(raw: string): { name: string; hint: string } {
  const parts = fixLookalikes(raw).split(/[,(]/).map((p) => p.trim()).filter(Boolean);
  const at = Math.max(0, parts.findIndex((p) => !AREA_RE.test(p)));
  const name = (parts[at] ?? '').replace(/^(?:місто|селище|село|смт|с-ще|м|с)(?:\.\s*|\s+)/i, '').trim();
  const hint = norm(parts.filter((_, i) => i !== at).join(' ').replace(/[)]/g, ' ').replace(/(?:обл(?:асть)?|р-н|район|громада)\.?/gi, ' '));
  return { name, hint };
}

/** Населені пункти України з точно такою назвою. */
async function findSettlements(rawCity: string): Promise<NpSettlement[]> {
  const { name, hint } = parseCityName(rawCity);
  if (name.length < 2) return [];
  const res = await npCall<{ Addresses: SettlementRow[] }>('AddressGeneral', 'searchSettlements', {
    CityName: name, Limit: '150', Page: '1',
  }, { keyOptional: true });
  if (!res.success) throw new Error(await npErrorText(res));
  let rows = (res.data[0]?.Addresses ?? []).filter((r) => norm(r.MainDescription) === norm(name) && r.DeliveryCity);
  if (hint) {
    const words = hint.split(' ').filter((w) => w.length > 3);
    const narrowed = rows.filter((r) => {
      const place = norm(`${r.Area} ${r.Region}`).split(' ');
      return words.some((w) => place.includes(w));
    });
    if (narrowed.length > 0) rows = narrowed;
  }
  return rows.map((r) => ({ ref: r.Ref, label: r.Present, cityRef: r.DeliveryCity, warehouses: Number(r.Warehouses) || 0 }));
}

const isCity = (s: NpSettlement) => /^м\.\s/.test(s.label);

/**
 * Чи можна взяти єдиний збіг без питань. «Львів, вул. Франка» знайшлась лише в СЕЛІ Львів на
 * Миколаївщині — а людина майже напевно мала на увазі місто: такий збіг лише пропонуємо.
 */
const safeAlone = (hit: NpSettlement, candidates: NpSettlement[]) => isCity(hit) || !candidates.some(isCity);

const unknownCity = (city: string) => ({ ok: false as const, error: `Нова пошта не знає населеного пункту «${city}»` });

/** Лише цифри номера: «25», «№25», «Відділення №25», «нова пошта 25». */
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

/** Відділення/поштомат НП за містом і номером. choice — код населеного пункту, вибраний Працівником. */
export async function resolveWarehouse(
  city: string, rawNumber: string | null | undefined, opts: { choice?: string | null; preferPostomat?: boolean } = {},
): Promise<ResolveResult<NpWarehouseTarget>> {
  const number = warehouseNumber(rawNumber);
  if (!number) return { ok: false, error: 'Не вказано номер відділення Нової пошти' };
  const all = await findSettlements(city);
  if (all.length === 0) return unknownCity(city);
  const chosen = opts.choice ? all.filter((s) => s.ref === opts.choice) : [];
  const withWarehouses = all.filter((s) => s.warehouses > 0);
  const candidates = chosen.length > 0 ? chosen : withWarehouses.length > 0 ? withWarehouses : all;
  // Однакові назви (Миколаїв у двох областях, десятки Іванівок) — лишаємо ті, де є такий номер.
  const hits = (await mapLimited(candidates, 10, async (settlement) => {
    const warehouse = await warehouseIn(settlement.cityRef, number, !!opts.preferPostomat);
    return warehouse ? { settlement, warehouse, postomat: isPostomat(warehouse) } : null;
  })).filter((h): h is NpWarehouseTarget => !!h);
  if (hits.length === 0) return { ok: false, error: `У «${parseCityName(city).name}» немає відділення Нової пошти №${number}` };
  if (hits.length > 1 || !safeAlone(hits[0].settlement, candidates)) {
    return {
      ok: false,
      error: hits.length > 1
        ? `Населених пунктів «${parseCityName(city).name}» з відділенням №${number} кілька — виберіть потрібний`
        : `У місті «${parseCityName(city).name}» немає відділення №${number}, є лише в іншому населеному пункті — перевірте адресу`,
      options: hits.map((h) => ({ ref: h.settlement.ref, label: `${h.settlement.label} — ${h.warehouse.Description}` })),
    };
  }
  return { ok: true, value: hits[0] };
}

// ── Вулиці ───────────────────────────────────────────────────────────────

/** Вид вулиці в запису людини → як він починається в довіднику НП. */
const STREET_KINDS: [RegExp, string][] = [
  [/(^|\s)(?:вулиця|вул)(?:\.|\s|$)/i, 'вул'],
  [/(^|\s)(?:проспект|просп|пр-т|пр-кт)(?:\.|\s|$)/i, 'просп'],
  [/(^|\s)(?:бульвар|бульв|б-р)(?:\.|\s|$)/i, 'бул'],
  [/(^|\s)(?:провулок|пров)(?:\.|\s|$)/i, 'пров'],
  [/(^|\s)(?:площа|пл)(?:\.|\s|$)/i, 'пл'],
  [/(^|\s)(?:узвіз)(?:\s|$)/i, 'узв'],
  [/(^|\s)(?:шосе)(?:\s|$)/i, 'шос'],
  [/(^|\s)(?:набережна|наб)(?:\.|\s|$)/i, 'наб'],
];

/** «1-ша», «1-а», «1» → «1»; ініціали й дужки (стара назва) відкидаємо. */
function streetTokens(s: string): string[] {
  return norm(s).replace(/\([^)]*\)/g, ' ').replace(/(\d+)\s*-\s*[а-яіїє]{1,3}(?=\s|$)/g, '$1')
    .split(/[\s.]+/).filter((t) => t.length > 1 || /\d/.test(t));
}

function parseStreet(raw: string): { name: string; kind: string | null } {
  let name = fixLookalikes(raw).trim();
  let kind: string | null = null;
  for (const [re, k] of STREET_KINDS) {
    if (re.test(name)) { kind = k; name = name.replace(re, ' ').trim(); break; }
  }
  return { name: name.replace(/\s+/g, ' '), kind };
}

/** Довідник НП шукає за ПОЧАТКОМ назви — пробуємо кілька написань. */
function streetQueries(name: string): string[] {
  const tokens = streetTokens(name);
  const words = tokens.filter((t) => !/^\d+$/.test(t));
  const num = tokens.find((t) => /^\d+$/.test(t));
  const rest = words.join(' ');
  return [...new Set([
    name,
    ...(num ? [`${num}-а ${rest}`, `${num}-я ${rest}`, `${num} ${rest}`, rest] : []),
    ...words.filter((w) => w.length > 3),
  ])].filter((q) => q.trim().length > 2);
}

/** Пошук НП за будь-яким словом назви: «Франка» → «Івана Франка», «Петра Франка». */
async function fullStreetNames(settlementRef: string, name: string): Promise<string[]> {
  const word = streetTokens(name).sort((a, b) => b.length - a.length)[0];
  if (!word || word.length < 3) return [];
  const res = await npCall<{ Addresses: { SettlementStreetDescription: string }[] }>('AddressGeneral', 'searchSettlementStreets', {
    SettlementRef: settlementRef, StreetName: word, Limit: '20',
  }, { keyOptional: true });
  return [...new Set((res.data ?? []).flatMap((d) => d.Addresses ?? []).map((a) => a.SettlementStreetDescription).filter(Boolean))].slice(0, 8);
}

export interface NpAddressTarget { settlement: NpSettlement; street: NPStreet }

/** Адресна доставка: вулиця з довідника НП. choice — «код населеного пункту|код вулиці». */
export async function resolveStreet(
  city: string, rawStreet: string | null | undefined, choice?: string | null,
): Promise<ResolveResult<NpAddressTarget>> {
  const { name, kind } = parseStreet(rawStreet ?? '');
  if (!name) return { ok: false, error: 'Не вказано вулицю Отримувача' };
  const all = await findSettlements(city);
  if (all.length === 0) return unknownCity(city);
  const [chosenSettlement, chosenStreet] = (choice ?? '').split('|');
  const picked = all.filter((s) => s.ref === chosenSettlement);
  const wanted = streetTokens(name);
  const wantedNum = wanted.find((t) => /^\d+$/.test(t));
  const candidates = picked.length > 0 ? picked : all;

  const found = (await mapLimited(candidates, 4, async (settlement) => {
    const search = async (queries: string[]) => {
      const lists = await mapLimited(queries, 4, (q) => npCall<NPStreet>('AddressGeneral', 'getStreet', {
        CityRef: settlement.cityRef, FindByString: q, Limit: '50', Page: '1',
      }, { keyOptional: true }));
      return lists.flatMap((l) => l.data ?? []).map((street) => {
        const t = streetTokens(street.Description);
        const covered = wanted.every((w) => t.includes(w));
        return { settlement, street, exact: covered && t.length === wanted.length, covered, num: t.find((x) => /^\d+$/.test(x)) };
      });
    };
    let hits = await search([name]);
    // Інші написання — лише коли прямого збігу немає (менше запитів до НП).
    if (!hits.some((h) => h.covered)) {
      hits = [...hits, ...await search([...new Set([...streetQueries(name), ...await fullStreetNames(settlement.ref, name)])].filter((q) => q !== name))];
    }
    return [...new Map(hits.map((h) => [h.street.Ref, h])).values()];
  })).flat();

  const byChoice = chosenStreet ? found.find((f) => f.street.Ref === chosenStreet && f.settlement.ref === chosenSettlement) : null;
  if (byChoice) return { ok: true, value: { settlement: byChoice.settlement, street: byChoice.street } };

  const pick = (list: typeof found) => {
    const sameKind = kind ? list.filter((f) => norm(f.street.StreetsType).startsWith(kind)) : [];
    return sameKind.length > 0 ? sameKind : list;
  };
  const exact = pick(found.filter((f) => f.exact));
  const covered = pick(found.filter((f) => f.covered));
  // Точний збіг лише в однойменному селі не ховає схожих вулиць міста («Франка» → «Івана Франка»).
  const best = exact.some((f) => safeAlone(f.settlement, candidates)) ? exact : covered;
  if (best.length === 1 && safeAlone(best[0].settlement, candidates)) return { ok: true, value: { settlement: best[0].settlement, street: best[0].street } };
  const similar = best.length > 0 ? best : found.filter((f) => !wantedNum || !f.num || f.num === wantedNum);
  if (similar.length === 0) return { ok: false, error: `Нова пошта не знайшла вулицю «${name}» у «${parseCityName(city).name}»` };
  return {
    ok: false,
    error: best.length > 1
      ? `Вулиць «${name}» у довіднику Нової пошти кілька — виберіть потрібну`
      : `Вулиці «${name}» у довіднику Нової пошти немає — виберіть схожу або уточніть назву`,
    options: similar.slice(0, 40).map((f) => ({
      ref: `${f.settlement.ref}|${f.street.Ref}`, label: `${f.street.StreetsType} ${f.street.Description} — ${f.settlement.label}`,
    })),
  };
}

/** «буд. 1/2  Кв. 3» → будинок 1/2, квартира 3. */
export function parseBuilding(rawBuilding: string | null | undefined, rawFlat: string | null | undefined): { building: string; flat: string } {
  const b = (rawBuilding ?? '').trim();
  const flatRe = /(?:^|[\s,;])(?:кв(?:артира)?)\.?\s*(\S+)\s*$/i;
  const inBuilding = flatRe.exec(b)?.[1] ?? '';
  const flat = (rawFlat ?? '').trim().replace(/^кв(?:артира)?\.?\s*/i, '') || inBuilding;
  return { building: b.replace(flatRe, '').replace(/^(?:будинок|буд|б)\.?\s*(?=\d)/i, '').replace(/[\s,;]+$/, '').trim(), flat };
}
