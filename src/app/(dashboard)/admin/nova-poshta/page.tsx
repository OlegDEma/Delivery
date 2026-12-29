'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { NpClientsImport } from './clients-import';

interface Sender { senderRef: string; senderName: string; contactRef: string; contactName: string; phone: string }
interface Settings {
  hasKey: boolean;
  apiKeyLast4: string | null;
  contactRef: string | null;
  contactPhone: string | null;
  cityName: string | null;
  warehouseName: string | null;
  payerType: string;
  paymentMethod: string;
  problem: string | null;
  senders: Sender[];
  keyError: string | null;
}

const SELECT_CLASS = 'mt-1 block w-full rounded-md border border-gray-300 bg-white px-2 py-2 text-sm';

/** ТЗ docx 23.12.26 (п.5): «покроково розписати всі необхідні дії, у тому числі отримання API-ключа». */
const STEPS = [
  <>Увійдіть у кабінет Нової пошти, <b>з якого відправляєте посилки зі Львова</b>:{' '}
    <a href="https://new.novaposhta.ua" target="_blank" rel="noopener noreferrer" className="text-blue-600 underline">new.novaposhta.ua</a>.</>,
  <>Відкрийте <b>«Налаштування» → «Безпека»</b>.</>,
  <>У блоці <b>«Мої ключі API»</b> натисніть <b>«Створити ключ»</b>, погодьтесь з умовами. Якщо кабінет запитує термін дії — виберіть найдовший.</>,
  <>Скопіюйте ключ (32 символи), вставте його в поле нижче і натисніть <b>«Підключити»</b>. Пароль від кабінету не потрібен.</>,
  <>Перевірте Відправника, відділення відправлення, платника і форму оплати — вони однакові для всіх накладних.</>,
];

