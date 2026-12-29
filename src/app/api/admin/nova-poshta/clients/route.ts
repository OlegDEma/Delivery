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

  /** НП відхиляє одночасні запити списку накладних («To many requests») — питаємо по одному. */
  const askDocs = async (props: Record<string, unknown>) => {
    let r = await ask('InternetDocument', 'getDocumentList', props);
    for (let i = 0; i < 3 && r.summary.errors?.some((e) => /many requests/i.test(e)); i++) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      r = await ask('InternetDocument', 'getDocumentList', props);
    }
    return r;
  };

  const now = Date.now();
  const DAY = 86_400_000;
  const windows = [];
  for (const monthsBack of [0, 3, 6, 12, 24, 36]) {
    const to = new Date(now - monthsBack * 30 * DAY);
    const from = new Date(to.getTime() - 30 * DAY);
    const r = await askDocs({ DateTimeFrom: dmy(from), DateTimeTo: dmy(to), Page: '1', GetFullList: '0' });
    windows.push({
      monthsBack, ...r.summary, fields: monthsBack === 0 ? describe(r.data) : undefined,
      // Як записано адресу Отримувача: відділення, поштомат, пункт чи вулиця — лише кількості.
      addressKinds: Object.fromEntries(['Відділення', 'Поштомат', 'Пункт', 'вул'].map((k) => [k, r.data.filter((d) =>
        Object.entries(d).some(([f, v]) => /recipient/i.test(f) && /address/i.test(f) && typeof v === 'string' && v.includes(k))).length])),
    });
  }
  const year = await askDocs({ DateTimeFrom: dmy(new Date(now - 365 * DAY)), DateTimeTo: dmy(new Date(now)), Page: '1', GetFullList: '1' });
  return NextResponse.json({ windows, fullYear: year.summary });
}
