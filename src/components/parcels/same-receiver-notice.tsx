'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Users } from 'lucide-react';

interface SameReceiverParcel { id: string; label: string; senderId: string; senderName: string }

/**
 * ТЗ docx 30.12.26 (п.13): «виявляти декілька посилок для одного й того ж Отримувача в одному
 * рейсі — від різних Відправників / від одного — і повідомляти при створенні та оформленні».
 * Показуємо, що вже є, окремо за Відправником. Лише Працівнику; ціну програма не змінює.
 */
export function SameReceiverNotice({ receiverId, senderId, tripId, excludeId }: {
  receiverId: string | null | undefined;
  /** Відправник ще не вибраний (форма створення) — показуємо всі посилки одним списком. */
  senderId?: string | null;
  tripId: string | null | undefined;
  /** Сама ця посилка (на її сторінці) — не рахуємо. */
  excludeId?: string;
}) {
  const [found, setFound] = useState<{ key: string; parcels: SameReceiverParcel[] } | null>(null);
  const key = receiverId && tripId ? `${receiverId}|${tripId}|${excludeId ?? ''}` : '';

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const qs = new URLSearchParams({ receiverId: receiverId!, tripId: tripId!, ...(excludeId ? { excludeId } : {}) });
    fetch(`/api/parcels/same-receiver?${qs}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!controller.signal.aborted) setFound({ key, parcels: d?.parcels ?? [] }); })
      .catch(() => { /* підказка необовʼязкова — без неї форма працює як завжди */ });
    return () => controller.abort();
  }, [key, receiverId, tripId, excludeId]);

  const parcels = found?.key === key ? found.parcels : [];
  if (!key || parcels.length === 0) return null;

  const same = senderId ? parcels.filter((p) => p.senderId === senderId) : [];
  const other = senderId ? parcels.filter((p) => p.senderId !== senderId) : parcels;
  const list = (items: SameReceiverParcel[], withName: boolean) => items.map((p, i) => (
    <span key={p.id}>
      {i > 0 && '; '}
      <Link href={`/parcels/${p.id}`} target="_blank" className="font-medium underline">{p.label}</Link>
      {withName && p.senderName && <> — {p.senderName}</>}
    </span>
  ));

  return (
    <div className="flex items-start gap-2 rounded-lg border border-orange-300 bg-orange-50 px-2.5 py-1.5 text-sm text-orange-900" data-testid="same-receiver-notice">
      <Users className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0">
        <div className="font-medium">У цьому рейсі вже є посилки для цього Отримувача ({parcels.length}) — врахуйте в ціні.</div>
        {same.length > 0 && <div className="text-xs">Від того самого Відправника: {list(same, false)}</div>}
        {other.length > 0 && <div className="text-xs">{senderId ? 'Від іншого Відправника' : 'Відправник'}: {list(other, true)}</div>}
      </div>
    </div>
  );
}
