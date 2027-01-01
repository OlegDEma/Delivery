'use client';

import { NOTE_MAX, limitNoteInput } from '@/lib/constants/note';
import { Suspense, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { STATUS_COLORS, type ParcelStatusType } from '@/lib/constants/statuses';
import { STATUS_TRANSITIONS, isTerminal } from '@/lib/parcels/status-transitions';
import { statusLabel } from '@/lib/parcels/status-label';
import { canEditParcelData, canEditParcelParties } from '@/lib/parcels/edit-lock';
import { parcelParties } from '@/lib/parcels/party-snapshot';
import { useAuth } from '@/lib/hooks/use-auth';
import { Camera, StickyNote, Lock, Pencil } from 'lucide-react';
import { formatDateTime, formatDate, formatAmount } from '@/lib/utils/format';
import { summarizePartyAddress } from '@/lib/utils/address-summary';
import { formatWorkingDays, type Weekday } from '@/lib/constants/collection';
import { Breadcrumbs } from '@/components/shared/breadcrumbs';
import { CopyButton } from '@/components/shared/copy-button';
import { ParcelPartyEdit } from '@/components/parcels/parcel-party-edit';
import { SendInvoiceButton } from '@/components/parcels/send-invoice-button';
import { InvoiceHistory } from '@/components/parcels/invoice-history';
import { NoteText } from '@/components/shared/note-text';
import { PayerInvoiceButton } from '@/components/parcels/payer-invoice-button';
import { PhoneLink } from '@/components/shared/phone-link';
import { AddressLink } from '@/components/shared/address-link';
import { PartyShareButtons } from '@/components/shared/party-share-buttons';
import { ParcelDetailsCard } from '@/components/parcels/parcel-details-card';
import { ParcelPaymentCard } from '@/components/parcels/parcel-payment-card';
import { ParcelPlacesCard } from '@/components/parcels/parcel-places-card';
import { TripSelector, type TripOption } from '@/components/parcels/trip-selector';
import { toast } from 'sonner';
import { compressImageForUpload, PHOTO_TOO_LARGE_MESSAGE } from '@/lib/utils/image-compress';
import { isPickupPointPricing } from '@/lib/utils/pricing-flags';
import { messageParcelLabel, parcelCityLabel } from '@/lib/parcels/display-number';
import { CreateParcelButton } from '@/components/parcels/create-parcel-button';
import { formatItn } from '@/lib/utils/itn';
import { NO_TRIP_MESSAGE, OPERATOR_PHONE } from '@/lib/parcels/no-trip';
import { BarcodeScanButton } from '@/components/shared/barcode-scan-button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { STAFF_TRANSFER_STATUSES } from '@/lib/parcels/transfer-rules';
import { formatLocalNumber } from '@/lib/utils/journey-number';
import { tripRouteLabel, parcelRouteLabel } from '@/lib/constants/countries';
import { NpTtnCreate } from '@/components/parcels/np-ttn-create';
import { isValidNpTtn } from '@/lib/parcels/ttn-reminder';
import { TtnFoundBanner } from '@/components/parcels/ttn-found-banner';
import { SameReceiverNotice } from '@/components/parcels/same-receiver-notice';
import { ClientServiceNote } from '@/components/clients/client-service-note';

interface ParcelDetail {
  id: string;
  itn: string;
  internalNumber: string;
  sequentialNumber: number;
  shortNumber: number | null;
  /** ТЗ docx 11.10.26: номер у поїздці (001…N). */
  journeyNumber: number | null;
  direction: string;
  status: ParcelStatusType;
  /** ТЗ docx 26.07.26 (п.1): автор посилки — редагувати може лише він. */
  createdById: string | null;
  shipmentType: string;
  description: string | null;
  declaredValue: number | null;
  declaredValueCurrency?: string | null;
  totalWeight: number | null;
  totalVolumetricWeight: number | null;
  totalPlacesCount: number;
  payer: string;
  paymentMethod: string;
  paymentInUkraine: boolean;
  needsPackaging: boolean;
  doorstepDelivery: boolean;
  npTtn: string | null;
  /** ТЗ docx 04.10.26: рейсу до країни посилки в базі немає взагалі (з API). */
  noTripForCountry?: boolean;
  /** ТЗ docx 04.10.26 (п.3): нотатка Клієнта, введена при створенні замовлення. */
  clientNote: string | null;
  npTrackingStatus: string | null;
  estimatedDeliveryStart: string | null;
  estimatedDeliveryEnd: string | null;
  isPaid: boolean;
  totalCost: number | null;
  /** Cost components — used by the payment breakdown panel. */
  deliveryCost: number | null;
  packagingCost: number | null;
  insuranceCost: number | null;
  /** ТЗ docx 27.12.26 (п.1): «Відсоток за оголошену вартість». */
  declaredValueCost?: number | null;
  addressDeliveryCost: number | null;
  /** Per ТЗ — opt-in checkbox state at creation. */
  insuranceApplied?: boolean;
  /** «Пакет» — money sender transfers to receiver. */
  parcelMoneyAmount: number | null;
  parcelMoneyCost: number | null;
  /** ТЗ docx 04.11.26 (п.5): «Доплата за НП» (EUR). */
  npSurcharge: number | null;
  pickupPointCost: number | null;
  /** ТЗ docx 29.06.26: «Доставка до порога будинку». */
  doorstepCost?: number | null;
  createdAt: string;
  createdSource: string | null;
  sender: {
    id: string;
    firstName: string; lastName: string; phone: string;
    country?: string | null;
    /** ТЗ docx 27.11.26: службова примітка до Клієнта (лише для Працівників). */
    notes?: string | null;
    addresses: { city: string; street: string | null; country: string }[];
  };
  senderAddressId: string | null;
  senderAddress: {
    city: string; street: string | null; building: string | null;
    postalCode: string | null;
    landmark: string | null; country: string | null;
    deliveryMethod: string;
    npWarehouseNum: string | null;
    pickupPointText: string | null;
  } | null;
  receiver: {
    id: string;
    firstName: string; lastName: string; phone: string;
    country?: string | null;
    /** ТЗ docx 27.11.26: службова примітка до Клієнта (лише для Працівників). */
    notes?: string | null;
    addresses: { city: string; street: string | null; country: string }[];
  };
  receiverAddressId: string | null;
  receiverAddress: {
    city: string; street: string | null; building: string | null; apartment: string | null;
    postalCode: string | null;
    landmark: string | null; npWarehouseNum: string | null;
    pickupPointText: string | null;
    deliveryMethod: string; country: string;
  } | null;
  // ТЗ docx 26.07.26 (п.1): незмінний знімок сторін для accepted+ (див. parcelParties).
  senderSnapshot: unknown;
  receiverSnapshot: unknown;
  places: {
    id: string; placeNumber: number; weight: number | null; length: number | null;
    width: number | null; height: number | null; volumetricWeight: number | null;
    needsPackaging: boolean; packagingDone: boolean; itnPlace: string | null;
  }[];
  statusHistory: {
    status: string; changedAt: string; notes: string | null;
    /** ТЗ docx 26.10.26: запис — нотатка («Додати нотатку»), а не зміна статусу. */
    isNote: boolean;
    changedBy: { fullName: string } | null;
  }[];
  auditLog?: {
    id: string; event: string; actor: string | null;
    payload: unknown; createdAt: string;
  }[];
  photos?: string[];
  trip: { id: string; departureDate: string; country: string; direction: string; status?: string } | null;
  /** ТЗ docx 27.11.26: поїздку завершено (journeyLocked — і зміни заборонено цьому користувачу). */
  journeyCompleted?: boolean;
  journeyLocked?: boolean;
  assignedCourier: { id: string; fullName: string } | null;
  createdBy: { fullName: string; role: string } | null;
  // Collection
  collectionMethod: string | null;
  isMultiParcelPickup: boolean | null;
  collectionPointId: string | null;
  collectionDate: string | null;
  collectionAddress: string | null;
  collectedAt: string | null;
  collectionPoint: {
    id: string; name: string | null; country: string; city: string; address: string;
    postalCode: string | null; contactPhone: string | null; workingHours: string | null; workingDays: string[];
  } | null;
  collectedBy: { id: string; fullName: string } | null;
}

export default function ParcelDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user, role } = useAuth();
  const isSuperAdmin = role === 'super_admin';
  const [parcel, setParcel] = useState<ParcelDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [newStatus, setNewStatus] = useState('');
  const [npTtn, setNpTtn] = useState('');
  const [editTtn, setEditTtn] = useState(false);
  const [editTrip, setEditTrip] = useState(false);
  const [confirmDelivered, setConfirmDelivered] = useState(false);
  // ТЗ docx 09.10.26 (п.2): перенесення на інший рейс — «Ви дійсно хочете перенести посилку?»
  const [transferTripId, setTransferTripId] = useState<string | null>(null);
  const [transferring, setTransferring] = useState(false);
  // ТЗ docx 28.09.26 (скарга «нотатка з акаунта водія не створюється»):
  // замість window.prompt (на смартфоні браузер може його блокувати, і помилку
  // запиту ніде не було видно) — поле просто в сторінці + показ помилки сервера.
  const [noteDraft, setNoteDraft] = useState('');
  const [addingNote, setAddingNote] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [trips, setTrips] = useState<TripOption[]>([]);
  const [couriers, setCouriers] = useState<{ id: string; fullName: string }[]>([]);
  // Bumped after a successful send-invoice click — triggers <InvoiceHistory>
  // refetch without depending on the parent fetchParcel call.
  const [invoiceRefreshKey, setInvoiceRefreshKey] = useState(0);
  // ТЗ docx 18.08.26: оновлення історії «Надіслані підтвердження» після відправки.
  const [confirmRefreshKey, setConfirmRefreshKey] = useState(0);

  useEffect(() => {
    fetch('/api/trips').then(r => r.ok ? r.json() : []).then(setTrips);
    fetch('/api/users').then(r => r.ok ? r.json() : []).then((users: { id: string; fullName: string; role: string }[]) =>
      setCouriers(users.filter((u: { role: string }) => u.role === 'driver_courier' || u.role === 'warehouse_worker'))
    );
  }, []);

  async function handleAssignTrip(tripId: string) {
    // ТЗ docx 09.10.26 (п.2): посилка вже в рейсі → це перенесення, спершу перепитуємо.
    if (parcel?.trip && tripId && tripId !== parcel.trip.id) {
      setTransferTripId(tripId);
      return;
    }
    await fetch(`/api/parcels/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tripId: tripId || null }),
    });
    fetchParcel();
  }

  async function handleTransfer() {
    if (!transferTripId) return;
    setTransferring(true);
    const res = await fetch(`/api/parcels/${id}/transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tripId: transferTripId }),
    });
    setTransferring(false);
    if (res.ok) {
      toast.success('Посилку перенесено на інший рейс');
      setTransferTripId(null);
      setEditTrip(false);
      fetchParcel();
    } else {
      const d = await res.json().catch(() => ({}));
      toast.error(d.error || 'Не вдалося перенести посилку');
      setTransferTripId(null);
    }
  }

  async function handleAssignCourier(courierId: string) {
    await fetch(`/api/parcels/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assignedCourierId: courierId || null }),
    });
    fetchParcel();
  }

  async function fetchParcel() {
    const res = await fetch(`/api/parcels/${id}`);
    if (res.ok) {
      const data = await res.json();
      setParcel(data);
      setNpTtn(data.npTtn || '');
    }
    setLoading(false);
  }

  // ТЗ docx 26.07.26: «Прийняти до перевезення» — перехід «Створена» → accepted
  // (за напрямком). Служить і для staff-чернеток, і для клієнтських замовлень.
  // Саме тут бекенд робить незмінний знімок сторін.
  async function handleAcceptForTransport() {
    if (!parcel) return;
    const targetStatus = parcel.direction === 'eu_to_ua'
      ? 'accepted_for_transport_to_ua'
      : 'accepted_for_transport_to_eu';
    setSaving(true);
    const res = await fetch(`/api/parcels/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: targetStatus,
        statusNote: 'Прийнято до перевезення',
      }),
    });
    setSaving(false);
    if (res.ok) {
      toast.success('Посилку прийнято до перевезення');
      fetchParcel();
    } else {
      toast.error('Помилка прийняття');
    }
  }

  useEffect(() => { fetchParcel(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ТЗ docx 10.12.26 (п.7): перерахунок вартості за чинним тарифом (явна дія Працівника).
  async function recalculateCost() {
    const res = await fetch(`/api/parcels/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recalculate: true }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      toast.error(d.error || 'Не вдалося перерахувати вартість');
      throw new Error('recalc failed');
    }
    toast.success('Вартість перераховано за чинним тарифом');
    await fetchParcel();
  }

  async function handleStatusChange() {
    if (!newStatus) return;
    setSaving(true);
    await fetch(`/api/parcels/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: newStatus }),
    });
    setNewStatus('');
    await fetchParcel();
    setSaving(false);
  }

  // ТЗ docx 30.12.26 (п.6): «Доставлено» зі сторінки посилки — лише для оплаченої.
  async function handleDelivered() {
    if (!parcel?.isPaid) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/parcels/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: parcel.direction === 'eu_to_ua' ? 'delivered_ua' : 'delivered_eu' }),
      });
      if (res.ok) toast.success('Статус змінено: «Доставлено»');
      else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || 'Не вдалося змінити статус');
      }
      await fetchParcel();
    } catch {
      toast.error('Немає звʼязку з сервером. Спробуйте ще раз.');
    } finally {
      setSaving(false);
      setConfirmDelivered(false);
    }
  }

  async function handleSaveNpTtn() {
    setSaving(true);
    const res = await fetch(`/api/parcels/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ npTtn }),
    });
    // Відмову сервера показуємо — раніше поле просто закривалось.
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      toast.error(d.error || 'Не вдалося зберегти ТТН');
    }
    await fetchParcel();
    setSaving(false);
  }

  if (loading) return <div className="text-center py-12 text-gray-500">Завантаження...</div>;
  if (!parcel) return <div className="text-center py-12 text-red-500">Посилку не знайдено</div>;

  // Допустимі наступні статуси з матриці переходів.
  const nextStatuses = STATUS_TRANSITIONS[parcel.status] ?? [];

  // Після статусу "Прийнято до перевезення" редагування блоків «Місця»
  // (вага/розміри) та «Деталі» заборонене всім, окрім Суперадміна.
  // Базою для "locked" — всі статуси після прийому включно.
  const LOCKED_STATUSES: ParcelStatusType[] = [
    'accepted_for_transport_to_ua', 'in_transit_to_ua', 'at_lviv_warehouse', 'at_nova_poshta', 'delivered_ua',
    'accepted_for_transport_to_eu', 'in_transit_to_eu', 'at_eu_warehouse', 'delivered_eu',
  ];
  const isAccepted = LOCKED_STATUSES.includes(parcel.status);
  // ТЗ docx 26.07.26 (п.1): дані посилки редаговні лише у статусі «Створена» і
  // лише автором (super_admin — виняток). isEditLocked драйвить кнопку
  // «Редагувати», party-edit та readOnly карток.
  const canEdit = canEditParcelData(
    { status: parcel.status, createdById: parcel.createdById },
    { userId: user?.id ?? '', role: role ?? '' },
  );
  // ТЗ docx 27.11.26: поїздку завершено — посилку змінює лише Суперадмін (сервер теж відмовить).
  // Завершений РЕЙС більше не блокує: до кінця поїздки з посилками працюють усі.
  const tripCompleted = !!parcel.journeyLocked;
  const isEditLocked = !canEdit || tripCompleted;
  // ТЗ docx 23.12.26 (п.5): ТТН посилці в Україну дають саме ПІСЛЯ завершення рейсу («На складі у
  // Львові»), тож сам номер ТТН Працівник вписує і в завершеній поїздці.
  const canEditTtn = !tripCompleted || parcel.direction === 'eu_to_ua';
  // ТЗ docx 25.08.26: сторони (Отримувач/Відправник) редаговні у всіх посилках,
  // незалежно від статусу — заморозка 26.07 на них більше не поширюється.
  const canEditParties = canEditParcelParties({ role: role ?? '' });
  // ТЗ docx 26.07.26 (п.1): сторони для показу — зі знімка для accepted+, живі
  // для «Створена». Усі місця з ПІБ/тел/адресою беруть звідси.
  const parties = parcelParties(parcel);
  const isDraft = parcel.status === 'draft';
  // ТЗ docx 30.12.26 (п.6): індекс Отримувача — у заголовку поруч із містом.
  const receiverPostal = (parties.receiver.address?.postalCode ?? '').trim().toUpperCase();
  // Кінцевий статус «Доставлено» для напрямку — лише якщо з поточного статусу він дозволений.
  const deliveredStatus = nextStatuses.find((x) => x === (parcel.direction === 'eu_to_ua' ? 'delivered_ua' : 'delivered_eu')) ?? null;

  // ТЗ docx 08.08.26: текст ПІДТВЕРДЖЕННЯ (зведення посилки) для WhatsApp/Viber —
  // ЛИШЕ деталі відправлення (сторони, місця, вартість, напрямок), БЕЗ блоку
  // оплати/кур'єра/історії статусів (див. зображення у ТЗ).
  // ТЗ docx 07.10.26: правила формування ІТН затверджено (10 цифр з контрольною
  // цифрою Луна) — ІТН знову показуємо (його ховали за ТЗ 03.10.26 п.1), і
  // посилання на відстеження будуємо за ним.
  const trackingUrl = typeof window !== 'undefined'
    ? `${window.location.origin}/tracking?q=${encodeURIComponent(parcel.itn)}`
    : '';
  // ТЗ docx 17.08.26 (Частина третя, за фото): формат підтвердження —
  //   Посилка <номер без суфікса місць «1/2»>
  //   Рейс: <дата>(<КОД>)
  //   Отримувач / Відправник / Місць: N   (без ваги)
  //   <порожній рядок>
  //   Вартість / Напрямок / Опис / Відстежити
  // Рядок «ІТН: …» (ТЗ 17.08.26) повернуто за ТЗ docx 07.10.26; ТТН — додатково, коли є.
  // Суфікс кількості місць («135 Amstetten 1/2, …» → «135 Amstetten, …») прибираємо;
  // ТЗ docx 12.10.26: старий порядковий номер — теж, замість нього номер у поїздці.
  const parcelLabel = messageParcelLabel(parcel.internalNumber, parcel.journeyNumber);
  const confirmationMessage = [
    `Посилка ${parcelLabel}`,
    parcel.trip ? `Рейс: ${formatDate(parcel.trip.departureDate)}(${parcel.trip.country})` : null,
    `ІТН: ${formatItn(parcel.itn)}`,
    parcel.npTtn ? `ТТН: ${parcel.npTtn}` : null,
    `Отримувач: ${parties.receiver.lastName} ${parties.receiver.firstName}, ${parties.receiver.phone}`,
    `Відправник: ${parties.sender.lastName} ${parties.sender.firstName}, ${parties.sender.phone}`,
    `Місць: ${parcel.totalPlacesCount}`,
    '', // порожній рядок за ТЗ
    parcel.totalCost ? `Вартість: ${formatAmount(Number(parcel.totalCost))} EUR` : null,
    `Напрямок: ${parcelRouteLabel(parcel)}`,
    parcel.description ? `Опис: ${parcel.description}` : null,
    trackingUrl ? `Відстежити: ${trackingUrl}` : null,
  ].filter((l) => l !== null).join('\n');

  // ТЗ docx 17.08.26 (Частина перша): шапка посилки — після номера/міста йде код
  // країни доставки, кількість місць та прив'язка до рейсу. Код країни доставки:
  // eu_to_ua → UA; ua_to_eu → країна рейсу (NL/AT/DE).
  const destCC = parcel.direction === 'eu_to_ua' ? 'UA' : (parcel.trip?.country || '');
  const placesLabel = (n: number) => {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return `${n} місце`;
    if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return `${n} місця`;
    return `${n} місць`;
  };

  const isClientOrderPending =
    parcel.status === 'draft' &&
    (parcel.createdSource === 'client_web' || parcel.createdSource === 'client_telegram');

  return (
    <div className="max-w-3xl space-y-2">
      {/* ТЗ docx 12.10.26 «Переходи між сторінками»: шлях Посилки / Рейс (дата і куди) /
          номер посилки і місто — клік по Рейсу повертає в той самий рейс без меню. */}
      {/* ТЗ docx 04.11.26 (п.4): та сама чорна кнопка «Створити» — праворуч від шляху, щоб від
          перегляду посилки одразу переходити до створення наступної, минаючи інші закладки. */}
      <div className="flex items-start justify-between gap-2">
        {/* ТЗ docx 30.12.26 (п.6): назву посилки зі шляху прибрано (вона в заголовку нижче) — на її
            місці ІТН і ТТН. ТЗ docx 03.11.26 (п.4): поруч у рядок, ІТН — першим. */}
        <Breadcrumbs className="mb-0 min-w-0" items={[
          { label: 'Посилки', href: '/parcels' },
          ...(parcel.trip
            ? [{ label: `Рейс: ${formatDate(parcel.trip.departureDate)}(${parcel.trip.country})`, href: `/trips/${parcel.trip.id}` }]
            : []),
        ]}>
          <span className="inline-flex items-center gap-1 text-gray-700 whitespace-nowrap">
            ІТН <span className="font-mono font-medium">{formatItn(parcel.itn)}</span>
            <CopyButton text={parcel.itn} />
          </span>
          {parcel.npTtn ? (
            <span className="inline-flex items-center gap-1 text-gray-700 whitespace-nowrap">
              ТТН <span className="font-mono">{parcel.npTtn}</span>
              <CopyButton text={parcel.npTtn} />
              {canEditTtn && (
                <button
                  type="button"
                  onClick={() => setEditTtn((v) => !v)}
                  className="text-blue-600 hover:text-blue-800 inline-flex items-center"
                  aria-label="Редагувати ТТН"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              )}
            </span>
          ) : !canEditTtn ? null : (
            <button type="button" onClick={() => setEditTtn((v) => !v)} className="text-blue-600 hover:underline">
              + ТТН
            </button>
          )}
        </Breadcrumbs>
        <CreateParcelButton />
      </div>

      {/* ТЗ docx 27.11.26: прийшли зі сканування ТТН у «Новій посилці» — така посилка вже є. */}
      <Suspense fallback={null}>
        <TtnFoundBanner isDraft={isDraft} />
      </Suspense>

      {/* Client order — awaiting confirmation */}
      {/* ТЗ docx 26.07.26: будь-яка посилка «Створена» (staff чи клієнтська) —
          перевір дані і «Прийми до перевезення». Саме тут дані заморожуються. */}
      {/* ТЗ docx 03.11.26 (Посилка, п.1): пояснювальний текст прибрано, жовте поле — за
          розміром фраз, що залишились (заголовок і кнопка). */}
      {/* ТЗ docx 03.11.26 (п.3): у завершеному рейсі «Прийняти» не пропонуємо — рейс заблоковано. */}
      {isDraft && !tripCompleted && (
        <div className="w-fit max-w-full bg-gradient-to-r from-yellow-50 to-amber-50 border-2 border-yellow-300 rounded-lg px-3 py-2.5">
          <div className="flex items-start gap-2">
            <div className="text-xl leading-6">⚠️</div>
            <div>
              <div className="font-semibold text-yellow-900 mb-2">
                {isClientOrderPending ? 'Замовлення клієнта — очікує підтвердження' : 'Посилка «Створена» — очікує прийняття'}
              </div>
              <Button
                onClick={handleAcceptForTransport}
                disabled={saving}
                className="bg-yellow-600 hover:bg-yellow-700 text-white"
              >
                {saving ? 'Прийняття...' : '✓ Прийняти до перевезення'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ТЗ docx 30.12.26 (п.13): при прийнятті — чи є в рейсі ще посилки цьому Отримувачу. */}
      {isDraft && (
        <SameReceiverNotice receiverId={parcel.receiver.id} senderId={parcel.sender.id} tripId={parcel.trip?.id} excludeId={parcel.id} />
      )}

      {/* Header — ІТН та ТТН поряд у самому верху (за ТЗ). */}
      <div>
        {/* ТЗ docx 03.11.26 (Посилка, п.2–4): першим — локальний номер посилки («№ 106», з
            кількістю місць «№ 106/3», якщо їх більше одного); з «Wien 1, Рейс: 05.11.2026(AT)»
            прибрано «1» і «, Рейс:». Статус «Створена …», «AT · 1 місце», дату й автора бачить
            лише Суперадмін («ці дані важливі для Суперадміна»). Статус уже прийнятої посилки
            («Прийнято до перевезення в Україну», п.5) бачать усі — у «Створеної» його замінює
            жовте поле вище. */}
        <div className="flex items-center gap-2 mb-1 flex-wrap">
          {parcel.journeyNumber != null && (
            <span className="text-base font-mono font-semibold bg-gray-100 rounded px-1.5 py-0.5" title="Локальний номер посилки">
              № {formatLocalNumber(parcel.journeyNumber, parcel.totalPlacesCount)}
            </span>
          )}
          <h1 className="text-xl font-bold font-mono">
            {/* ТЗ docx 30.12.26 (п.6): дату рейсу (є у шляху) й олівець прибрано — замість них
                поштовий індекс Отримувача, якщо він є. */}
            {parcelCityLabel(parcel.internalNumber)}
            {receiverPostal && <> {receiverPostal}</>}
          </h1>
          {(isSuperAdmin || !isDraft) && (
            <Badge className={STATUS_COLORS[parcel.status]}>
              {statusLabel(parcel.status, {
                tripCountry: parcel.trip?.country, destCountry: parcel.receiverAddress?.country, direction: parcel.direction,
                createdSource: parcel.createdSource, createdByRole: parcel.createdBy?.role,
              })}
            </Badge>
          )}
          {/* ТЗ docx 30.12.26 (п.6): «Доставлено» — одразу тут, лише для оплаченої посилки. */}
          {deliveredStatus && !tripCompleted && (
            parcel.isPaid ? (
              <Button size="sm" className="bg-green-600 hover:bg-green-700 text-white" disabled={saving} onClick={() => setConfirmDelivered(true)}>
                ✓ Доставлено
              </Button>
            ) : (
              <Button
                size="sm" variant="outline" className="text-gray-400" aria-disabled="true"
                title="Доступно після оплати"
                onClick={() => toast.info('«Доставлено» можна поставити лише для оплаченої посилки — спершу прийміть оплату.')}
              >
                ✓ Доставлено
              </Button>
            )
          )}
        </div>
        {/* ТЗ docx 04.10.26: рейсу до цієї країни в базі немає взагалі.
            Якщо рейс є, але стара посилка (до автоприв'язки) ще не прив'язана, — нейтральний рядок. */}
        {!parcel.trip && !parcel.noTripForCountry && (
          <div className="text-sm text-gray-500 mb-1">Рейс ще не призначено.</div>
        )}
        {!parcel.trip && parcel.noTripForCountry && (
          <div className="text-sm text-orange-700 bg-orange-50 border border-orange-200 rounded px-2 py-1 mb-1">
            {NO_TRIP_MESSAGE.replace(OPERATOR_PHONE, '')}
            <a href={`tel:${OPERATOR_PHONE}`} className="font-medium underline">{OPERATOR_PHONE}</a>
          </div>
        )}
        {/* ТЗ docx 30.12.26 (п.6): «Перенести» і «Друк етикетки» — на місці, яке звільнили ІТН/ТТН;
            «Повторити» прибрано. Посилці без рейсу та сама кнопка дає його призначити
            (раніше — олівець біля номера). ТЗ docx 09.10.26 (п.2): перенесення — зі статусів
            «Створена», «Прийнято до перевезення», «В дорозі». */}
        <div className="flex gap-1.5 flex-wrap mb-1">
          {!tripCompleted && !editTrip && (!parcel.trip || STAFF_TRANSFER_STATUSES.includes(parcel.status)) && (
            <Button type="button" size="sm" variant="outline" onClick={() => setEditTrip(true)}>
              {parcel.trip ? '⇄ Перенести на інший рейс' : 'Призначити рейс'}
            </Button>
          )}
          <Link href={`/parcels/${parcel.id}/print`}>
            <Button variant="outline" size="sm">Друк етикетки</Button>
          </Link>
          {/* ТЗ-docx 03.06.2026 (Bug 1): «Редагувати» відкриває форму створення посилки з введеними
              даними (/parcels/[id]/edit). Прихована, коли посилку заблоковано. */}
          {!isEditLocked && (
            <Link href={`/parcels/${parcel.id}/edit`}>
              <Button variant="outline" size="sm">
                <Pencil className="w-3.5 h-3.5 mr-1" /> Редагувати
              </Button>
            </Link>
          )}
        </div>
        {isSuperAdmin && (
          <div className="text-xs text-gray-500 flex items-center gap-1.5 flex-wrap">
            {/* ТЗ docx 03.11.26 (п.4): код країни і кількість місць — лише Суперадміну. */}
            <span>{[destCC, placesLabel(parcel.totalPlacesCount)].filter(Boolean).join(' · ')} ·</span>
            <span>{formatDateTime(parcel.createdAt)}</span>
            {parcel.createdBy && <span className="text-gray-400">· {parcel.createdBy.fullName}</span>}
          </div>
        )}
        {/* ТЗ docx 04.10.26 (п.3): нотатка, яку Клієнт залишив при створенні замовлення. */}
        {parcel.clientNote && (
          <div className="mt-1 text-sm bg-amber-50 border border-amber-200 rounded px-2 py-1">
            <span className="text-amber-800 font-medium">Нотатка клієнта:</span>{' '}
            {/* ТЗ docx 19.11.26: текст до «!» — жирним. */}
            <NoteText text={parcel.clientNote} className="whitespace-pre-wrap break-words" />
          </div>
        )}
        {/* ТЗ docx 26.10.26: «Примітку для списку» прибрано — у «Примітки» друкованого
            списку йдуть нотатки посилки (нотатка Клієнта і «Додати нотатку»). */}

        <ConfirmDialog
          open={confirmDelivered}
          title="Посилку доставлено?"
          description="Після «Доставлено» статус більше не змінюється."
          confirmLabel="Так, доставлено"
          busy={saving}
          onConfirm={handleDelivered}
          onCancel={() => setConfirmDelivered(false)}
        />

        <ConfirmDialog
          open={!!transferTripId}
          title="Ви дійсно хочете перенести посилку?"
          description={(() => {
            const t = trips.find((x) => x.id === transferTripId);
            return t ? <>Посилка зникне з поточного рейсу і з&apos;явиться в рейсі {tripRouteLabel(t.country, t.direction)} {formatDate(t.departureDate)}.</> : null;
          })()}
          confirmLabel="Так, перенести"
          busy={transferring}
          onConfirm={handleTransfer}
          onCancel={() => setTransferTripId(null)}
        />

        {/* Редактор рейсу/кур'єра — відкривається кнопкою «Перенести» / «Призначити рейс». */}
        <div className="text-sm">
          {editTrip && (
            <div className="mt-2 space-y-2 border-t pt-2">
              <div className="flex items-center justify-between gap-2 text-xs text-gray-500">
                <span>{parcel.trip ? 'Оберіть рейс, на який перенести посилку:' : 'Оберіть рейс для посилки:'}</span>
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditTrip(false)}>Закрити</Button>
              </div>
              <TripSelector
                // ТЗ docx 09.10.26: перенесення — лише на рейс до тієї ж країни.
                trips={parcel.trip ? trips.filter((t) => t.country === parcel.trip!.country) : trips}
                direction={parcel.direction as 'eu_to_ua' | 'ua_to_eu'}
                selectedTripId={parcel.trip?.id || ''}
                onChange={(tripId) => handleAssignTrip(tripId)}
                compact
                // ТЗ docx 21.07.26 (п.2): лише рейси з країни Відправника. Країна — з АДРЕСИ
                // відправлення (клієнт може жити в Нідерландах, а відправляти з Києва).
                senderCountry={parcel.senderAddress?.country || parcel.sender?.country || null}
              />
              <div>
                <Label className="text-xs">Кур&apos;єр</Label>
                <Select
                  value={parcel.assignedCourier?.id || '_none'}
                  onValueChange={(v) => handleAssignCourier(v === '_none' ? '' : (v ?? ''))}
                >
                  <SelectTrigger>
                    <SelectValue>
                      {parcel.assignedCourier ? parcel.assignedCourier.fullName : 'Не призначено'}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="_none">Не призначено</SelectItem>
                    {couriers.map((c) => (
                      <SelectItem key={c.id} value={c.id}>{c.fullName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
        </div>

        {/* Inline TTN editor */}
        {editTtn && (
          <div className="mt-2 flex gap-2 items-center">
            <Input
              value={npTtn}
              onChange={(e) => setNpTtn(e.target.value)}
              placeholder="20000000000000"
              inputMode="numeric"
              className="font-mono max-w-xs"
            />
            {/* ТЗ docx 08.10.26: ТТН з паперової декларації — камерою, без ручного набору. */}
            <BarcodeScanButton onResult={(ttn) => setNpTtn(ttn)} label="Сканувати" />
            <Button size="sm" onClick={async () => { await handleSaveNpTtn(); setEditTtn(false); }} disabled={saving}>
              Зберегти
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setNpTtn(parcel.npTtn || ''); setEditTtn(false); }}>
              Скасувати
            </Button>
          </div>
        )}

        {/* ТЗ docx 23.12.26 (п.5): ТТН однією кнопкою — «На складі у Львові», ТТН ще немає. */}
        {parcel.direction === 'eu_to_ua' && parcel.status === 'at_lviv_warehouse' && !isValidNpTtn(parcel.npTtn)
          && parties.receiver.address?.deliveryMethod !== 'pickup_point' && (
          <NpTtnCreate
            parcelId={parcel.id}
            version={JSON.stringify([parties.receiver, parcel.totalWeight, parcel.totalPlacesCount, parcel.declaredValue, parcel.description])}
            onCreated={fetchParcel}
          />
        )}

      </div>

      {/* ТЗ docx 03.11.26 (Посилка, п.5): рядок «Редагувати дані цієї посилки може лише той, хто
          її створив» (і «дані заморожено») прибрано — кнопки «Редагувати» в такому разі просто
          немає. Лишилось попередження Суперадміну, що він править уже прийняту посилку. */}
      {tripCompleted && (
        <div className="rounded-lg border px-3 py-2 flex items-start gap-2 text-sm bg-gray-50 border-gray-300 text-gray-800">
          <Lock className="w-4 h-4 mt-0.5 shrink-0" />
          <div>Поїздку завершено — змінювати дані посилки може лише Суперадмін.</div>
        </div>
      )}
      {/* ТЗ docx 27.11.26: Суперадмін змінює дані і після завершення поїздки. */}
      {isSuperAdmin && parcel.journeyCompleted && (
        <div className="rounded-lg border px-3 py-2 flex items-start gap-2 text-sm bg-amber-50 border-amber-200 text-amber-800">
          <Lock className="w-4 h-4 mt-0.5 shrink-0" />
          <div>Поїздку завершено — для інших дані посилки заблоковано, змінювати можете лише ви як Суперадмін.</div>
        </div>
      )}
      {isSuperAdmin && isAccepted && !tripCompleted && !parcel.journeyCompleted && (
        <div className="rounded-lg border px-3 py-2 flex items-start gap-2 text-sm bg-amber-50 border-amber-200 text-amber-800">
          <Lock className="w-4 h-4 mt-0.5 shrink-0" />
          <div>Посилка вже у роботі. Редагування даних доступне тільки вам як Суперадміну.</div>
        </div>
      )}

      {/* Остання нотатка — за ТЗ видно зразу як заходиш в посилку. ТЗ docx 26.10.26: саме
          нотатка («Додати нотатку» Працівника чи Клієнта), не службовий запис зміни статусу. */}
      {(() => {
        const latestNote = parcel.statusHistory.find((h) => h.isNote && h.notes && h.notes.trim());
        if (!latestNote) return null;
        return (
          <div className="bg-yellow-50 border-l-4 border-yellow-400 rounded-r px-3 py-2 flex items-start gap-2">
            <StickyNote className="w-4 h-4 text-yellow-600 mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-sm text-yellow-900 whitespace-pre-wrap"><NoteText text={latestNote.notes} /></div>
              <div className="text-xs text-yellow-700 mt-0.5">
                {formatDateTime(latestNote.changedAt)}
                {latestNote.changedBy && ` · ${latestNote.changedBy.fullName}`}
              </div>
            </div>
          </div>
        );
      })()}

      {/* ТЗ: після «Доставлено» статус міняти не можна нікому. */}
      {isTerminal(parcel.status) && (
        <div className="bg-green-50 border border-green-200 rounded-lg px-3 py-2 flex items-center gap-2 text-sm text-green-800">
          <Lock className="w-4 h-4 shrink-0" />
          Посилка доставлена. Зміна статусу неможлива.
        </div>
      )}

      {/* Змінити статус — список обмежено правилами переходу (status-transitions.ts).
          Без Card-wrapper'a per ТЗ «максимально стиснути інфо-блоки». */}
      {/* ТЗ docx 03.11.26 (Посилка, п.5): рядок зміни статусу Працівнику не показуємо —
          «Прийняти до перевезення» сам ставить статус. Інші статуси Працівник/Водій міняють у
          Рейсах, Маршрутах і на Складі; тут ручна зміна лишилась Суперадміну. */}
      {isSuperAdmin && !tripCompleted && nextStatuses.length > 0 && !isTerminal(parcel.status) && (
        <div className="flex gap-2 items-center py-1">
          <Label className="text-xs text-gray-500 shrink-0">Статус:</Label>
          <Select value={newStatus} onValueChange={(v) => setNewStatus(v ?? '')}>
            {/* min-w-[14rem] так щоб довгі лейбли «Прийнято до перевезення в Україну»
                не обрізалися ні в trigger, ні в dropdown (SelectContent наслідує
                ширину trigger через --anchor-width). */}
            <SelectTrigger className="h-8 text-sm min-w-0 sm:min-w-[14rem] flex-1 max-w-[20rem]">
              <SelectValue>{newStatus ? statusLabel(newStatus, { tripCountry: parcel.trip?.country, destCountry: parcel.receiverAddress?.country, direction: parcel.direction }) : 'Виберіть…'}</SelectValue>
            </SelectTrigger>
            <SelectContent className="min-w-[14rem]">
              {nextStatuses.map((s) => (
                <SelectItem key={s} value={s}>{statusLabel(s, { tripCountry: parcel.trip?.country, destCountry: parcel.receiverAddress?.country, direction: parcel.direction })}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button onClick={handleStatusChange} disabled={!newStatus || saving} size="sm" className="h-8">
            {saving ? '...' : 'Змінити'}
          </Button>
        </div>
      )}

      {/* Відправник / Отримувач — компактно, з кнопкою олівця для редагування
          (per ТЗ: «можна редагувати дані Отримувача або Відправника» навіть
          після lock на вагу/розміри). Label-color відрізняє сторони. */}
      {/* ТЗ docx 30.12.26 (п.6): дві колонки — зліва сторона й під нею адреса (без країни), справа
          ПІБ і телефон, під ними — WA / Vb / SMS, олівець і рахунок. */}
      <div className="text-sm space-y-1.5 py-1.5 border-y">
        {(['receiver', 'sender'] as const).map((side) => {
          const party = parties[side];
          const live = parcel[side];
          const liveAddress = side === 'receiver' ? parcel.receiverAddress : parcel.senderAddress;
          const liveAddressId = side === 'receiver' ? parcel.receiverAddressId : parcel.senderAddressId;
          // ТЗ docx 15.07.26 (п.2): лише дані поточного способу доставки; 26.07.26 (п.1): для
          // accepted+ — зі знімка.
          const addr = party.address ? summarizePartyAddress(party.address, { compact: true }) : null;
          return (
            <div key={side} className="grid grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)] sm:grid-cols-[minmax(0,17rem)_minmax(0,1fr)] gap-x-3">
              <div className="min-w-0">
                <div className={`${side === 'receiver' ? 'text-blue-600' : 'text-green-600'} font-bold text-xs leading-5 uppercase tracking-wide`}>
                  {side === 'receiver' ? 'Отримувач' : 'Відправник'}
                </div>
                {party.address && addr && (
                  <div className="text-xs text-gray-700 break-words">
                    <AddressLink address={addr.main} mapQuery={summarizePartyAddress(party.address).main} />{addr.suffix}
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2 leading-5">
                  <span className="font-medium">{party.lastName} {party.firstName}</span>
                  <PhoneLink phone={party.phone} />
                </div>
                <div className="flex flex-wrap items-center gap-x-2">
                  {/* ТЗ docx 08.08.26: WhatsApp / Viber / SMS — надіслати підтвердження цій стороні. */}
                  <PartyShareButtons parcelId={parcel.id} toParty={side} phone={party.phone} message={confirmationMessage} notAccepted={parcel.status === 'draft'} onSent={() => setConfirmRefreshKey((n) => n + 1)} />
                  {/* ТЗ docx 25.08.26: дані сторін редаговні у ВСІХ посилках, незалежно від статусу. */}
                  {canEditParties && !tripCompleted && (
                    <ParcelPartyEdit
                      parcelId={parcel.id}
                      role={side}
                      direction={parcel.direction as 'eu_to_ua' | 'ua_to_eu'}
                      party={live}
                      address={liveAddress ? { ...liveAddress, id: liveAddressId } : null}
                      onSaved={fetchParcel}
                    />
                  )}
                  {/* Рахунок — для створеної, але ще не доставленої посилки. */}
                  <SendInvoiceButton
                    parcelId={parcel.id}
                    toParty={side}
                    disabled={parcel.status === 'delivered_ua' || parcel.status === 'delivered_eu'}
                    onSent={() => setInvoiceRefreshKey((k) => k + 1)}
                  />
                </div>
                {/* ТЗ docx 27.11.26: службова примітка до Клієнта — видно щоразу, коли він у посилці. */}
                <ClientServiceNote note={live.notes} compact />
              </div>
            </div>
          );
        })}
      </div>

      {/* ТЗ docx 01.07.26 (C4): при перегляді показуємо ОБРАНИЙ пункт збору
          з адресою та індексом (лише коли спосіб — «пункт збору»). */}
      {parcel.direction === 'eu_to_ua' && parcel.collectionMethod === 'pickup_point' && parcel.collectionPoint && (
        <div className="text-sm py-1 border-b">
          <span className="text-gray-500">Пункт збору:</span>{' '}
          <span className="font-medium">
            {parcel.collectionPoint.name
              ? `${parcel.collectionPoint.name} (${parcel.collectionPoint.city}, ${parcel.collectionPoint.address})`
              : `${parcel.collectionPoint.city}, ${parcel.collectionPoint.address}`}
          </span>
          {(parcel.collectionPoint.postalCode || parcel.senderAddress?.postalCode) && (
            <span className="text-gray-400 ml-1">· Індекс: {parcel.collectionPoint.postalCode || parcel.senderAddress?.postalCode}</span>
          )}
          {parcel.collectionPoint.workingDays?.length > 0 && (
            <div className="text-xs text-gray-400">
              📅 {formatWorkingDays(parcel.collectionPoint.workingDays as Weekday[])}
              {parcel.collectionPoint.workingHours ? ` · ${parcel.collectionPoint.workingHours}` : ''}
            </div>
          )}
        </div>
      )}

      {/* Параметри відправлення — read-only. Редагування через /edit. */}
      <ParcelPlacesCard
        parcelId={parcel.id}
        places={parcel.places}
        totalWeight={parcel.totalWeight}
        direction={parcel.direction}
        // For pricing lookup: the EU country is determined by (in order)
        // trip.country → collectionPoint.country → sender's address country.
        // Sender's registered address may be in UA (e.g. Ukrainian living in NL),
        // so we prefer actual logistics data.
        senderCountry={
          (parcel.trip?.country && parcel.trip.country !== 'UA' ? parcel.trip.country : null)
          || parcel.collectionPoint?.country
          || parcel.senderAddress?.country
          || parcel.sender.addresses[0]?.country
          || null
        }
        receiverCountry={parcel.receiverAddress?.country || null}
        receiverCity={parcel.receiverAddress?.city || null}
        receiverDeliveryMethod={parcel.receiverAddress?.deliveryMethod || null}
        declaredValue={parcel.declaredValue}
        declaredValueCurrency={parcel.declaredValueCurrency}
        needsPackaging={parcel.needsPackaging}
        doorstepDelivery={parcel.doorstepDelivery}
        // Insurance opt-in: prefer the explicit boolean if the column was
        // backfilled (post-migration), fall back to deriving from cost > 0
        // for historical data.
        insuranceEnabled={parcel.insuranceApplied ?? (Number(parcel.insuranceCost) > 0)}
        parcelMoneyAmount={parcel.parcelMoneyAmount}
        // ТЗ docx 04.11.26 (п.5): «Доплата за НП».
        npSurcharge={parcel.npSurcharge}
        isPickupPoint={isPickupPointPricing({ direction: parcel.direction, collectionMethod: parcel.collectionMethod, receiverDeliveryMethod: parcel.receiverAddress?.deliveryMethod })}
        isCourierPickup={parcel.direction === 'eu_to_ua' && parcel.collectionMethod === 'courier_pickup'}
        isMultiParcelPickup={!!parcel.isMultiParcelPickup}
        // ТЗ docx 10.12.26 (п.7, «Чому різні цифри?»): «Розрахунок вартості» показує ЗБЕРЕЖЕНУ
        // вартість — ту саму, що «До оплати». Раніше тут ішов живий перерахунок за чинним
        // тарифом: після зміни тарифу 11.12 посилка від 10.12 показувала 55,20 €, а до оплати 51 €.
        savedBreakdown={{
          deliveryCost: parcel.deliveryCost,
          insuranceCost: parcel.insuranceCost,
          declaredValueCost: parcel.declaredValueCost,
          packagingCost: parcel.packagingCost,
          doorstepCost: parcel.doorstepCost ?? null,
          parcelMoneyCost: parcel.parcelMoneyCost,
          npSurcharge: parcel.npSurcharge,
          totalCost: parcel.totalCost,
        }}
        onRecalculate={!isEditLocked && !parcel.isPaid ? recalculateCost : undefined}
        onUpdate={fetchParcel}
        readOnly={isEditLocked}
      />

      {/* Деталі й оплата — одна картка (ТЗ docx 30.12.26 п.6). Редагування через /edit. */}
      <ParcelDetailsCard parcel={parcel} onUpdate={fetchParcel} readOnly={isEditLocked} compact>
        <ParcelPaymentCard parcel={parcel} onUpdate={fetchParcel} locked={tripCompleted} embedded />
      </ParcelDetailsCard>

      {/* Invoice history — only renders when ≥1 SMS sent for this parcel. */}
      <InvoiceHistory parcelId={parcel.id} kind="invoice" refreshKey={invoiceRefreshKey} />
      {/* ТЗ docx 18.08.26: історія надісланих підтверджень (SMS/Viber/WhatsApp). */}
      <InvoiceHistory parcelId={parcel.id} kind="confirmation" refreshKey={confirmRefreshKey} />

      {/* «Вікно доставки (4 години)» прибрано — за ТЗ це поле
          потрібне лише в Маршрутах, а не в тілі посилки. */}

      {/* ТЗ E4: «Спосіб прийому посилки звідси забрати. Залишити лише для
          створення Нової посилки». Блок раніше показувався тут — прибрано. */}

      {/* ТЗ docx 04.10.26: рядок «Рейс: … | Кур'єр: …» внизу картки прибрано
          (і в Клієнта, і в Працівника). Редагування рейсу/кур'єра — олівцем у шапці. */}

      {/* ТЗ docx 19.11.26: «додати можливість відправити рахунок платнику, зайшовши в уже
          створену раніше посилку» — кнопка з підписом (вікно WhatsApp / Viber / SMS, як при
          створенні). Значки біля Отримувача/Відправника лишились для рахунку іншій стороні. */}
      <div className="flex gap-2 flex-wrap">
        {/* useSearchParams (?invoice=1) — під Suspense (вимога Next для клієнтських сторінок). */}
        <Suspense fallback={null}>
          <PayerInvoiceButton
            parcelId={parcel.id}
            payer={parcel.payer}
            disabled={parcel.status === 'delivered_ua' || parcel.status === 'delivered_eu'}
            onSent={() => setInvoiceRefreshKey((k) => k + 1)}
          />
        </Suspense>

      {/* Фото і нотатки — компактні кнопки-дії (замість повноцінних карток).
          ТЗ docx 03.11.26 (п.3): у завершеному рейсі — без змін. */}
      {!tripCompleted && (<>
        <label className="inline-flex items-center gap-1.5 px-2.5 h-7 text-[0.8rem] font-medium border rounded-lg bg-white cursor-pointer hover:bg-gray-50 transition-colors">
          <Camera className="w-4 h-4 text-gray-500" />
          Додати фото
          {parcel.photos?.length ? (
            <span className="ml-1 text-xs bg-blue-100 text-blue-700 px-1.5 rounded-full">
              {parcel.photos!.length}
            </span>
          ) : null}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              // Відповідь клієнта 30.10.26 («Додати фото» — НЕ ВИКОНАНО): фото з камери телефону
              // більше за ліміт хостингу 4,5 МБ відхилялось мовчки — стискаємо і кажемо про помилку.
              try {
                const formData = new FormData();
                formData.append('file', await compressImageForUpload(file));
                const res = await fetch(`/api/parcels/${id}/photos`, { method: 'POST', body: formData });
                if (!res.ok) {
                  const d = await res.json().catch(() => null);
                  toast.error(res.status === 413 ? PHOTO_TOO_LARGE_MESSAGE : d?.error || 'Не вдалося завантажити фото');
                }
              } catch {
                toast.error('Немає звʼязку з сервером. Спробуйте ще раз.');
              }
              fetchParcel();
            }}
          />
        </label>
        <Button size="sm" variant="outline" onClick={() => { setNoteDraft(''); setNoteOpen(true); }}>
          <StickyNote className="w-4 h-4 mr-1" /> Додати нотатку
        </Button>
      </>)}
      </div>

      {/* ТЗ docx 28.09.26: нотатка додається полем у сторінці (не нативним
          prompt, який на смартфоні може бути заблокований), а помилка сервера
          показується користувачу — раніше запит падав мовчки. */}
      {noteOpen && (
        <div className="border rounded-lg p-3 space-y-2 bg-amber-50/50">
          <Label className="text-xs text-gray-600">Нотатка до посилки</Label>
          <Input
            value={noteDraft}
            onChange={(e) => setNoteDraft(limitNoteInput(e.target.value))}
            placeholder="Напр. телефонуйте після 18:00"
            autoFocus
          />
          {/* ТЗ docx 27.12.26 (п.2а), 30.12.26 (п.10): до 40 знаків — один рядок у списку посилок. */}
          <div className="text-[11px] text-gray-400 text-right">{noteDraft.length}/{NOTE_MAX}</div>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={addingNote || !noteDraft.trim()}
              onClick={async () => {
                setAddingNote(true);
                try {
                  const res = await fetch(`/api/parcels/${id}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ status: parcel.status, statusNote: noteDraft.trim() }),
                  });
                  if (!res.ok) {
                    const data = await res.json().catch(() => null);
                    toast.error(data?.error || 'Не вдалося додати нотатку');
                    return;
                  }
                  toast.success('Нотатку додано');
                  setNoteOpen(false);
                  setNoteDraft('');
                  fetchParcel();
                } catch {
                  toast.error('Немає звʼязку з сервером. Спробуйте ще раз.');
                } finally {
                  setAddingNote(false);
                }
              }}
            >
              {addingNote ? 'Збереження…' : 'Зберегти нотатку'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setNoteOpen(false)} disabled={addingNote}>
              Скасувати
            </Button>
          </div>
        </div>
      )}

      {/* Галерея фото (якщо є) — під кнопкою */}
      {parcel.photos?.length ? (
        <div className="flex gap-2 flex-wrap">
          {parcel.photos!.map((url, i) => (
            <a key={i} href={url} target="_blank" rel="noopener noreferrer">
              <img
                src={url}
                alt={`Фото ${i + 1}`}
                className="w-16 h-16 object-cover rounded-lg border hover:opacity-80"
              />
            </a>
          ))}
        </div>
      ) : null}

      {/* ТЗ docx 03.11.26 (Посилка, п.6): «Історію статусів прибрати. Її може бачити лише
          Суперадмін». Так само службовий «Журнал операцій». */}
      {isSuperAdmin && (
      <Card>
        <CardHeader className="py-2 px-3">
          <CardTitle className="text-sm">Історія статусів</CardTitle>
        </CardHeader>
        <CardContent className="px-3 pb-3 pt-0">
          <div className="space-y-3">
            {parcel.statusHistory.map((h, i) => (
              <div key={i} className="flex gap-3">
                <div className="flex flex-col items-center">
                  <div className={`w-3 h-3 rounded-full ${i === 0 ? 'bg-blue-500' : 'bg-gray-300'}`} />
                  {i < parcel.statusHistory.length - 1 && (
                    <div className="w-0.5 flex-1 bg-gray-200 mt-1" />
                  )}
                </div>
                <div className="pb-3">
                  <div className="text-sm font-medium">
                    {statusLabel(h.status, { tripCountry: parcel.trip?.country, destCountry: parcel.receiverAddress?.country, direction: parcel.direction, createdSource: parcel.createdSource, createdByRole: parcel.createdBy?.role })}
                  </div>
                  <div className="text-xs text-gray-400">
                    {formatDateTime(h.changedAt)}
                    {h.changedBy && ` — ${h.changedBy.fullName}`}
                  </div>
                  {h.notes && <div className="text-xs text-gray-500 mt-0.5"><NoteText text={h.notes} /></div>}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
      )}

      {/* Audit Journal — other operations (deletions, cost overrides, etc.) */}
      {isSuperAdmin && parcel.auditLog && parcel.auditLog.length > 0 && (
        <Card>
          <CardHeader className="py-2 px-3">
            <CardTitle className="text-sm">Журнал операцій</CardTitle>
          </CardHeader>
          <CardContent className="px-3 pb-3 pt-0">
            <div className="divide-y">
              {parcel.auditLog.map((a) => (
                <div key={a.id} className="py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-gray-900">{a.event}</span>
                    <span className="text-gray-400">{formatDateTime(a.createdAt)}</span>
                  </div>
                  <div className="text-gray-500">{a.actor || 'Система'}</div>
                  {a.payload != null && typeof a.payload === 'object' && (
                    <div className="text-gray-400 font-mono break-all line-clamp-2 mt-0.5">
                      {JSON.stringify(a.payload)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
