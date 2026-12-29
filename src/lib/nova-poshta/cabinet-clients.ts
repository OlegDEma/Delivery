import { npCall, npErrorText } from './client';
import { internationalFromDigits, normalizePhone } from '@/lib/utils/phone';

/**
 * ТЗ docx 27.12.26 (п.3): «перенести всі дані Клієнтів з нашого кабінету на Новій пошті в базу
 * цієї програми». Два джерела: адресна книга кабінету (контактні особи Отримувачів — ПІБ і
 * телефон, без обмеження в часі) і накладні (місто, відділення чи вулиця — НП зберігає їх лише
 * кілька місяців). Тут тільки читання кабінету і приведення даних до нашого вигляду.
 */
type Row = Record<string, unknown>;

export interface CabinetAddress {
  city: string;
  street: string | null;
  building: string | null;
  apartment: string | null;
  npWarehouseNum: string | null;
  /** Уточнення з накладної: під'їзд, поверх — або вулиця пункту без номера. */
  landmark: string | null;
}

export interface CabinetClient {
  phone: string;
  lastName: string;
  firstName: string;
  middleName: string | null;
}

/** Отримувач із накладної: та сама людина плюс адреса і дата (беремо адресу з найновішої). */
export interface CabinetWaybillClient extends CabinetClient { address: CabinetAddress | null; date: string }

export interface CabinetPage<T> { items: T[]; received: number; total: number }

const RETRY_DELAYS_MS = [1_500, 3_000, 6_000];

