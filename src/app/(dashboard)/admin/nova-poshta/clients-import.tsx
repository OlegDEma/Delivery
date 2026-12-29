'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import type { CabinetClient, CabinetPage, CabinetWaybillClient } from '@/lib/nova-poshta/cabinet-clients';

/**
 * ТЗ docx 27.12.26 (п.3): перенесення Клієнтів із кабінету Нової пошти. Спершу лише читаємо і
 * показуємо, що буде перенесено; у базу пишемо тільки після підтвердження.
 */
type Found = CabinetClient & Partial<CabinetWaybillClient> & { exists: boolean };

const API = '/api/admin/nova-poshta/clients';
const BATCH = 200;
/** Запобіжник від нескінченного читання (сторінка — 100 записів). */
const MAX_PAGES = 1000;
const PREVIEW_STEP = 20;
/** Накладні НП зберігає кілька місяців; йдемо назад, доки два місяці поспіль не стануть порожні. */
const WINDOW_DAYS = 30;
const MAX_WINDOWS = 24;

const dmy = (d: Date) => `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init).catch(() => null);
  const data = await res?.json().catch(() => null);
  if (!res?.ok || !data) throw new Error(data?.error || 'Немає звʼязку з сервером. Спробуйте ще раз.');
  return data as T;
}

function addressLine(c: Found): string {
  const a = c.address;
  if (!a) return '';
  if (a.npWarehouseNum) return `${a.city}, НП №${a.npWarehouseNum}`;
  return [a.city, [a.street, a.building].filter(Boolean).join(' '), a.apartment && `кв. ${a.apartment}`, a.landmark].filter(Boolean).join(', ');
}

export function NpClientsImport() {
  const [found, setFound] = useState<Found[] | null>(null);
  const [skippedRows, setSkippedRows] = useState(0);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [withoutLastName, setWithoutLastName] = useState(true);
  const [shown, setShown] = useState(PREVIEW_STEP);
  const [confirm, setConfirm] = useState(false);
  const [imported, setImported] = useState<number | null>(null);
  const busyRef = useRef(false);

  async function run(job: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setError('');
    try { await job(); } catch (e) { setError(e instanceof Error ? e.message : 'Сталася помилка'); }
    busyRef.current = false;
    setProgress('');
  }

  const preview = () => run(async () => {
    setFound(null); setImported(null); setShown(PREVIEW_STEP);
    const byPhone = new Map<string, Found>();
    let skipped = 0;

    // 1. Адресна книга: ПІБ і телефони за весь час. Читаємо до порожньої сторінки: «усього» НП
    // занижує (писала 4950, а записів було майже 13 тисяч), і неповні сторінки трапляються посередині.
    setProgress('Читаю адресну книгу…');
    const { groups } = await request<{ groups: string[] }>(API);
    let read = 0;
    for (const group of groups) {
      for (let page = 1; page <= MAX_PAGES; page++) {
        const r = await request<CabinetPage<Found>>(`${API}?${new URLSearchParams({ group, page: String(page) })}`);
        if (r.received === 0) break;
        read += r.received;
        skipped += r.received - r.items.length;
        for (const c of r.items) {
          const prev = byPhone.get(c.phone);
          // Один телефон записаний кілька разів — лишаємо запис із прізвищем.
          if (!prev || (!prev.lastName && c.lastName)) byPhone.set(c.phone, c);
        }
        setProgress(`Читаю адресну книгу: ${read}`);
      }
    }

    // 2. Накладні: остання адреса кожного Отримувача (і ті, кого немає в адресній книзі).
    let docs = 0;
    let emptyWindows = 0;
    const to = new Date();
    for (let w = 0; w < MAX_WINDOWS && emptyWindows < 2; w++) {
      const from = new Date(to);
      from.setDate(from.getDate() - WINDOW_DAYS);
      let count = 0;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const r = await request<CabinetPage<Found>>(`${API}?${new URLSearchParams({ from: dmy(from), to: dmy(to), page: String(page) })}`);
        if (r.received === 0) break;
        count += r.received;
        docs += r.received;
        for (const c of r.items) {
          const prev = byPhone.get(c.phone);
          if (!prev) byPhone.set(c.phone, c);
          else if (c.address && (c.date ?? '') > (prev.date ?? '')) {
            // Прізвище з накладної — лише якщо це та сама людина (телефон буває один на сімʼю).
            const lastName = prev.lastName || (prev.firstName === c.firstName ? c.lastName : '');
            byPhone.set(c.phone, { ...prev, lastName, address: c.address, date: c.date });
          }
        }
        setProgress(`Читаю адреси з накладних: ${docs}`);
      }
      emptyWindows = count === 0 ? emptyWindows + 1 : 0;
      to.setTime(from.getTime());
      to.setDate(to.getDate() - 1);
    }

    setSkippedRows(skipped);
    setFound([...byPhone.values()].sort((a, b) => Number(!a.lastName) - Number(!b.lastName)
      || a.lastName.localeCompare(b.lastName, 'uk') || a.firstName.localeCompare(b.firstName, 'uk')));
  });

  const fresh = (found ?? []).filter((c) => !c.exists);
  const nameless = fresh.filter((c) => !c.lastName).length;
  const selected = withoutLastName ? fresh : fresh.filter((c) => c.lastName);

  const importAll = () => run(async () => {
    setConfirm(false);
    let done = 0;
    const saved = new Set<string>();
    try {
      for (let i = 0; i < selected.length; i += BATCH) {
        setProgress(`Переношу: ${i} з ${selected.length}`);
        const clients = selected.slice(i, i + BATCH).map(({ phone, lastName, firstName, middleName, address }) => ({ phone, lastName, firstName, middleName, address }));
        const r = await request<{ imported: number }>(API, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clients }),
        });
        done += r.imported;
        clients.forEach((c) => saved.add(c.phone));
      }
    } finally {
      // Навіть якщо обірвалося посередині — показуємо, скільки вже перенесено.
      setImported(done);
      setFound((list) => list?.map((c) => (saved.has(c.phone) ? { ...c, exists: true } : c)) ?? null);
    }
  });

  return (
    <Card>
      <CardHeader className="py-3 px-4"><CardTitle className="text-base">Перенести клієнтів із Нової пошти</CardTitle></CardHeader>
      <CardContent className="px-4 pb-4 pt-0 space-y-3 text-sm">
        <p className="text-gray-600">
          Програма прочитає адресну книгу кабінету (ПІБ і телефони Отримувачів) та накладні за останні місяці
          (місто, відділення чи вулиця). Спершу побачите, кого буде перенесено. Клієнтів, які вже є в програмі,
          перенесення не змінює; нові матимуть позначку «З Нової пошти».
        </p>
        <Button variant={found ? 'outline' : 'default'} disabled={!!progress} onClick={preview}>
          {found ? 'Прочитати ще раз' : 'Прочитати кабінет'}
        </Button>
        {progress && <div role="status" className="text-blue-700">{progress}</div>}
        {error && <div role="alert" className="rounded border border-red-300 bg-red-50 text-red-800 px-3 py-2">{error}</div>}
        {imported !== null && (
          <div role="status" className="rounded border border-green-300 bg-green-50 text-green-900 px-3 py-2">Перенесено клієнтів: {imported}.</div>
        )}
        {found && (
          <>
            <ul className="space-y-0.5">
              <li>У кабінеті: <b>{found.length}</b> різних номерів телефону</li>
              <li>Уже є в програмі: <b>{found.length - fresh.length}</b></li>
              <li>Нових: <b>{fresh.length}</b>, з них з адресою: <b>{fresh.filter((c) => c.address).length}</b></li>
              {skippedRows > 0 && <li>Пропущено записів без повного телефону або імені: <b>{skippedRows}</b></li>}
            </ul>
            {nameless > 0 && (
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5" checked={withoutLastName} disabled={!!progress} onChange={(e) => setWithoutLastName(e.target.checked)} />
                <span>Переносити й тих, у кого в Новій пошті немає прізвища ({nameless})</span>
              </label>
            )}
            {selected.length > 0 && (
              <>
                <div className="rounded border divide-y">
                  {selected.slice(0, shown).map((c) => (
                    <div key={c.phone} className="px-3 py-1.5">
                      <div className="flex justify-between gap-3">
                        <span className="font-medium min-w-0 break-words">{[c.lastName, c.firstName, c.middleName].filter(Boolean).join(' ')}</span>
                        <span className="text-gray-600 whitespace-nowrap">{c.phone}</span>
                      </div>
                      {c.address && <div className="text-xs text-gray-500">{addressLine(c)}</div>}
                    </div>
                  ))}
                </div>
                {selected.length > shown && (
                  <Button variant="outline" size="sm" onClick={() => setShown((n) => n + PREVIEW_STEP * 5)}>Показати ще (усього {selected.length})</Button>
                )}
                <div><Button disabled={!!progress} onClick={() => setConfirm(true)}>Перенести клієнтів: {selected.length}</Button></div>
              </>
            )}
          </>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirm}
        title={`Перенести клієнтів: ${selected.length}?`}
        description="Вони зʼявляться в розділі «Клієнти» з позначкою «З Нової пошти». Наявних клієнтів це не змінить."
        confirmLabel="Перенести"
        onConfirm={importAll}
        onCancel={() => setConfirm(false)}
      />
    </Card>
  );
}
