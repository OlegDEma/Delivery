'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { STATUS_COLORS, type ParcelStatusType } from '@/lib/constants/statuses';
// ТЗ docx 10.12.26 (Різне, п.3): для Клієнта — статуси без напрямку («В дорозі», «Доставлено»).
import { clientStatusLabel } from '@/lib/parcels/status-label';
import { displayParcelNumber } from '@/lib/parcels/display-number';
import { formatItn } from '@/lib/utils/itn';
import { formatDate, formatWeight } from '@/lib/utils/format';
import { parcelParties } from '@/lib/parcels/party-snapshot';
import { clientTripLabel } from '@/lib/parcels/client-trip-label';

interface Order {
  id: string;
  internalNumber: string;
  /** ТЗ docx 12.10.26: номер у поїздці — замість старого порядкового. */
  journeyNumber?: number | null;
  itn: string;
  /** Per ТЗ §7 — поряд з ІТН відображаємо ТТН Нової Пошти, коли є. */
  npTtn: string | null;
  direction: string;
  status: ParcelStatusType;
  totalPlacesCount: number;
  totalWeight: number | null;
  createdAt: string;
  /** ТЗ docx 04.10.26: «Створена клієнтом/…». */
  createdSource: string | null;
  createdBy: { role: string } | null;
  /** ТЗ docx 03.11.26 (п.5): країна рейсу для підпису статусу. */
  trip?: { country: string; direction?: string; departureDate?: string } | null;
  sender: { firstName: string; lastName: string; phone: string };
  receiver: { firstName: string; lastName: string; phone: string };
  receiverAddress: { country: string | null; city: string; street: string | null; building: string | null; postalCode: string | null; landmark: string | null; deliveryMethod: string; npWarehouseNum: string | null } | null;
  senderAddress: { country: string | null; city: string; street: string | null; building: string | null; postalCode: string | null; landmark: string | null } | null;
  // ТЗ docx 26.07.26 (п.1): знімок сторін для accepted+ (див. parcelParties).
  senderSnapshot: unknown;
  receiverSnapshot: unknown;
}

/** ТЗ docx 01.07.26: адреса + індекс (для не-UA сторони обов'язково).
 *  ТЗ docx 02.07.26 (D1): + Орієнтир (коли вказано). */
function fmtAddr(a: { country: string | null; city: string | null; street?: string | null; building?: string | null; postalCode: string | null; landmark?: string | null } | null | undefined): string {
  if (!a) return '';
  const parts = a.city ? [a.city] : [];
  if (a.street) parts.push(a.street);
  if (a.building) parts[parts.length - 1] += ` ${a.building}`;
  if (a.country !== 'UA' && a.postalCode) parts.push(a.postalCode);
  let out = parts.join(', ');
  if (a.landmark) out += ` (${a.landmark})`;
  return out;
}

/** ТЗ docx 10.12.26: період автооновлення списку (рейс посилки «в реальному часі»). */
const ORDERS_REFRESH_MS = 30_000;

export default function MyOrdersPage() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);

  // ТЗ docx 10.12.26: «При перенесенні посилки на інший рейс (Клієнтом чи Працівником) це
  // відображається в реальному часі» — список перечитується кожні 30 с і щойно Клієнт
  // повертається на вкладку/в застосунок.
  useEffect(() => {
    let cancelled = false;
    const load = () => fetch('/api/client-portal/orders')
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (!cancelled && Array.isArray(data)) setOrders(data); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoading(false); });
    load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, ORDERS_REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-2xl font-bold">Мої замовлення</h1>
        <Link href="/new-order">
          <Button>+ Нове замовлення</Button>
        </Link>
      </div>

      {loading ? (
        <div className="text-center py-12 text-gray-500">Завантаження...</div>
      ) : (
        <div className="bg-white rounded-lg border divide-y">
          {/* Фікс багу docx 03.06.2026: «Посилки створені клієнтом не клікабельні».
              Кожна посилка тепер — посилання на /my-orders/[id]. */}
          {orders.map(o => {
            // ТЗ docx 26.07.26 (п.1): сторони — зі знімка для accepted+.
            const pt = parcelParties(o);
            return (
            <Link
              key={o.id}
              href={`/my-orders/${o.id}`}
              className="block p-4 hover:bg-gray-50 transition-colors"
            >
              <div className="flex items-start justify-between mb-1">
                <div>
                  <div className="font-mono text-sm font-medium">{displayParcelNumber(o.internalNumber, o.journeyNumber)}</div>
                  {/* ТЗ docx 07.10.26: ІТН знову показуємо (10 цифр, X-XX-XXXXXX-X) —
                      правила формування затверджено; за ТЗ 03.10.26 його ховали.
                      (03.10.26 п.4) ТТН, введений Клієнтом, — додатково. */}
                  <div className="text-xs text-gray-500 mt-0.5">
                    ІТН <span className="font-mono">{formatItn(o.itn)}</span>
                  </div>
                  {o.npTtn && (
                    <div className="text-xs text-gray-400 mt-0.5">
                      ТТН: <span className="font-mono">{o.npTtn}</span>
                    </div>
                  )}
                  {/* ТЗ docx 10.12.26: рейс, до якого прив'язано посилку («NL → UA · 12.12.2026»). */}
                  {o.trip?.direction && o.trip.departureDate && (
                    <div className="text-xs text-blue-800 font-medium mt-0.5" data-testid="order-trip">
                      🚐 {clientTripLabel({ country: o.trip.country, direction: o.trip.direction, departureDate: o.trip.departureDate })}
                    </div>
                  )}
                </div>
                <Badge className={STATUS_COLORS[o.status]}>
                  {clientStatusLabel(o.status, { tripCountry: o.trip?.country, destCountry: o.receiverAddress?.country, direction: o.direction, createdSource: o.createdSource, createdByRole: o.createdBy?.role })}
                </Badge>
              </div>
              <div className="text-sm mt-2">
                {/* ТЗ docx 04.10.26: у загальному списку «Від кого» не показуємо — економія місця на смартфоні. */}
                <div>
                  <span className="text-gray-500">Кому:</span> {pt.receiver.lastName} {pt.receiver.firstName}
                  {pt.receiver.address && (
                    <span className="text-gray-400"> — {fmtAddr(pt.receiver.address)}
                      {pt.receiver.address.npWarehouseNum ? `, НП №${pt.receiver.address.npWarehouseNum}` : ''}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-3 mt-2 text-xs text-gray-400">
                <span>{formatDate(o.createdAt)}</span>
                <span>{o.totalPlacesCount} місць</span>
                {o.totalWeight && <span>{formatWeight(Number(o.totalWeight))}</span>}
                <span>{o.direction === 'eu_to_ua' ? 'EU→UA' : 'UA→EU'}</span>
              </div>
            </Link>
            );
          })}
          {orders.length === 0 && (
            <div className="text-center py-12 text-gray-500">
              <p className="mb-2">У вас ще немає замовлень</p>
              <Link href="/new-order">
                <Button>Створити замовлення</Button>
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
