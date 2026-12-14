'use client';

import { Suspense, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { TripParcelListSheets, type TripListRow } from '@/components/trips/trip-parcel-list-sheets';
import { parcelParties } from '@/lib/parcels/party-snapshot';
import { tripRouteLabel } from '@/lib/constants/countries';
import { formatDate, formatAmount } from '@/lib/utils/format';
import { formatJourneyNumber, formatLocalNumber } from '@/lib/utils/journey-number';
import { withCountryCode } from '@/lib/utils/phone';
import { originalCityName } from '@/lib/utils/transliterate';
import { parcelListNotes, type NoteEntry } from '@/lib/parcels/list-note';
import { orderTripItems, parseTripGroupMode } from '@/lib/parcels/trip-grouping';

interface PrintAddr { country: string | null; city: string | null; street: string | null; building: string | null; postalCode: string | null }
interface PrintParcel {
  id: string;
  status: string;
  journeyNumber: number | null;
  internalNumber: string;
  totalPlacesCount: number;
  /** ТЗ docx 26.10.26: «Примітки» — нотатки посилки (форма Клієнта + «Додати нотатку»). */
  clientNote: string | null;
  statusHistory?: NoteEntry[];
  sender: { firstName: string; lastName: string; phone: string };
  receiver: { firstName: string; lastName: string; phone: string };
  senderAddress: PrintAddr | null;
  receiverAddress: PrintAddr | null;
  senderSnapshot: unknown;
  receiverSnapshot: unknown;
  /** ТЗ docx 19.11.26: вартість до оплати (EUR), платник, ваги, опис місць. */
  totalCost: number | string | null;
  isPaid: boolean;
  payer: 'sender' | 'receiver';
  totalWeight: number | string | null;
  totalVolumetricWeight: number | string | null;
  places?: { placeNumber: number; description: string | null }[];
}
interface PrintTrip {
  id: string;
  direction: string;
  country: string;
  departureDate: string;
  parcels: PrintParcel[];
  transfersOut: {
    id: string;
    journeyNumber: number | null;
    parcel: { id: string; internalNumber: string; tripId: string | null };
    toTrip: { direction: string; country: string; departureDate: string } | null;
  }[];
}

/** 12.5 → «12,5»; 10 → «10». */
/**
 * ТЗ docx 27.11.26: «самі ваги відображати в цілих числах, заокруглюючи їх по математичних
 * правилах (від 1 до 4 округлити до меншого, від 5 — округлити до більшого)»: 5,47 → 5; 4,5 → 5.
 */
function kg(v: number | string | null | undefined): string {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '';
  // +1e-9 — щоб 4,4999999… з двійкового подання не стало 4 замість 5 при 4,5.
  return String(Math.floor(n + 0.5 + 1e-9));
}

/** ТЗ docx 19.11.26: «вартість до оплати посилки у Євро». */
function costToPay(p: PrintParcel): string {
  if (p.isPaid) return 'оплачено';
  const n = Number(p.totalCost);
  if (!Number.isFinite(n) || n <= 0) return '';
  // ТЗ docx 10.12.26 (п.5): ціла сума — без копійок.
  return `${formatAmount(n).replace('.', ',')} €`;
}

/** ТЗ docx 19.11.26: опис кожного місця з «Опису місця»; одне місце — без номера. */
function placesText(p: PrintParcel): string {
  const places = (p.places ?? []).filter((pl) => pl.description?.trim());
  if (!places.length) return '';
  if ((p.places ?? []).length === 1) return places[0].description!.trim();
  return places.map((pl) => `${pl.placeNumber}) ${pl.description!.trim()}`).join('; ');
}

/**
 * ТЗ docx 11.10.26 / 12.10.26: друк списку посилок рейсу — А4, поля 25/10/10/10 мм, заголовок
 * «Рейс дата Напрямок», порядок — за групуванням рейсу (Місто / Індекс / Номер, ?group=),
 * рядки «Перенесена до рейсу …» на місці свого номера.
 *
 * ТЗ docx 19.11.26: новий вигляд запису — за зразком клієнта (див.
 * components/trips/trip-parcel-list-sheets): місто/вулиця/№ будинку/індекс і телефон/ПІБ
 * Отримувача, вартість до оплати, примітка, опис місць, об'ємна/фактична вага, місто і
 * телефон Відправника; телефон платника — жирним. Маршрутний лист друкується як раніше.
 */
export default function TripPrintListPage() {
  // useSearchParams — під Suspense (вимога Next для клієнтських сторінок).
  return (
    <Suspense fallback={<div className="text-center py-12 text-gray-500">Завантаження…</div>}>
      <TripPrintList />
    </Suspense>
  );
}

function TripPrintList() {
  const { id } = useParams<{ id: string }>();
  const groupMode = parseTripGroupMode(useSearchParams().get('group'));
  const [trip, setTrip] = useState<PrintTrip | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch(`/api/trips/${id}`)
      .then(async (r) => { if (!r.ok) throw new Error(); return r.json(); })
      .then(setTrip)
      .catch(() => setError('Рейс не знайдено'));
  }, [id]);

  if (error) return <div className="text-center py-12 text-red-500">{error}</div>;
  if (!trip) return <div className="text-center py-12 text-gray-500">Завантаження…</div>;

  // Групування (Місто/Індекс) — за адресою сторони в Європі, як і в самому рейсі.
  const euSide = trip.direction === 'ua_to_eu' ? 'receiver' : 'sender';
  type Sortable = { num: number | null; addr: { city?: string | null; postalCode?: string | null } | null; row: TripListRow };
  const records = trip.parcels.map((p): Sortable => {
    const parties = parcelParties(p);
    const recv = parties.receiver;
    const snd = parties.sender;
    const ra = recv.address;
    const sa = snd.address;
    const numLabel = p.journeyNumber != null ? formatLocalNumber(p.journeyNumber, p.totalPlacesCount) : '';
    return {
      num: p.journeyNumber,
      addr: parties[euSide].address ?? null,
      row: {
        kind: 'record',
        key: p.id,
        num: numLabel || (p.totalPlacesCount > 1 ? `—/${p.totalPlacesCount}` : '—'),
        label: `№${numLabel || '—'}`,
        // ТЗ 19.11.26: «місто отримання — доцільове місто посилки — бажано писати в оригіналі».
        destCity: originalCityName(ra?.city, ra?.country),
        street: ra?.street || '',
        building: ra?.building || '',
        // ТЗ 12.10.26: індекс NL — літери великі.
        postal: (ra?.postalCode || '').toUpperCase(),
        receiverPhone: withCountryCode(recv.phone, ra?.country),
        receiverName: [recv.lastName, recv.firstName].filter(Boolean).join(' '),
        cost: costToPay(p),
        notes: parcelListNotes(p),
        placesText: placesText(p),
        volWeight: kg(p.totalVolumetricWeight),
        factWeight: kg(p.totalWeight),
        senderCity: sa?.city || '',
        // ТЗ docx 27.11.26: поштовий код — справа від назви міста (і Отримувача, і Відправника).
        senderPostal: (sa?.postalCode || '').toUpperCase(),
        senderPhone: withCountryCode(snd.phone, sa?.country),
        payer: p.payer === 'receiver' ? 'receiver' : 'sender',
      },
    };
  });
  const ghosts = trip.transfersOut
    .filter((g) => g.journeyNumber != null && g.parcel.tripId !== trip.id)
    .map((g): Sortable => ({
      num: g.journeyNumber,
      addr: null,
      row: {
        kind: 'ghost',
        key: `g-${g.id}`,
        num: formatJourneyNumber(g.journeyNumber),
        text: g.toTrip
          ? `Перенесена до рейсу ${tripRouteLabel(g.toTrip.country, g.toTrip.direction)} ${formatDate(g.toTrip.departureDate)}`
          : 'Прибрана з рейсу',
      },
    }));
  // ТЗ docx 26.10.26: «Номер» — рядки «Перенесена…» на місці свого номера; Місто/Індекс —
  // посилки за групами, рядки «Перенесена…» (без адреси) — у кінці.
  const byNum = (s: Sortable) => s.num;
  const rows = (groupMode === 'number'
    ? orderTripItems([...records, ...ghosts], 'number', (s) => s.addr, byNum)
    : [...orderTripItems(records, groupMode, (s) => s.addr, byNum), ...orderTripItems(ghosts, 'number', () => null, byNum)]
  ).map((s) => s.row);

  return (
    <TripParcelListSheets
      title={`Рейс ${formatDate(trip.departureDate)} ${tripRouteLabel(trip.country, trip.direction)}`}
      rows={rows}
    />
  );
}
