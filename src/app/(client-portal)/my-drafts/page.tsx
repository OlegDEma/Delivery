'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

/**
 * ТЗ docx 27.11.26 (Створення посилки Клієнтом): «Треба додати для Клієнта папку “Мої
 * чернетки”, де будуть зберігатися створені відправлення до моменту введення номеру ТТН».
 * Чернетка відкривається у формі «Нове замовлення» (?draft=…); щойно Клієнт введе номер ТТН і
 * натисне «Створити відправлення» — вона стає замовленням і зникає звідси.
 */
interface DraftItem {
  id: string;
  updatedAt: string;
  direction: string;
  receiverName: string;
  receiverCity: string;
  receiverCountry: string;
}

const DIRECTION_LABELS: Record<string, string> = { eu_to_ua: 'З Європи в Україну', ua_to_eu: 'З України в Європу' };
const COUNTRY_LABELS: Record<string, string> = { NL: 'Нідерланди', AT: 'Австрія', DE: 'Німеччина', UA: 'Україна' };

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export default function MyDraftsPage() {
  const [drafts, setDrafts] = useState<DraftItem[] | null>(null);
  const [error, setError] = useState('');
  // Видалення — другим натисканням (без системного вікна підтвердження).
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/client-portal/drafts')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((list: DraftItem[]) => { if (!cancelled) setDrafts(list); })
      .catch(() => { if (!cancelled) { setError('Не вдалося завантажити чернетки'); setDrafts([]); } });
    return () => { cancelled = true; };
  }, []);

  async function remove(id: string) {
    setBusyId(id);
    const res = await fetch(`/api/client-portal/drafts/${id}`, { method: 'DELETE' }).catch(() => null);
    setBusyId(null);
    setConfirmId(null);
    if (res?.ok) setDrafts((list) => (list ?? []).filter((d) => d.id !== id));
    else setError('Не вдалося видалити чернетку');
  }

  return (
    <div className="max-w-lg">
      <h1 className="text-2xl font-bold mb-1">Мої чернетки</h1>
      <p className="text-sm text-gray-600 mb-4">
        Тут зберігаються замовлення з України до Європи, для яких ще немає номера ТТН Нової пошти.
        Відкрийте чернетку, введіть номер ТТН — і натисніть «Створити відправлення».
      </p>
      {error && <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700 mb-3">{error}</div>}
      {drafts === null ? (
        <div className="text-gray-500">Завантаження…</div>
      ) : drafts.length === 0 ? (
        <div className="text-gray-500 text-sm">Чернеток немає.</div>
      ) : (
        <div className="space-y-2">
          {drafts.map((d) => (
            <Card key={d.id}>
              <CardContent className="p-3 space-y-2">
                <div className="text-sm">
                  <div className="font-medium">{DIRECTION_LABELS[d.direction] ?? 'Напрямок не вибрано'}</div>
                  <div className="text-gray-600">
                    Отримувач: {d.receiverName || '—'}
                    {(d.receiverCity || d.receiverCountry) && `, ${[d.receiverCity, COUNTRY_LABELS[d.receiverCountry] ?? d.receiverCountry].filter(Boolean).join(', ')}`}
                  </div>
                  <div className="text-xs text-gray-400">Збережено {formatDateTime(d.updatedAt)}</div>
                </div>
                <div className="flex gap-2 flex-wrap">
                  <Link href={`/new-order?draft=${d.id}`}>
                    <Button size="sm">Продовжити</Button>
                  </Link>
                  {confirmId === d.id ? (
                    <>
                      <Button size="sm" variant="destructive" disabled={busyId === d.id} onClick={() => remove(d.id)}>
                        {busyId === d.id ? 'Видалення…' : 'Так, видалити'}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setConfirmId(null)}>Ні</Button>
                    </>
                  ) : (
                    <Button size="sm" variant="outline" className="text-red-600" onClick={() => setConfirmId(d.id)}>
                      Видалити
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      <Link href="/new-order" className="block mt-4">
        <Button variant="outline" className="w-full">Нове замовлення</Button>
      </Link>
    </div>
  );
}
