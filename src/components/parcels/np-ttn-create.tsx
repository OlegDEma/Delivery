'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Loader2, Truck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface Option { ref: string; label: string }
type Address = Partial<Record<'choice' | 'city' | 'warehouse' | 'street' | 'building' | 'flat' | 'lastName' | 'firstName', string>>;
interface Plan {
  rows: { label: string; value: string }[];
  problems: string[];
  options: Option[];
  addressFound: boolean;
  address: { method: 'warehouse' | 'street'; city: string; warehouse: string; street: string; building: string; flat: string } | null;
  name: { lastName: string; firstName: string } | null;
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
  // Уточнена адреса: вибраний варіант і/або виправлені поля.
  const [address, setAddress] = useState<Address>({});
  const [form, setForm] = useState<Plan['address']>(null);
  const [name, setName] = useState<Plan['name']>(null);
  const [searching, setSearching] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);

  const load = useCallback(async (a: Address) => {
    setSearching(true);
    try {
      const res = await fetch(`/api/nova-poshta/ttn?${new URLSearchParams({ parcelId, ...a })}`);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) { setLoadError(data?.error || 'Не вдалося підготувати дані для Нової пошти'); return; }
      setLoadError('');
      setPlan((prev) => ({
        ...data,
        // Варіанти лишаємо на екрані й після вибору — щоб можна було передумати.
        options: data.options.length > 0 ? data.options : (a.choice ? prev?.options ?? [] : []),
      }));
      setForm(data.address);
      setName(data.name);
    } catch {
      setLoadError('Немає звʼязку з сервером');
    } finally {
      setSearching(false);
    }
  }, [parcelId]);

  useEffect(() => { void load(address); }, [load, address, version]);

  async function create() {
    if (busy.current) return;
    busy.current = true;
    setCreating(true);
    setError('');
    try {
      const res = await fetch('/api/nova-poshta/ttn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parcelId, ...address }),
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

  // Поля змінили, але «Перевірити» не натиснули: у накладну пішли б старі дані.
  const addressChanged = !!form && !!plan?.address && (Object.keys(form) as (keyof typeof form)[]).some((k) => form[k].trim() !== plan.address?.[k].trim());
  const unsaved = addressChanged
    || (!!name && !!plan?.name && (name.lastName.trim() !== plan.name.lastName.trim() || name.firstName.trim() !== plan.name.firstName.trim()));
  const showAddress = !!form && !!plan && (!plan.addressFound || Object.keys(address).some((k) => !['choice', 'lastName', 'firstName'].includes(k)));
  const blocked = !plan || searching || unsaved || plan.notConfigured || plan.problems.length > 0;
  return (
    <div className="mt-3 rounded-lg border border-red-200 bg-red-50/50 p-3 space-y-2">
      <div className="text-sm font-semibold">Відправити Новою поштою</div>
      {loadError && (
        <p className="text-sm text-red-700">
          {loadError}{' '}
          <button type="button" className="underline" onClick={() => load(address)}>Спробувати ще раз</button>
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
              <div className="font-medium">Щоб створити ТТН, виправте:</div>
              <ul className="list-disc pl-5">{plan.problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}
          {plan.options.length > 0 && (
            <label className="block text-sm">
              <span className="text-gray-600">Адреса в довіднику Нової пошти</span>
              <select
                value={address.choice ?? ''}
                onChange={(e) => setAddress((a) => {
                  const { choice, ...rest } = a;
                  void choice;
                  return e.target.value ? { ...rest, choice: e.target.value } : rest;
                })}
                className="mt-1 block w-full rounded-md border border-gray-300 bg-white px-2 py-2 text-sm"
              >
                <option value="">— виберіть —</option>
                {plan.options.map((s) => <option key={s.ref} value={s.ref}>{s.label}</option>)}
              </select>
            </label>
          )}
          {/* Адресу записано не так, як у довіднику НП, — уточнюємо тут, посилка не змінюється. */}
          {(showAddress || name) && (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                setAddress((prev) => {
                  // Адресу не чіпали — вибраний вище варіант лишається; змінили — шукаємо заново.
                  const { lastName, firstName, ...same } = prev;
                  void lastName; void firstName;
                  const next: Address = !form || !addressChanged ? same : form.method === 'street'
                    ? { city: form.city, street: form.street, building: form.building, flat: form.flat }
                    : { city: form.city, warehouse: form.warehouse };
                  return { ...next, ...(name ?? {}) };
                });
              }}
            >
              <div className="text-sm text-gray-600">Уточнити дані для накладної:</div>
              {name && (
                <div className="flex flex-wrap gap-2">
                  <Input className="flex-1 min-w-36 bg-white" aria-label="Прізвище кирилицею" placeholder="Прізвище" value={name.lastName} onChange={(e) => setName({ ...name, lastName: e.target.value })} />
                  <Input className="flex-1 min-w-36 bg-white" aria-label="Імʼя кирилицею" placeholder="Імʼя" value={name.firstName} onChange={(e) => setName({ ...name, firstName: e.target.value })} />
                </div>
              )}
              {form && showAddress && <div className="flex flex-wrap gap-2">
                <Input className="flex-1 min-w-36 bg-white" aria-label="Населений пункт для накладної" placeholder="Населений пункт" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
                {form.method === 'warehouse' ? (
                  <Input className="w-32 bg-white" aria-label="Номер відділення для накладної" placeholder="№ відділення" value={form.warehouse} onChange={(e) => setForm({ ...form, warehouse: e.target.value })} />
                ) : (<>
                  <Input className="flex-1 min-w-36 bg-white" aria-label="Вулиця для накладної" placeholder="Вулиця" value={form.street} onChange={(e) => setForm({ ...form, street: e.target.value })} />
                  <Input className="w-24 bg-white" aria-label="Будинок для накладної" placeholder="Будинок" value={form.building} onChange={(e) => setForm({ ...form, building: e.target.value })} />
                  <Input className="w-20 bg-white" aria-label="Квартира для накладної" placeholder="Кв." value={form.flat} onChange={(e) => setForm({ ...form, flat: e.target.value })} />
                </>)}
              </div>}
              <Button type="submit" variant="outline" disabled={searching}>{searching ? 'Перевіряємо…' : 'Перевірити'}</Button>
              {unsaved && <p className="text-sm text-amber-900">Дані змінено — натисніть «Перевірити».</p>}
            </form>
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
