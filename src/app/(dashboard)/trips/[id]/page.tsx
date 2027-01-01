'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { rememberTripReturn, trackOpenTrip } from '@/lib/trips/list-focus';
import { Breadcrumbs } from '@/components/shared/breadcrumbs';
import { tripRouteLabel } from '@/lib/constants/countries';
import { STATUS_LABELS, STATUS_COLORS, type ParcelStatusType } from '@/lib/constants/statuses';
import { statusLabel } from '@/lib/parcels/status-label';
import { formatWeight } from '@/lib/utils/format';
import { parcelParties } from '@/lib/parcels/party-snapshot';
import { euSideParty, euAddressLine } from '@/lib/parcels/eu-side';
import { useAuth } from '@/lib/hooks/use-auth';
import { ROLES } from '@/lib/constants/roles';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { CompactDateInput } from '@/components/shared/compact-date-input';
import { LocalNumber } from '@/components/parcels/local-number';
import { formatJourneyNumber, formatLocalNumber } from '@/lib/utils/journey-number';
import { CreateParcelButton } from '@/components/parcels/create-parcel-button';
import { formatDate } from '@/lib/utils/format';
import { displayParcelNumber, withoutOrdinal } from '@/lib/parcels/display-number';
// ТЗ docx 12.10.26: телефони завжди з кодом країни.
import { withCountryCode } from '@/lib/utils/phone';
import { orderTripItems, leadOfRecord, TRIP_GROUP_MODES, type TripGroupMode } from '@/lib/parcels/trip-grouping';
// ТЗ docx 27.11.26: статус, початок і завершення рейсу — автоматично за розкладом.
import { effectiveTripStatus, TRIP_STATUS_LABELS, TRIP_STATUS_COLORS } from '@/lib/trips/schedule';


interface TripPartyAddr { country: string | null; city: string; street: string | null; building: string | null; postalCode: string | null; npWarehouseNum: string | null }

interface TripParcel {
  id: string;
  internalNumber: string;
  shortNumber: number | null;
  /** ТЗ docx 11.10.26: наскрізний номер у поїздці (001…N). */
  journeyNumber: number | null;
  direction: string;
  /** ТЗ docx 27.11.26: ТТН Нової пошти — після локального номера (Україна → Європа). */
  npTtn?: string | null;
  status: ParcelStatusType;
  totalWeight: number | null;
  totalPlacesCount: number;
  needsPackaging: boolean;
  declaredValue: number | null;
  /** ТЗ docx 30.12.26 (п.2): колір локального номера — за оплатою. */
  isPaid: boolean;
  paymentInUkraine: boolean;
  collectionMethod: string | null;
  collectionAddress: string | null;
  /** ТЗ docx 04.10.26: «Створена клієнтом/водієм/…». */
  createdSource?: string | null;
  createdBy?: { role: string } | null;
  sender: { firstName: string; lastName: string; phone: string };
  receiver: { firstName: string; lastName: string; phone: string };
  // ТЗ docx 26.07.26 (п.1): знімок сторін для accepted+ (див. parcelParties).
  senderSnapshot: unknown;
  receiverSnapshot: unknown;
  // ТЗ docx 15.10.26: обидві адреси — у списку показуємо ту, що в Європі (euSideParty).
  senderAddress: TripPartyAddr | null;
  receiverAddress: TripPartyAddr | null;
  collectionPoint: { id: string; name: string | null; city: string; address: string } | null;
}

interface TripDetail {
  id: string;
  direction: string;
  country: string;
  departureDate: string;
  arrivalDate: string | null;
  status: string;
  notes: string | null;
  assignedCourier: { id: string; fullName: string } | null;
  secondCourier: { id: string; fullName: string } | null;
  createdBy: { fullName: string } | null;
  parcels: TripParcel[];
  /** ТЗ docx 02.07.26 (D12): кількість місць для пасажирів (стеля пасажирів). */
  passengerCapacity: number;
  /** ТЗ docx 12.10.26: пасажири цього рейсу. */
  passengers: {
    id: string; firstName: string; lastName: string; phone: string; seatNumber: number | null;
    pickupAddress: string | null; dropoffAddress: string | null; isPaid: boolean;
  }[];
  _count: { parcels: number; routeTasks: number };
  /** ТЗ docx 11.10.26: посилки, що покинули рейс (номер лишається за ними). */
  transfersOut: {
    id: string;
    journeyNumber: number | null;
    createdAt: string;
    parcel: { id: string; internalNumber: string; tripId: string | null };
    toTrip: { id: string; direction: string; country: string; departureDate: string } | null;
  }[];
}

type TripRow =
  | { kind: 'parcel'; num: number | null; parcel: TripParcel }
  | { kind: 'ghost'; num: number; ghost: TripDetail['transfersOut'][number] };

