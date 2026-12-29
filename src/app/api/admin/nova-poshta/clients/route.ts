import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/guards';
import { ROLES } from '@/lib/constants/roles';
import { npCall } from '@/lib/nova-poshta/client';
import { loadNpSettings, npSettingsApiKey } from '@/lib/nova-poshta/settings';

export const maxDuration = 60;

/**
 * ТЗ docx 27.12.26 (п.3): «Як можливо перенести всі дані Клієнтів з нашого кабінету на Новій
 * пошті в базу цієї програми?» Перший крок — лише читання: які поля, скільки записів і за який
 * час віддає кабінет. Самих даних не повертаємо: тільки назви полів, кількості й форму значення
 * («Аааа Аааа», «999999999999»). У базу нічого не пише.
 */

type Row = Record<string, unknown>;

/** Форма значення без самого значення: літери → «а»/«А», цифри → «9». */
const shape = (v: unknown) => (typeof v === 'object' ? Array.isArray(v) ? 'array' : 'object' : String(v)
  .slice(0, 60).replace(/\p{Lu}/gu, 'А').replace(/\p{Ll}/gu, 'а').replace(/\d/g, '9'));

function describe(rows: Row[]) {
  const fields: Record<string, { filled: number; shape: string }> = {};
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      fields[k] ??= { filled: 0, shape: '' };
      if (v === null || v === undefined || v === '') continue;
      fields[k].filled++;
      fields[k].shape ||= shape(v);
    }
  }
  return fields;
}

const dmy = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`;

export async function GET() {
  const guard = await requireRole([ROLES.SUPER_ADMIN]);
  if (!guard.ok) return guard.response;
  const apiKey = npSettingsApiKey(await loadNpSettings());
  if (!apiKey) return NextResponse.json({ error: 'Кабінет Нової пошти не підключено' }, { status: 422 });

  const ask = async (model: string, method: string, props: Record<string, unknown>) => {
    const started = Date.now();
    try {
      const r = await npCall<Row>(model, method, props, { apiKey });
      const data = Array.isArray(r.data) ? r.data : [];
      return { data, summary: { ok: r.success, count: data.length, total: r.info?.totalCount, errors: r.errors, warnings: r.warnings, ms: Date.now() - started } };
    } catch (e) {
      return { data: [] as Row[], summary: { ok: false, count: 0, errors: [e instanceof Error ? e.name : 'error'], ms: Date.now() - started } };
    }
  };

  const recipients = await ask('Counterparty', 'getCounterparties', { CounterpartyProperty: 'Recipient', Page: '1' });
  const people = await Promise.all(recipients.data.slice(0, 3).map(async (c) => {
    const [persons, addresses] = await Promise.all([
      ask('Counterparty', 'getCounterpartyContactPersons', { Ref: c.Ref, Page: '1' }),
      ask('Counterparty', 'getCounterpartyAddresses', { Ref: c.Ref, CounterpartyProperty: 'Recipient' }),
    ]);
    return {
      persons: { ...persons.summary, fields: describe(persons.data) },
      addresses: { ...addresses.summary, fields: describe(addresses.data) },
    };
  }));

  const now = Date.now();
  const DAY = 86_400_000;
  const windows = await Promise.all([0, 2, 3, 6, 12, 24].map(async (monthsBack) => {
    const to = new Date(now - monthsBack * 30 * DAY);
    const from = new Date(to.getTime() - 30 * DAY);
    const r = await ask('InternetDocument', 'getDocumentList', { DateTimeFrom: dmy(from), DateTimeTo: dmy(to), Page: '1', GetFullList: '0' });
    return { monthsBack, ...r.summary, fields: monthsBack === 0 || monthsBack === 6 ? describe(r.data) : undefined };
  }));
  const year = await ask('InternetDocument', 'getDocumentList', { DateTimeFrom: dmy(new Date(now - 365 * DAY)), DateTimeTo: dmy(new Date(now)), Page: '1', GetFullList: '1' });

  return NextResponse.json({
    recipients: { ...recipients.summary, fields: describe(recipients.data) }, people, windows, fullYear: year.summary,
  });
}
