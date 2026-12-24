'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Loader2, Truck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

interface Settlement { ref: string; label: string }
interface Plan {
  rows: { label: string; value: string }[];
  problems: string[];
  settlementOptions: Settlement[];
  notConfigured: boolean;
  canConfigure: boolean;
}

/**
 * ТЗ docx 23.12.26 (п.5): посилка «На складі у Львові» → «натиснувши на одну кнопку, передати всі
 * існуючі дані нашої посилки в кабінет Нової пошти, створити там ТТН і номер прикріпити».
 * Поруч із кнопкою — ті самі дані, що підуть у накладну: Працівник бачить їх ДО натискання,
 * тож окреме вікно підтвердження (другий клік) не потрібне.
 */
export function NpTtnCreate({ parcelId, version, onCreated }: {
  parcelId: string;
  /** Змінюється, коли змінились дані посилки, — підсумок перечитуємо. */
  version: string;
  onCreated: () => void;
}) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [loadError, setLoadError] = useState('');
  const [settlementRef, setSettlementRef] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);

  const load = useCallback(async (ref: string) => {
    try {
      const res = await fetch(`/api/nova-poshta/ttn?parcelId=${parcelId}${ref ? `&settlementRef=${encodeURIComponent(ref)}` : ''}`);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) { setLoadError(data?.error || 'Не вдалося підготувати дані для Нової пошти'); return; }
      setLoadError('');
      setPlan((prev) => ({
        ...data,
        // Варіанти міст лишаємо на екрані й після вибору — щоб можна було передумати.
        settlementOptions: data.settlementOptions.length > 0 ? data.settlementOptions : (ref ? prev?.settlementOptions ?? [] : []),
      }));
    } catch {
      setLoadError('Немає звʼязку з сервером');
    }
  }, [parcelId]);

  useEffect(() => { void load(settlementRef); }, [load, settlementRef, version]);

  async function create() {
    if (busy.current) return;
    busy.current = true;
    setCreating(true);
    setError('');
    try {
      const res = await fetch('/api/nova-poshta/ttn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parcelId, settlementRef: settlementRef || null }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ttn) {
        toast.success(`Створено ТТН ${data.ttn}. Статус посилки — «На Новій пошті».`, { duration: 10_000 });
        onCreated();
      } else {
        setError(data?.error || 'Не вдалося створити ТТН. Оновіть сторінку і перевірте, чи не зʼявився номер.');
      }
    } catch {
      setError('Звʼязок обірвався. Оновіть сторінку: якщо номера ТТН немає, перевірте кабінет Нової пошти перед повтором.');
    } finally {
      busy.current = false;
      setCreating(false);
    }
  }

  const blocked = !plan || plan.notConfigured || plan.problems.length > 0;
  return (
    <div className="mt-3 rounded-lg border border-red-200 bg-red-50/50 p-3 space-y-2">
      <div className="text-sm font-semibold">Відправити Новою поштою</div>
      {loadError && (
        <p className="text-sm text-red-700">
          {loadError}{' '}
          <button type="button" className="underline" onClick={() => load(settlementRef)}>Спробувати ще раз</button>
        </p>
      )}
      {!plan && !loadError && <p className="text-sm text-gray-500">Готуємо дані накладної…</p>}
      {plan && (
        <>
          <dl className="text-sm grid grid-cols-1 sm:grid-cols-[max-content_1fr] sm:gap-x-3 gap-y-0.5">
            {plan.rows.map((r) => (
              <div key={r.label} className="contents">
                <dt className="text-gray-500 text-xs sm:text-sm">{r.label}</dt>
                <dd className="text-gray-900 break-words mb-1 sm:mb-0">{r.value}</dd>
              </div>
            ))}
          </dl>
          {plan.problems.length > 0 && (
            <div className="text-sm text-amber-900 bg-amber-50 border border-amber-300 rounded px-2 py-1.5">
              <div className="font-medium">Щоб створити ТТН, виправте в посилці:</div>
              <ul className="list-disc pl-5">{plan.problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}
          {plan.settlementOptions.length > 0 && (
            <label className="block text-sm">
              <span className="text-gray-600">Населений пункт Отримувача</span>
              <select
                value={settlementRef}
                onChange={(e) => setSettlementRef(e.target.value)}
                className="mt-1 block w-full rounded-md border border-gray-300 bg-white px-2 py-2 text-sm"
              >
                <option value="">— виберіть —</option>
                {plan.settlementOptions.map((s) => <option key={s.ref} value={s.ref}>{s.label}</option>)}
              </select>
            </label>
          )}
          {plan.notConfigured && (
            <p className="text-sm text-amber-900 bg-amber-50 border border-amber-300 rounded px-2 py-1.5">
              Кабінет Нової пошти ще не підключено.{' '}
              {plan.canConfigure
                ? <Link href="/admin/nova-poshta" className="text-blue-700 underline">Підключити в «Адміністрування → Нова пошта»</Link>
                : 'Це робить Суперадмін в «Адміністрування → Нова пошта».'}
            </p>
          )}
        </>
      )}
      {error && <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-300 rounded px-2 py-1.5">{error}</p>}
      <Button type="button" onClick={create} disabled={blocked || creating} className="w-full sm:w-auto">
        {creating ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <Truck className="w-4 h-4 mr-1.5" />}
        {creating ? 'Створюємо ТТН…' : 'Створити ТТН Нової пошти'}
      </Button>
    </div>
  );
}