/** Читання кабінету. НП відхиляє часті запити («To many requests») — чекаємо і повторюємо. */
export async function readCabinet(apiKey: string, model: string, method: string, props: Row): Promise<{ data: Row[]; total: number }> {
  for (let attempt = 0; ; attempt++) {
    const res = await npCall<Row>(model, method, props, { apiKey });
    if (res.success) {
      const data = Array.isArray(res.data) ? res.data : [];
      return { data, total: Number(res.info?.totalCount) || data.length };
    }
    const busy = (res.errors ?? []).some((e) => /many requests/i.test(e));
    if (!busy || attempt >= RETRY_DELAYS_MS.length) throw new CabinetError(await npErrorText(res));
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}

/** Кабінет відповів відмовою — текст можна показати користувачу. */
export class CabinetError extends Error {}

const text = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/** «ПЕТРЕНКО-ІВАНЕНКО» → «Петренко-Іваненко»; самі риски й крапки («-») — порожньо. */
export function personName(raw: unknown): string {
  const s = text(raw);
  if (!/\p{L}/u.test(s)) return '';
  return s.replace(/[\p{L}'’ʼ`]+/gu, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}

/** Телефон кабінету («380671234567») → «+380671234567»; null — це не повний номер. */
export function cabinetPhone(raw: unknown): string | null {
  const digits = normalizePhone(text(raw).split(/[,;]/)[0]);
  if (/^380\d{9}$/.test(digits)) return `+${digits}`;
  if (/^0\d{9}$/.test(digits)) return `+38${digits}`;
  return digits.startsWith('380') ? null : internationalFromDigits(digits);
}

export function contactToClient(row: Row): CabinetClient | null {
  const phone = cabinetPhone(row.Phones);
  const lastName = personName(row.LastName);
  const firstName = personName(row.FirstName);
  if (!phone || (!lastName && !firstName)) return null;
  return { phone, lastName, firstName, middleName: personName(row.MiddleName) || null };
}

/** Групи Отримувачів кабінету: «Приватна особа» (тисячі людей) і організації. */
export async function loadRecipientGroups(apiKey: string): Promise<string[]> {
  const { data } = await readCabinet(apiKey, 'Counterparty', 'getCounterparties', { CounterpartyProperty: 'Recipient', Page: '1' });
  return data.map((r) => text(r.Ref)).filter(Boolean);
}

/** Сторінка адресної книги (НП віддає по 100 записів). */
export async function loadRecipientPage(apiKey: string, groupRef: string, page: number): Promise<CabinetPage<CabinetClient>> {
  const { data, total } = await readCabinet(apiKey, 'Counterparty', 'getCounterpartyContactPersons', { Ref: groupRef, Page: String(page) });
  return { items: data.map(contactToClient).filter((c): c is CabinetClient => c !== null), received: data.length, total };
}

const NP_POINT_RE = /^[^:№]*(?:відділення|поштомат|пункт)/i;
/** «… вул. 5А кв. 2 (3 під'їзд)»: будинок — перше число після типу вулиці. */
const STREET_TYPED_RE = /^(.*?(?:^|[\s(])(?:вул|просп|пров|бульв|б-р|пл|площа|шосе|наб|мікрорайон|проїзд|узвіз|тупик|майдан)(?:\.|(?=\s|,))),?\s*(\d[^\s,]*)(.*)$/i;
/** Без типу вулиці («Тестова 12», «Тестова вул., Село, 5») — перше число після назви. */
const STREET_PLAIN_RE = /^(.*?\p{L}[^\d]*?)[\s,]+(\d[^\s,]*)(.*)$/u;
const FLAT_RE = /^[\s,]*(?:буд\.?\s*)?(?:кв|оф)\.?\s*([^\s,]+)(.*)$/i;

/**
 * «Відділення №9 (до 30 кг): вул. …», «Поштомат "Нова Пошта" №1234: …» → номер (поштомат, як і у
 * формах програми, — теж у полі «Номер складу»); інакше це адреса кур'єрської доставки.
 */
export function waybillAddress(cityRaw: unknown, addressRaw: unknown): CabinetAddress | null {
  const city = text(cityRaw);
  if (!city) return null;
  const address = text(addressRaw);
  const empty: CabinetAddress = { city, street: null, building: null, apartment: null, npWarehouseNum: null, landmark: null };
  if (NP_POINT_RE.test(address)) {
    const number = address.match(/№\s*(\d+)/)?.[1] ?? null;
    return { ...empty, npWarehouseNum: number, landmark: number ? null : address };
  }
  const m = address.match(STREET_TYPED_RE) ?? address.match(STREET_PLAIN_RE);
  if (!m) return { ...empty, street: address || null };
  const flat = m[3].match(FLAT_RE);
  const rest = (flat ? flat[2] : m[3]).replace(/^[\s,()]+|[\s,()!]+$/g, '');
  return { ...empty, street: m[1].replace(/[\s,]+$/, ''), building: m[2], apartment: flat?.[1] ?? null, landmark: rest || null };
}

export function waybillToClient(row: Row): CabinetWaybillClient | null {
  const phone = cabinetPhone(row.RecipientContactPhone) ?? cabinetPhone(row.RecipientsPhone);
  // «Прізвище Ім'я По батькові» одним рядком.
  const [last = '', first = '', ...middle] = text(row.RecipientContactPerson).split(' ');
  const lastName = personName(last);
  const firstName = personName(first);
  if (!phone || (!lastName && !firstName)) return null;
  return {
    phone, lastName, firstName, middleName: personName(middle.join(' ')) || null,
    address: waybillAddress(row.CityRecipientDescription, row.RecipientAddressDescription), date: text(row.DateTime),
  };
}

/** Накладні за період (дд.мм.рррр, не більше трьох місяців — обмеження НП), по 100 на сторінку. */
export async function loadWaybillPage(apiKey: string, from: string, to: string, page: number): Promise<CabinetPage<CabinetWaybillClient>> {
  const { data, total } = await readCabinet(apiKey, 'InternetDocument', 'getDocumentList', {
    DateTimeFrom: from, DateTimeTo: to, Page: String(page), GetFullList: '0',
  });
  return { items: data.map(waybillToClient).filter((c): c is CabinetWaybillClient => c !== null), received: data.length, total };
}