export default function TripDetailPage() {
  const { id } = useParams<{ id: string }>();
  // ТЗ docx 18.08.26 / docx13 (N6): керувати рейсом (статус/дати/місткість/видалення)
  // може ЛИШЕ Суперадмін. Водій та інші ролі бачать рейс і його посилки, але не блок керування.
  const { role } = useAuth();
  const isSuperAdmin = role === ROLES.SUPER_ADMIN;
  const router = useRouter();
  const [trip, setTrip] = useState<TripDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // ТЗ docx 29.06.26 «Рейси» §2: редагування дат + видалення рейсу.
  const [depDate, setDepDate] = useState('');
  const [arrDate, setArrDate] = useState('');
  const [deleting, setDeleting] = useState(false);
  // ТЗ docx 09.10.26: «Ви дійсно хочете видалити посилку?» — власне вікно підтвердження.
  const [removeTarget, setRemoveTarget] = useState<TripParcel | null>(null);
  const [removing, setRemoving] = useState(false);
  // ТЗ docx 26.10.26: групування списку посилок рейсу (як у Маршрутах); друк — за ним же.
  const [groupMode, setGroupMode] = useState<TripGroupMode>('number');
  // ТЗ docx 27.11.26 (відповідь клієнта 03.12): «можливість для Суперадміна вибрати певні посилки з
  // рейсу (або вибрати усі) і змінити для тих посилок статус вручну».
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState('');
  const [bulkSaving, setBulkSaving] = useState(false);
  // Перехід, якого немає в правилах статусів, — Суперадмін може підтвердити примусово
  // (canForce). «Доставлено» не змінюється навіть так — тоді лише пояснення, без кнопки.
  const [bulkBlock, setBulkBlock] = useState<{ message: string; canForce: boolean } | null>(null);

  async function handleBulkStatus(force = false) {
    if (!bulkStatus || selectedIds.size === 0) return;
    setBulkSaving(true);
    try {
      const res = await fetch(`/api/parcels/bulk-status${force ? '?force=1' : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parcelIds: [...selectedIds],
          status: bulkStatus,
          // В історії видно, що зміну зроблено всупереч правилам статусів.
          notes: force ? 'Зміна статусу вибраних посилок рейсу (всупереч правилам, Суперадмін)' : 'Зміна статусу вибраних посилок рейсу',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(`Статус змінено: ${data.updated ?? selectedIds.size}`);
        setSelectedIds(new Set());
        setBulkStatus('');
        setBulkBlock(null);
        await fetchTrip();
      } else if (res.status === 400 && Array.isArray(data.blocked)) {
        setBulkBlock({
          message: data.error || 'Для частини посилок такий перехід не передбачено правилами статусів.',
          canForce: !data.terminal,
        });
      } else {
        toast.error(data.error || 'Не вдалося змінити статус');
      }
    } catch {
      toast.error('Не вдалося змінити статус — перевірте інтернет');
    } finally {
      setBulkSaving(false);
    }
  }

  async function fetchTrip() {
    const res = await fetch(`/api/trips/${id}`);
    if (res.ok) {
      const data = await res.json();
      setTrip(data);
      // Посилку прибрали з рейсу (чи перенесли) — з вибору її теж прибираємо.
      const ids = new Set<string>((data.parcels ?? []).map((p: { id: string }) => p.id));
      setSelectedIds((prev) => {
        const next = new Set([...prev].filter((pid) => ids.has(pid)));
        return next.size === prev.size ? prev : next;
      });
      setDepDate(data.departureDate ? String(data.departureDate).slice(0, 10) : '');
      setArrDate(data.arrivalDate ? String(data.arrivalDate).slice(0, 10) : '');
    }
    setLoading(false);
  }

  async function handleSaveDates() {
    if (!depDate) { toast.error('Вкажіть дату виїзду'); return; }
    setSaving(true);
    const res = await fetch(`/api/trips/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ departureDate: depDate, arrivalDate: arrDate || null }),
    });
    if (res.ok) { toast.success('Дати рейсу оновлено'); await fetchTrip(); }
    else { const d = await res.json().catch(() => ({})); toast.error(d.error || 'Помилка'); }
    setSaving(false);
  }

  async function handleDeleteTrip() {
    if (!confirm('Видалити цей рейс? Посилки буде відв\'язано від рейсу (вони залишаться в системі), а маршрутні задачі та пасажирів — видалено.')) return;
    setDeleting(true);
    const res = await fetch(`/api/trips/${id}`, { method: 'DELETE' });
    if (res.ok) { toast.success('Рейс видалено'); router.push('/trips'); }
    else { const d = await res.json().catch(() => ({})); toast.error(d.error || 'Не вдалося видалити'); setDeleting(false); }
  }

  useEffect(() => { fetchTrip(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ТЗ docx 23.08.26 + 23.12.26 (п.2): повернулись зі сторінки рейсу НАЗАД (кнопка браузера чи
  // «Рейси» вгорі сторінки) — курсор на цей рейс. Відкрили «Рейси» з меню — два найближчі.
  useEffect(() => trackOpenTrip(id), [id]);

  async function handleRemoveParcel(parcelId: string) {
    setRemoving(true);
    const res = await fetch(`/api/trips/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ removeParcelId: parcelId }),
    });
    setRemoving(false);
    setRemoveTarget(null);
    if (res.ok) toast.success('Посилку прибрано з рейсу');
    else { const d = await res.json().catch(() => ({})); toast.error(d.error || 'Не вдалося прибрати посилку'); }
    fetchTrip();
  }

  if (loading) return <div className="text-center py-12 text-gray-500">Завантаження...</div>;
  if (!trip) return <div className="text-center py-12 text-red-500">Рейс не знайдено</div>;
  // ТЗ docx 27.11.26: статус і рамки рейсу — за розкладом («зараз»), а не збережене значення.
  const tripStatus = effectiveTripStatus(trip);

  const totalWeight = trip.parcels.reduce((s, p) => s + (Number(p.totalWeight) || 0), 0);
  const totalPlaces = trip.parcels.reduce((s, p) => s + p.totalPlacesCount, 0);
  // ТЗ docx 30.12.26 (п.2): скільки не оплачено — тими ж кольорами, що й номери (заразом легенда).
  const unpaidUa = trip.parcels.filter((p) => !p.isPaid && p.paymentInUkraine).length;
  const unpaidOther = trip.parcels.filter((p) => !p.isPaid && !p.paymentInUkraine).length;

  // ТЗ docx 11.10.26: список рейсу за номерами в поїздці; на місці посилки, яку
  // перенесли/прибрали, лишається рядок «Перенесена до рейсу …» з тим самим номером.
  // ТЗ docx 26.10.26: групування Місто / Індекс (адреса в країні призначення) / Номер.
  // При Місто/Індекс рядки «Перенесена…» (без адреси) — у кінці.
  const parcelRows = trip.parcels.map((p): TripRow => ({ kind: 'parcel', num: p.journeyNumber, parcel: p }));
  const ghostRows = trip.transfersOut
    .filter((g) => g.journeyNumber != null && g.parcel.tripId !== trip.id)
    .map((g): TripRow => ({ kind: 'ghost', num: g.journeyNumber as number, ghost: g }));
  const rowAddr = (r: TripRow) => (r.kind === 'parcel' ? euSideParty(r.parcel).address : null);
  const rowNum = (r: TripRow) => r.num;
  const rows: TripRow[] = groupMode === 'number'
    ? orderTripItems([...parcelRows, ...ghostRows], 'number', rowAddr, rowNum)
    : [...orderTripItems(parcelRows, groupMode, rowAddr, rowNum), ...orderTripItems(ghostRows, 'number', rowAddr, rowNum)];

  return (
    <div className="max-w-3xl space-y-4">
      {/* ТЗ docx 12.10.26 «Ще одне»: при прокручуванні шапка рейсу (шлях, напрямок,
          дати, кнопки) завжди лишається видимою вгорі екрана; решта — прокручується.
          top-14 — під мобільною панеллю, на десктопі — top-0. Відʼємні відступи +
          фон перекривають вміст, що прокручується під шапкою. */}
      <div className="sticky top-14 md:top-0 z-20 bg-gray-50 -mx-4 px-4 md:-mx-6 md:px-6 pt-2 pb-3 border-b print:static">
      {/* ТЗ docx 03.11.26 (Рейси, п.1): рядок «Відправлення … | Прибуття … | водій» прибрано —
          щоб рейс не лишився зовсім без дати, вона стоїть у шляху замість «Деталі рейсу»
          (той самий підпис «05.11.2026(AT)», що й у шляху сторінки посилки). */}
      {/* ТЗ docx 23.12.26 (п.2): вихід через шлях — теж повернення саме до цього рейсу (ТЗ 23.08.26). */}
      <div onClickCapture={(e) => { if ((e.target as HTMLElement).closest('a')) rememberTripReturn(id); }}>
        <Breadcrumbs items={[{label: 'Рейси', href: '/trips'}, {label: `${formatDate(trip.departureDate)}(${trip.country})`}]} />
      </div>
      {/* Header */}
      <div>
        <div className="flex items-center gap-3 mb-1">
          <h1 className="text-xl font-bold">
            {tripRouteLabel(trip.country, trip.direction)}
          </h1>
          {/* ТЗ docx 27.11.26: статус — автоматично за розкладом. */}
          <Badge className={TRIP_STATUS_COLORS[tripStatus]}>
            {TRIP_STATUS_LABELS[tripStatus]}
          </Badge>
        </div>
        {/* ТЗ docx 30.12.26 (п.4): рядки «Початок / Завершення» прибрано; на їхньому місці —
            групування списку (ТЗ 26.10.26: Місто, Індекс, Номер), і воно теж завжди на екрані. */}
        <div className="flex items-center gap-1.5 text-sm">
          <span className="text-gray-500">Групувати:</span>
          {TRIP_GROUP_MODES.map((m) => (
            <button key={m.value} type="button" onClick={() => setGroupMode(m.value)}
              className={`px-2 py-1 rounded border text-xs ${groupMode === m.value ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-gray-300 hover:bg-gray-50'}`}>
              {m.label}
            </button>
          ))}
        </div>
        {trip.notes && <div className="text-sm text-gray-400 mt-1">{trip.notes}</div>}
        <div className="flex gap-2 mt-2 flex-wrap">
          {/* ТЗ docx 09.10.26 (п.1): посилка, створена з рейсу, одразу прив'язується до нього. */}
          {/* ТЗ docx 04.11.26 (п.4): уніфікована чорна кнопка «Створити». */}
          {(tripStatus === 'planned' || tripStatus === 'in_progress') && (
            <CreateParcelButton href={`/parcels/new?tripId=${trip.id}`} />
          )}
          {/* ТЗ docx 11.10.26 (п.2): друк списку посилок рейсу (A4). */}
          {/* ТЗ docx 26.10.26: список для друку — відповідно до вибраного групування. */}
          <Button variant="outline" size="sm" onClick={() => window.open(`/trips/${id}/print?group=${groupMode}`, '_blank')}>
            🖨 Друк списку посилок
          </Button>
          {/* ТЗ docx 03.11.26 (Рейси, п.3): кнопку «Пасажири (N)» з шапки прибрано — на телефоні
              вона давала зайвий рядок. До пасажирів — блок «Пасажири рейсу» нижче («Відкрити →»). */}
        </div>
      </div>
      </div>

      {/* ТЗ docx 02.07.26 (D12): картку «Митна декларація» прибрано (ті самі
          показники лишились у зведенні «Summary» нижче). */}

      {/* ТЗ docx 18.08.26: керування рейсом — лише Суперадмін (водію/іншим — сховано). */}
      {isSuperAdmin && (
      <Card>
        <CardHeader className="py-2 px-3">
          <CardTitle className="text-sm">Керування рейсом</CardTitle>
        </CardHeader>
        <CardContent className="p-3 pt-0 space-y-3">
          {/* ТЗ docx 27.11.26: «Відмінити необхідність відображати Працівниками статуси
              Поїздок/Рейсів вручну» — вибір статусу прибрано; статус ставиться сам за розкладом
              (видно в шапці). Суперадмін змінює дати й після завершення (ТЗ 27.11.26). */}
          <p className="text-xs text-gray-500">
            Статус рейсу змінюється автоматично за розкладом (див. «Статуси поїздок і рейсів» у розділі «Рейси»).
          </p>
          {/* Дати рейсу — редагування (ТЗ docx 29.06.26 «Рейси» §2) */}
          {/* ТЗ docx 30.12.26 (п.5): дати компактно — «05.01.27» (рідне поле на смартфоні обрізалось). */}
          <div className="flex flex-wrap gap-2 items-end border-t pt-3">
            <div>
              <Label className="text-xs">Дата виїзду *</Label>
              <CompactDateInput value={depDate} onChange={setDepDate} ariaLabel="Дата виїзду" />
            </div>
            <div>
              <Label className="text-xs">Дата прибуття</Label>
              <CompactDateInput value={arrDate} onChange={setArrDate} ariaLabel="Дата прибуття" />
            </div>
            <Button onClick={handleSaveDates} disabled={saving || !depDate} className="h-8" variant="outline">
              Зберегти
            </Button>
          </div>

          {/* ТЗ docx 21.08.26: пасажирські місця задаються на ПОЇЗДКУ (не на рейс) —
              тут лише показуємо успадковане число (редагувати — у розділі «Поїздки»). */}
          <div className="border-t pt-3">
            <Label className="text-xs text-gray-500">Пасажирських місць (задано на поїздку)</Label>
            <p className="text-sm font-medium">{trip.passengerCapacity}</p>
          </div>

          {/* Видалення рейсу (ТЗ docx 29.06.26 «Рейси» §2: видалити будь-який; завершений — ні,
              ТЗ 08.08.26). */}
          {tripStatus !== 'completed' && (
          <div className="border-t pt-3">
            <Button
              onClick={handleDeleteTrip}
              disabled={deleting}
              size="sm"
              variant="ghost"
              className="text-red-600 hover:text-red-700"
            >
              {deleting ? 'Видалення…' : '🗑 Видалити рейс'}
            </Button>
            <p className="text-xs text-gray-400 mt-1">
              Посилки буде відв&apos;язано від рейсу (вони залишаться в системі);
              маршрутні задачі та пасажирів — видалено.
            </p>
          </div>
          )}
        </CardContent>
      </Card>
      )}

      {/* Summary */}
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-white rounded-lg border p-3 text-center">
          <div className="text-2xl font-bold">{trip._count.parcels}</div>
          <div className="text-xs text-gray-500">посилок</div>
        </div>
        <div className="bg-white rounded-lg border p-3 text-center">
          <div className="text-2xl font-bold">{totalPlaces}</div>
          <div className="text-xs text-gray-500">місць</div>
        </div>
        <div className="bg-white rounded-lg border p-3 text-center">
          <div className="text-2xl font-bold">{totalWeight.toFixed(1)}</div>
          <div className="text-xs text-gray-500">кг</div>
        </div>
      </div>

      {/* Pickup plan (EU→UA) — group parcels by pickup point + courier pickups */}
      {trip.direction === 'eu_to_ua' && trip.parcels.length > 0 && (() => {
        const byPoint = new Map<string, { name: string; city: string; address: string; pointId: string; items: typeof trip.parcels }>();
        const courierPickups: typeof trip.parcels = [];
        const external: typeof trip.parcels = [];
        const direct: typeof trip.parcels = [];

        for (const p of trip.parcels) {
          if (p.collectionMethod === 'pickup_point' && p.collectionPoint) {
            const key = p.collectionPoint.id;
            const existing = byPoint.get(key);
            if (existing) existing.items.push(p);
            else byPoint.set(key, {
              pointId: p.collectionPoint.id,
              name: p.collectionPoint.name || `${p.collectionPoint.city}, ${p.collectionPoint.address}`,
              city: p.collectionPoint.city,
              address: p.collectionPoint.address,
              items: [p],
            });
          } else if (p.collectionMethod === 'courier_pickup') {
            courierPickups.push(p);
          } else if (p.collectionMethod === 'external_shipping') {
            external.push(p);
          } else if (p.collectionMethod === 'direct_to_driver') {
            direct.push(p);
          }
        }

        if (byPoint.size === 0 && courierPickups.length === 0 && external.length === 0 && direct.length === 0) {
          return null;
        }

        return (
          <Card>
            <CardHeader className="py-3 px-4">
              <CardTitle className="text-base">📍 План забору в Європі</CardTitle>
            </CardHeader>
            <CardContent className="px-0 pb-0 divide-y">
              {Array.from(byPoint.values()).map(g => (
                <div key={g.pointId} className="px-4 py-3">
                  <div className="flex items-start justify-between mb-1">
                    <Link href={`/collection-points/${g.pointId}`} className="hover:underline">
                      <div className="font-medium text-sm">🏢 {g.name}</div>
                      {g.name !== `${g.city}, ${g.address}` && (
                        <div className="text-xs text-gray-500">{g.city}, {g.address}</div>
                      )}
                    </Link>
                    <Badge variant="secondary" className="text-xs shrink-0">{g.items.length} пос.</Badge>
                  </div>
                  <div className="text-xs text-gray-500">
                    {g.items.map(p => (
                      <Link key={p.id} href={`/parcels/${p.id}`} className="inline-block mr-2 hover:underline">
                        {displayParcelNumber(p.internalNumber, p.journeyNumber)}
                      </Link>
                    ))}
                  </div>
                </div>
              ))}

              {courierPickups.length > 0 && (
                <div className="px-4 py-3">
                  <div className="flex items-start justify-between mb-1">
                    <div className="font-medium text-sm">🚐 Виклики курʼєра</div>
                    <Badge variant="secondary" className="text-xs shrink-0">{courierPickups.length} пос.</Badge>
                  </div>
                  <div className="space-y-1">
                    {courierPickups.map(p => {
                      const pt = parcelParties(p);
                      // ТЗ docx 10.12.26 (Різне, п.4): «в адресах має бути присутнє і місто виклику.
                      // Тобто повна адреса як у вікні Посилки рейсу» — «індекс, місто, вулиця
                      // будинок» з адреси Відправника (euAddressLine); текст з блоку «Виклик
                      // кур'єра» (лише вулиця/будинок) — запасний варіант для старих посилок.
                      const fullAddress = euAddressLine(euSideParty(p).address) || p.collectionAddress;
                      return (
                      <Link key={p.id} href={`/parcels/${p.id}`} className="block text-xs hover:bg-gray-50 rounded px-1">
                        <span className="font-mono">{displayParcelNumber(p.internalNumber, p.journeyNumber)}</span>
                        <span className="text-gray-500"> — {pt.sender.lastName} {pt.sender.firstName}</span>
                        {fullAddress && (
                          <span className="text-gray-700"> · {fullAddress}</span>
                        )}
                      </Link>
                      );
                    })}
                  </div>
                </div>
              )}

              {external.length > 0 && (
                <div className="px-4 py-3">
                  <div className="flex items-start justify-between mb-1">
                    <div className="font-medium text-sm">📦 Очікуємо локальної пошти</div>
                    <Badge variant="secondary" className="text-xs shrink-0">{external.length} пос.</Badge>
                  </div>
                  <div className="text-xs text-gray-500">
                    {external.map(p => (
                      <Link key={p.id} href={`/parcels/${p.id}`} className="inline-block mr-2 hover:underline">
                        {displayParcelNumber(p.internalNumber, p.journeyNumber)}
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {direct.length > 0 && (
                <div className="px-4 py-3">
                  <div className="flex items-start justify-between mb-1">
                    <div className="font-medium text-sm">🤝 Передати водію напряму</div>
                    <Badge variant="secondary" className="text-xs shrink-0">{direct.length} пос.</Badge>
                  </div>
                  <div className="text-xs text-gray-500">
                    {direct.map(p => (
                      <Link key={p.id} href={`/parcels/${p.id}`} className="inline-block mr-2 hover:underline">
                        {displayParcelNumber(p.internalNumber, p.journeyNumber)}
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        );
      })()}

      {/* Parcels list */}
      <Card>
        <CardHeader className="px-3 md:px-4 flex flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <CardTitle className="text-base">Посилки рейсу</CardTitle>
          {unpaidUa + unpaidOther > 0 && (
            <span className="text-xs text-gray-500">
              Не оплачено: <span className="text-blue-600 font-medium">в Україні {unpaidUa}</span>
              {' · '}<span className="text-red-600 font-medium">інші {unpaidOther}</span>
            </span>
          )}
        </CardHeader>
        <CardContent className="px-0 pb-0">
          {/* ТЗ docx 27.11.26 (відповідь клієнта 03.12): масова зміна статусу — Суперадмін. */}
          {isSuperAdmin && trip.parcels.length > 0 && (
            <div className="px-3 md:px-4 pb-2 flex flex-wrap items-center gap-2 text-sm border-b">
              <label className="flex items-center gap-2 cursor-pointer">
                <Checkbox
                  checked={trip.parcels.length > 0 && trip.parcels.every((p) => selectedIds.has(p.id))}
                  onCheckedChange={(c) => setSelectedIds(c === true ? new Set(trip.parcels.map((p) => p.id)) : new Set())}
                />
                Вибрати всі
              </label>
              {selectedIds.size > 0 && (<>
                <span className="text-gray-500">Вибрано: {selectedIds.size}</span>
                <Select value={bulkStatus} onValueChange={(v) => { setBulkStatus(v ?? ''); setBulkBlock(null); }}>
                  <SelectTrigger className="h-8 w-56">
                    <SelectValue>{bulkStatus ? STATUS_LABELS[bulkStatus as ParcelStatusType] : 'Новий статус…'}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {(trip.direction === 'eu_to_ua'
                      ? (['in_transit_to_ua', 'at_lviv_warehouse', 'at_nova_poshta', 'delivered_ua'] as ParcelStatusType[])
                      : (['in_transit_to_eu', 'delivered_eu', 'not_received'] as ParcelStatusType[])
                    ).map((s) => <SelectItem key={s} value={s}>{STATUS_LABELS[s]}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Button size="sm" onClick={() => handleBulkStatus(false)} disabled={!bulkStatus || bulkSaving}>
                  {bulkSaving ? 'Зміна…' : 'Змінити статус'}
                </Button>
              </>)}
              {bulkBlock && (
                <div className="basis-full text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1.5 flex flex-wrap items-center gap-2">
                  <span>{bulkBlock.message}</span>
                  {bulkBlock.canForce && (
                    <Button size="sm" variant="outline" onClick={() => handleBulkStatus(true)} disabled={bulkSaving}>
                      Змінити все одно
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="divide-y">
            {rows.map(row => {
              if (row.kind === 'ghost') {
                const g = row.ghost;
                return (
                  <div key={`g-${g.id}`} className="px-3 md:px-4 py-1.5 md:py-2 flex items-center gap-2 bg-gray-50 text-sm text-gray-500">
                    <span className="text-xs bg-gray-200 px-1.5 py-0.5 rounded font-mono">{formatJourneyNumber(row.num)}</span>
                    <span>
                      {g.toTrip
                        ? <>Перенесена до рейсу {tripRouteLabel(g.toTrip.country, g.toTrip.direction)} {formatDate(g.toTrip.departureDate)}</>
                        : <>Прибрана з рейсу</>}
                      {' · '}
                      <Link href={`/parcels/${g.parcel.id}`} className="font-mono hover:underline">{displayParcelNumber(g.parcel.internalNumber)}</Link>
                    </span>
                  </div>
                );
              }
              const p = row.parcel;
              // ТЗ docx 15.10.26: у списку посилок поїздки — завжди сторона й адреса в
              // країні призначення (Європа), як у Маршрутах: UA→EU — Отримувач,
              // EU→UA — Відправник. Раніше тут завжди був Отримувач (для рейсу до
              // України — київська адреса).
              const eu = euSideParty(p);
              const euCountry = eu.address?.country || trip.country;
              return (
              <div key={p.id} className="px-3 py-1.5 md:px-4 md:py-3 flex items-start justify-between hover:bg-gray-50">
                {isSuperAdmin && (
                  <div className="pt-0.5 pr-2 shrink-0">
                    <Checkbox
                      checked={selectedIds.has(p.id)}
                      onCheckedChange={(c) => setSelectedIds((prev) => {
                        const next = new Set(prev);
                        if (c === true) next.add(p.id); else next.delete(p.id);
                        return next;
                      })}
                      aria-label="Вибрати посилку"
                    />
                  </div>
                )}
                <Link href={`/parcels/${p.id}`} className="flex-1 min-w-0">
                  {/* ТЗ docx 11.10.26 / 12.10.26: номер у поїздці є з моменту прив'язки до рейсу;
                      «без №» — лише для рейсів поза поїздкою.
                      ТЗ docx 03.11.26 (Рейси, п.2): першим у рядку — те, за чим групуємо.
                      ТЗ docx 27.11.26: Україна → Європа — поруч із номером ТТН.
                      ТЗ docx 30.12.26 (п.2): номер більший за ТТН, жирний, кольором оплати. */}
                  {(() => {
                    const localNo = formatLocalNumber(p.journeyNumber, p.totalPlacesCount);
                    const { lead, rest } = leadOfRecord(eu.address, groupMode, localNo);
                    const ttn = p.direction === 'ua_to_eu' && p.npTtn ? p.npTtn : '';
                    const numberTag = localNo ? (
                      <span className="shrink-0 inline-flex items-baseline gap-2">
                        <LocalNumber value={localNo} payment={p} />
                        {ttn && <span className="font-mono text-xs text-gray-700">{ttn}</span>}
                      </span>
                    ) : (
                      <span className="text-[10px] text-gray-400 shrink-0" title="Рейс не прив'язаний до поїздки — номер у поїздці не присвоюється">без №</span>
                    );
                    const postal = (eu.address?.postalCode ?? '').trim().toUpperCase();
                    const city = (eu.address?.city ?? '').trim();
                    const street = [eu.address?.street, eu.address?.building].filter(Boolean).join(' ').trim();
                    return (<>
                      {/* ТЗ docx 30.12.26 (п.3): на смартфоні — два щільні рядки: «номер ТТН індекс»,
                          під номером — «місто вулиця будинок». */}
                      <div className="md:hidden text-sm leading-5 text-gray-900">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          {groupMode === 'number' ? (<>
                            {numberTag}
                            {postal && <span className="shrink-0">{postal}</span>}
                          </>) : (<>
                            {lead && <span className="font-semibold">{lead}</span>}
                            <span className="ml-auto">{numberTag}</span>
                          </>)}
                        </div>
                        <div className="break-words">
                          {groupMode === 'number'
                            ? ([city, street].filter(Boolean).join(', ') || (postal ? '' : 'Адресу не вказано'))
                            : (rest || (lead ? '' : 'Адресу не вказано'))}
                        </div>
                      </div>
                      <div className="hidden md:flex items-baseline gap-2">
                        {groupMode === 'number' ? numberTag : lead ? (
                          <span className="text-sm font-semibold text-gray-900 shrink-0">{lead}</span>
                        ) : null}
                        <span className="text-sm text-gray-900 min-w-0 break-words">
                          {(groupMode === 'number' ? euAddressLine(eu.address) : rest) || (lead && groupMode !== 'number' ? '' : 'Адресу не вказано')}
                        </span>
                        {groupMode !== 'number' && localNo && <span className="ml-auto">{numberTag}</span>}
                      </div>
                    </>);
                  })()}
                  <div className="text-xs text-gray-900 md:mt-0.5">
                    <span className="font-medium">{eu.roleLabel}:</span>{' '}
                    {[
                      withCountryCode(eu.party.phone, euCountry),
                      [eu.party.lastName, eu.party.firstName].filter(Boolean).join(' '),
                    ].filter(Boolean).join(' · ')}<span className="hidden md:inline">{` · ${p.direction === 'eu_to_ua' ? `${trip.country}-UA` : `UA-${trip.country}`}`}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                    <span className="font-mono text-xs text-gray-500">{withoutOrdinal(p.internalNumber)}</span>
                    {/* ТЗ docx 30.12.26 (п.3): на смартфоні вага й місця — тут, без окремої колонки. */}
                    <span className="md:hidden text-xs text-gray-500">
                      {p.totalWeight ? formatWeight(Number(p.totalWeight)) : '—'} · {p.totalPlacesCount} м.
                    </span>
                    <Badge className={`text-xs ${STATUS_COLORS[p.status]}`}>
                      {statusLabel(p.status, { tripCountry: trip.country, direction: p.direction, createdSource: p.createdSource, createdByRole: p.createdBy?.role })}
                    </Badge>
                  </div>
                </Link>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="hidden md:block text-right text-sm">
                    <div>{p.totalWeight ? formatWeight(Number(p.totalWeight)) : '—'}</div>
                    <div className="text-xs text-gray-400">{p.totalPlacesCount} м.</div>
                  </div>
                  {/* Прибрати посилку з рейсу може лише Суперадмін (як і керувати рейсом).
                      ТЗ docx 03.11.26 (п.3): у завершеному рейсі — ні. */}
                  {isSuperAdmin && tripStatus !== 'completed' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 md:h-7 text-red-400 hover:text-red-600"
                      title="Видалити посилку з рейсу"
                      onClick={(e) => { e.preventDefault(); setRemoveTarget(p); }}
                    >
                      &times;
                    </Button>
                  )}
                </div>
              </div>
              );
            })}
            {rows.length === 0 && (
              <div className="text-center py-6 text-gray-500 text-sm">
                Немає посилок. Створіть посилку кнопкою «Створити» або прив&apos;яжіть через сторінку посилки.
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* ТЗ docx 12.10.26 «Логістика/Рейси»: у кожному рейсі — і пасажири цього рейсу,
          з переходом до їхньої сторінки (і назад кнопкою «До рейсу»). */}
      <Card>
        <CardHeader className="py-3 px-4 flex flex-row items-center justify-between">
          <CardTitle className="text-base">
            Пасажири рейсу ({trip.passengers.length}{trip.passengerCapacity ? ` з ${trip.passengerCapacity}` : ''})
          </CardTitle>
          <Link href={`/passengers?tripId=${trip.id}`} className="text-sm text-blue-600 hover:underline">
            Відкрити →
          </Link>
        </CardHeader>
        <CardContent className="px-0 pb-0">
          <div className="divide-y">
            {trip.passengers.map((ps) => (
              <Link key={ps.id} href={`/passengers?tripId=${trip.id}`} className="px-4 py-2 flex items-start gap-2 hover:bg-gray-50">
                <span className="text-xs bg-gray-100 px-1.5 py-0.5 rounded font-mono font-semibold shrink-0" title="Місце">
                  {ps.seatNumber ?? '—'}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="text-sm">
                    {ps.lastName} {ps.firstName}
                    <span className="text-gray-400 ml-1">{ps.phone}</span>
                  </div>
                  {(ps.pickupAddress || ps.dropoffAddress) && (
                    <div className="text-xs text-gray-400">{ps.pickupAddress || '—'} → {ps.dropoffAddress || '—'}</div>
                  )}
                </div>
                <Badge className={`text-xs shrink-0 ${ps.isPaid ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'}`}>
                  {ps.isPaid ? 'Оплачено' : 'Не оплачено'}
                </Badge>
              </Link>
            ))}
            {trip.passengers.length === 0 && (
              <div className="text-center py-4 text-gray-500 text-sm">Пасажирів у рейсі немає.</div>
            )}
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={!!removeTarget}
        title="Ви дійсно хочете видалити посилку?"
        description={removeTarget ? <>Посилку {displayParcelNumber(removeTarget.internalNumber, removeTarget.journeyNumber)} буде прибрано з цього рейсу (сама посилка лишиться в системі).</> : null}
        confirmLabel="Так, видалити"
        destructive
        busy={removing}
        onConfirm={() => removeTarget && handleRemoveParcel(removeTarget.id)}
        onCancel={() => setRemoveTarget(null)}
      />
    </div>
  );
}
