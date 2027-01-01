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

/**
 * ТЗ docx 27.12.26 (п.2б): котра сторона посилки — в країні ЄС. За країнами адрес, а коли з
 * них не видно (адреси немає або обидві в ЄС) — за напрямком рейсу.
 */
function euSideOf(direction: string, senderCountry?: string | null, receiverCountry?: string | null): 'sender' | 'receiver' {
  if (senderCountry && receiverCountry && (senderCountry === 'UA') !== (receiverCountry === 'UA')) {
    return senderCountry === 'UA' ? 'receiver' : 'sender';
  }
  return direction === 'ua_to_eu' ? 'receiver' : 'sender';
}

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
  // ТЗ docx 30.12.26 (п.11): посилка із «загальними параметрами» — опис один на всі місця,
  // тож друкуємо його один раз, а не біля кожного місця.
  const texts = places.map((pl) => pl.description!.trim().toLowerCase());
  if (places.length === p.places!.length && texts.every((t) => t === texts[0])) return places[0].description!.trim();
  return places.map((pl) => `${pl.placeNumber}) ${pl.description!.trim()}`).join('; ');
}

/**
 * ТЗ docx 11.10.26 / 12.10.26: друк списку посилок рейсу — А4, поля 25/10/10/10 мм, заголовок
 * «Рейс дата Напрямок», порядок — за групуванням рейсу (Місто / Індекс / Номер, ?group=),
 * рядки «Перенесена до рейсу …» на місці свого номера.
 *
 * ТЗ docx 19.11.26: новий вигляд запису — за зразком клієнта (див.
 * components/trips/trip-parcel-list-sheets); телефони — звичайним шрифтом (ТЗ 30.12.26). Маршрутний лист
 * друкується як раніше.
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

  type Sortable = { num: number | null; addr: { city?: string | null; postalCode?: string | null } | null; row: TripListRow };
  const records = trip.parcels.map((p): Sortable => {
    const parties = parcelParties(p);
    // ТЗ docx 27.12.26 (п.2б): зліва ЗАВЖДИ сторона в країні ЄС (місто, індекс, телефон),
    // справа — в Україні, незалежно від того, хто Отримувач, а хто Відправник.
    const euSide = euSideOf(trip.direction, parties.sender.address?.country, parties.receiver.address?.country);
    const uaSide = euSide === 'receiver' ? 'sender' : 'receiver';
    const eu = parties[euSide];
    const ua = parties[uaSide];
    const numLabel = p.journeyNumber != null ? formatLocalNumber(p.journeyNumber, p.totalPlacesCount) : '';
    return {
      num: p.journeyNumber,
      // Групування (Місто/Індекс) — за адресою сторони в Європі, як і в самому рейсі.
      addr: eu.address ?? null,
      row: {
        kind: 'record',
        key: p.id,
        num: numLabel || (p.totalPlacesCount > 1 ? `—/${p.totalPlacesCount}` : '—'),
        label: `№${numLabel || '—'}`,
        // ТЗ 19.11.26: місто в Європі — в оригіналі.
        euCity: originalCityName(eu.address?.city, eu.address?.country),
        street: eu.address?.street || '',
        building: eu.address?.building || '',
        // ТЗ 12.10.26: індекс NL — літери великі.
        euPostal: (eu.address?.postalCode || '').toUpperCase(),
        euPhone: withCountryCode(eu.phone, eu.address?.country),
        euName: [eu.lastName, eu.firstName].filter(Boolean).join(' '),
        cost: costToPay(p),
        notes: parcelListNotes(p),
        placesText: placesText(p),
        volWeight: kg(p.totalVolumetricWeight),
        factWeight: kg(p.totalWeight),
        uaCity: ua.address?.city || '',
        // ТЗ docx 27.11.26: поштовий код — справа від назви міста.
        uaPostal: (ua.address?.postalCode || '').toUpperCase(),
        uaPhone: withCountryCode(ua.phone, ua.address?.country),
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