export default function NovaPoshtaSettingsPage() {
  const [s, setS] = useState<Settings | null>(null);
  const [loadError, setLoadError] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [city, setCity] = useState('');
  const [warehouse, setWarehouse] = useState('');
  const [phone, setPhone] = useState('');
  const [cityOptions, setCityOptions] = useState<{ ref: string; label: string }[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch('/api/admin/nova-poshta').catch(() => null);
      const data = await res?.json().catch(() => null);
      if (cancelled) return;
      if (res?.ok && data) setS(data);
      else setLoadError(res?.status === 403 ? 'Підключати кабінет Нової пошти може лише Суперадмін.' : 'Не вдалося завантажити налаштування');
    })();
    return () => { cancelled = true; };
  }, []);

  async function save(body: Record<string, unknown>, okText: string): Promise<boolean> {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/nova-poshta', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        setCityOptions(data?.settlementOptions ?? []);
        toast.error(data?.error || 'Не вдалося зберегти');
        return false;
      }
      setCityOptions([]);
      setS(data);
      toast.success(okText);
      return true;
    } catch {
      toast.error('Немає звʼязку з сервером');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveWarehouse(settlementRef?: string) {
    if (await save({ cityName: city, warehouseNumber: warehouse, settlementRef }, 'Відділення змінено')) {
      setCity(''); setWarehouse('');
    }
  }

  if (loadError) return <div className="text-center py-12 text-red-600">{loadError}</div>;
  if (!s) return <div className="text-center py-12 text-gray-500">Завантаження...</div>;

  return (
    <div className="max-w-2xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold mb-2">Нова пошта</h1>
        <p className="text-sm text-gray-500">
          Кабінет, з якого програма створює ТТН. Коли посилка «На складі у Львові», на її сторінці є кнопка
          «Створити ТТН Нової пошти»: накладна зʼявляється в цьому кабінеті, номер ТТН — у посилці, а статус
          змінюється на «На Новій пошті».
        </p>
      </div>

      <Card>
        <CardHeader className="py-3 px-4"><CardTitle className="text-base">Як підключити</CardTitle></CardHeader>
        <CardContent className="px-4 pb-4 pt-0">
          <ol className="list-decimal pl-5 space-y-1 text-sm">{STEPS.map((step, i) => <li key={i}>{step}</li>)}</ol>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="py-3 px-4"><CardTitle className="text-base">Ключ API</CardTitle></CardHeader>
        <CardContent className="px-4 pb-4 pt-0 space-y-3">
          {s.hasKey ? (
            <div className={`text-sm rounded border px-3 py-2 ${s.keyError ? 'bg-red-50 border-red-300 text-red-800' : 'bg-green-50 border-green-300 text-green-900'}`}>
              {s.keyError ? <>Ключ …{s.apiKeyLast4}: {s.keyError}</> : <>Кабінет підключено, ключ …{s.apiKeyLast4} працює.</>}
            </div>
          ) : (
            <div className="text-sm rounded border border-amber-300 bg-amber-50 text-amber-900 px-3 py-2">Кабінет ще не підключено.</div>
          )}
          <div>
            <Label htmlFor="np-key" className="text-xs">{s.hasKey ? 'Замінити ключ' : 'Ключ API'}</Label>
            <div className="flex gap-2 flex-wrap">
              <Input
                id="np-key" type="password" autoComplete="off" spellCheck={false}
                value={apiKey} onChange={(e) => setApiKey(e.target.value)}
                placeholder="32 символи" className="font-mono flex-1 min-w-48"
              />
              <Button
                disabled={saving || !apiKey.trim()}
                onClick={async () => { if (await save({ apiKey: apiKey.trim() }, 'Кабінет Нової пошти підключено')) setApiKey(''); }}
              >
                {saving ? 'Перевіряємо…' : 'Підключити'}
              </Button>
            </div>
            <p className="text-xs text-gray-500 mt-1">
              Ключ зберігається зашифрованим і більше ніде не показується. Відкликати його можна будь-коли в кабінеті Нової пошти.
            </p>
          </div>
          {s.hasKey && (
            <Button variant="outline" size="sm" disabled={saving} onClick={() => setConfirmRemove(true)}>Відключити кабінет</Button>
          )}
        </CardContent>
      </Card>

      {s.hasKey && (
        <Card>
          <CardHeader className="py-3 px-4"><CardTitle className="text-base">Дані для всіх накладних</CardTitle></CardHeader>
          <CardContent className="px-4 pb-4 pt-0 space-y-3">
            {s.problem && <div className="text-sm rounded border border-amber-300 bg-amber-50 text-amber-900 px-3 py-2">{s.problem}</div>}
            <label className="block text-sm">
              <span className="text-gray-600">Відправник (з кабінету)</span>
              <select
                className={SELECT_CLASS} value={s.contactRef ?? ''} disabled={saving || s.senders.length === 0}
                onChange={(e) => save({ contactRef: e.target.value }, 'Відправника змінено')}
              >
                {s.senders.length === 0 && <option value="">—</option>}
                {s.senders.map((x) => (
                  <option key={x.contactRef} value={x.contactRef}>{x.contactName}, +{x.phone} ({x.senderName})</option>
                ))}
              </select>
            </label>
            {/* ТЗ docx 27.12.26 (коментар до 23.12.26): «номер телефону треба поміняти». */}
            <div className="text-sm">
              <div className="text-gray-600">Телефон Відправника в накладних</div>
              <div className="font-medium">{s.contactPhone ? `+${s.contactPhone}` : 'не вказано'}</div>
              <div className="flex gap-2 flex-wrap mt-2">
                <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+380…" aria-label="Телефон Відправника" type="tel" inputMode="tel" className="flex-1 min-w-32" />
                <Button variant="outline" disabled={saving || !phone.trim()} onClick={async () => { if (await save({ contactPhone: phone }, 'Телефон змінено')) setPhone(''); }}>Змінити</Button>
              </div>
              <p className="text-xs text-gray-500 mt-1">Діє для нових ТТН. Якщо вибрати іншого Відправника, підставиться телефон із кабінету.</p>
            </div>
            <div className="text-sm">
              <div className="text-gray-600">Звідки відправляєте</div>
              <div className="font-medium">{s.warehouseName ? `${s.cityName} — ${s.warehouseName}` : 'не вибрано'}</div>
              <div className="flex gap-2 flex-wrap mt-2">
                <Input value={city} onChange={(e) => setCity(e.target.value)} placeholder="Місто" aria-label="Місто відправлення" className="flex-1 min-w-32" />
                <Input value={warehouse} onChange={(e) => setWarehouse(e.target.value)} placeholder="№ відділення" aria-label="Номер відділення відправлення" inputMode="numeric" className="w-32" />
                <Button variant="outline" disabled={saving || !city.trim() || !warehouse.trim()} onClick={() => saveWarehouse()}>Змінити</Button>
              </div>
              {cityOptions.length > 0 && (
                <select className={SELECT_CLASS} value="" aria-label="Котрий населений пункт" onChange={(e) => e.target.value && saveWarehouse(e.target.value)}>
                  <option value="">— виберіть населений пункт —</option>
                  {cityOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
                </select>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block text-sm">
                <span className="text-gray-600">Платник за доставку</span>
                <select className={SELECT_CLASS} value={s.payerType} disabled={saving} onChange={(e) => save({ payerType: e.target.value }, 'Збережено')}>
                  <option value="Sender">Відправник</option>
                  <option value="Recipient">Отримувач</option>
                </select>
              </label>
              <label className="block text-sm">
                <span className="text-gray-600">Форма оплати</span>
                <select className={SELECT_CLASS} value={s.paymentMethod} disabled={saving} onChange={(e) => save({ paymentMethod: e.target.value }, 'Збережено')}>
                  <option value="Cash">Готівка</option>
                  <option value="NonCash">Безготівка</option>
                </select>
              </label>
            </div>
          </CardContent>
        </Card>
      )}

      {s.hasKey && !s.keyError && <NpClientsImport />}

      <ConfirmDialog
        open={confirmRemove}
        title="Відключити кабінет Нової пошти?"
        description="Програма більше не зможе створювати ТТН, доки не введете ключ знову. Уже створені накладні лишаються."
        confirmLabel="Відключити"
        busy={saving}
        onConfirm={async () => { await save({ removeKey: true }, 'Кабінет відключено'); setConfirmRemove(false); }}
        onCancel={() => setConfirmRemove(false)}
      />
    </div>
  );
}
