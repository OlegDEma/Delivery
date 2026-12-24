'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { parcelParties } from '@/lib/parcels/party-snapshot';
import QRCode from 'qrcode';
import { Button } from '@/components/ui/button';
import { formatDate, formatAmount, formatWeight } from '@/lib/utils/format';
import { formatItn, formatPlaceItn } from '@/lib/utils/itn';
import { Code128 } from '@/components/shared/code128';
import { formatJourneyNumber } from '@/lib/utils/journey-number';
import { parcelNumberWithJourney, placeMarkingLabel } from '@/lib/parcels/display-number';

interface PrintData {
  itn: string;
  /** Per ТЗ §7 — на квитанції ТТН відображається поряд з ІТН коли є. */
  npTtn: string | null;
  internalNumber: string;
  shortNumber: number | null;
  /** ТЗ docx 11.10.26: номер у поїздці (001…N) — замість старого номера в рейсі. */
  journeyNumber: number | null;
  direction: string;
  totalPlacesCount: number;
  totalWeight: number | null;
  declaredValue: number | null;
  declaredValueCurrency?: string | null;
  payer: string;
  paymentMethod: string;
  paymentInUkraine: boolean;
  createdAt: string;
  status: string;
  sender: { firstName: string; lastName: string; phone: string };
  senderAddress: { city: string } | null;
  receiver: { firstName: string; lastName: string; phone: string };
  receiverAddress: { city: string; street: string | null; building: string | null; npWarehouseNum: string | null; country: string } | null;
  // ТЗ docx 26.07.26 (п.1): знімок сторін для accepted+ (див. parcelParties).
  senderSnapshot: unknown;
  receiverSnapshot: unknown;
  places: { placeNumber: number; weight: number | null; itnPlace: string | null; volumetricWeight: number | null }[];
  description: string | null;
  totalCost: number | null;
  /** «Пакет» — money sender transfers to receiver. Shown as separate (N) row. */
  parcelMoneyAmount: number | null;
  createdBy: { fullName: string } | null;
}

export default function PrintLabelPage() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<PrintData | null>(null);
  const [qrCodes, setQrCodes] = useState<Record<string, string>>({});

  useEffect(() => {
    fetch(`/api/parcels/${id}`).then(r => r.ok ? r.json() : null).then(setData);
  }, [id]);

  useEffect(() => {
    if (!data) return;
    async function generateQR() {
      const codes: Record<string, string> = {};
      const baseUrl = window.location.origin;
      for (const place of data!.places) {
        const itnCode = place.itnPlace || data!.itn;
        // QR contains URL so any phone camera opens tracking directly
        const qrUrl = `${baseUrl}/tracking?q=${encodeURIComponent(itnCode)}`;
        codes[itnCode] = await QRCode.toDataURL(qrUrl, { width: 100, margin: 1 });
      }
      setQrCodes(codes);
    }
    generateQR();
  }, [data]);

  if (!data) return <div className="text-center py-12">Завантаження...</div>;

  // ТЗ docx 26.07.26 (п.1): сторони — зі знімка для accepted+, живі для «Створена».
  const parties = parcelParties(data);

  return (
    <div className="p-2">
      {/* Screen controls */}
      <div className="print:hidden mb-4 flex gap-2">
        <Button onClick={() => window.print()}>Друкувати етикетки</Button>
        <Button variant="outline" onClick={() => window.history.back()}>Назад</Button>
      </div>

      {/* Print styles for 58mm thermal printer */}
      <style>{`
        @media print {
          @page { size: 58mm auto; margin: 2mm; }
          body { font-size: 10px !important; }
          .print-label { page-break-after: always; width: 54mm !important; }
          .print-label:last-child { page-break-after: avoid; }
        }
      `}</style>

      {/* Label per place */}
      {data.places.map((place) => {
        const qrKey = place.itnPlace || data.itn;
        return (
          <div key={place.placeNumber} className="print-label border-2 border-black p-2 mb-4 max-w-[58mm] mx-auto text-[10px] leading-tight">
            {/* ТЗ docx 07.10.26 (п.2.3): ІТН — лінійним штрихкодом Code 128 (основний
                код для сканера складу; у ньому ІТН місця «1310000144-2/3»), під ним — ІТН
                цифрами X-XX-XXXXXX-X. Малий QR лишається для камери телефона (відкриває
                відстеження). Короткий рейсовий номер — «звична схема» (рішення клієнта 07.10). */}
            <div className="border-b border-black pb-1 mb-1">
              <Code128 value={qrKey} height={34} className="w-full h-[34px]" />
              <div className="text-center font-mono font-bold text-[12px] mt-0.5 tracking-wide">
                {formatPlaceItn(qrKey)}
              </div>
              <div className="flex items-center justify-between mt-0.5">
                {qrCodes[qrKey] && (
                  <img src={qrCodes[qrKey]} alt="QR" width={46} height={46} className="shrink-0" />
                )}
                {data.journeyNumber != null && (
                  <div className="text-[20px] font-bold">№{formatJourneyNumber(data.journeyNumber)}</div>
                )}
              </div>
            </div>

            {/* Internal number - BIG. ТЗ docx 12.10.26: старий порядковий номер прибрано —
                номер у поїздці вже надруковано великим «№001» вище. */}
            <div className="text-center font-bold text-[14px] border-b border-dashed pb-1 mb-1">
              {/* ТЗ docx 23.12.26 (п.4): на етикетці кожного місця — його власний номер («Львів 2/3»). */}
              {placeMarkingLabel(data.internalNumber, null, place.placeNumber, data.places.length)}
            </div>

            {/* From */}
            <div className="mb-1">
              <div className="font-bold">ВІД:</div>
              <div>{parties.sender.lastName} {parties.sender.firstName}</div>
              <div>{parties.sender.phone}</div>
              {parties.sender.address && <div>{parties.sender.address.city}</div>}
            </div>

            {/* To */}
            <div className="mb-1">
              <div className="font-bold">КОМУ:</div>
              <div>{parties.receiver.lastName} {parties.receiver.firstName}</div>
              <div>{parties.receiver.phone}</div>
              {parties.receiver.address && (
                <div>
                  {parties.receiver.address.city}
                  {parties.receiver.address.street ? `, ${parties.receiver.address.street}` : ''}
                  {parties.receiver.address.building ? ` ${parties.receiver.address.building}` : ''}
                  {parties.receiver.address.npWarehouseNum ? ` | НП №${parties.receiver.address.npWarehouseNum}` : ''}
                </div>
              )}
            </div>

            {/* Details */}
            <div className="border-t border-gray-400 pt-0.5 text-[9px]">
              {data.description && <div>{data.description}</div>}
              <div>
                М: {place.placeNumber}/{data.totalPlacesCount} |
                В: {place.weight ? `${Number(place.weight).toFixed(1)}кг` : '—'}
                {place.volumetricWeight && Number(place.volumetricWeight) > 0 ? ` (об.${Number(place.volumetricWeight).toFixed(1)})` : ''}
              </div>
              <div>
                {data.payer === 'sender' ? 'Від' : 'Отр'} |
                {data.paymentMethod === 'cash' ? 'Гот' : 'Б/г'}
                {data.paymentInUkraine ? ' UA' : ''}
                {/* ТЗ docx 08.10.26: для Україна→Європа оголошена вартість — у гривнях. */}
                {data.declaredValue ? ` | Вар: ${Number(data.declaredValue).toFixed(0)}${data.declaredValueCurrency === 'UAH' ? ' грн' : '€'}` : ''}
              </div>
              <div>{formatDate(data.createdAt)}{data.createdBy ? ` | ${data.createdBy.fullName}` : ''}</div>
            </div>
          </div>
        );
      })}

      {/* Full receipt for client (print on separate page) */}
      <div className="print-label border-2 border-black p-2 mb-4 max-w-[58mm] mx-auto text-[10px] leading-tight">
        <div className="text-center font-bold text-[12px] mb-1">КВИТАНЦІЯ</div>
        <div className="text-center font-mono text-[11px] font-bold">{parcelNumberWithJourney(data.internalNumber, data.journeyNumber)}</div>
        {/* ТЗ docx 07.10.26: ІТН на квитанції знову друкуємо — правила його формування
            затверджено (за ТЗ 03.10.26 його тимчасово прибирали). */}
        <div className="text-center font-mono text-[10px] mb-0.5">ІТН: {formatItn(data.itn)}</div>
        {data.npTtn && (
          <div className="text-center text-[8px] mb-1">ТТН: {data.npTtn}</div>
        )}

        <div className="border-t border-black pt-1 mb-1">
          <div className="font-bold">ВІД:</div>
          <div>{parties.sender.lastName} {parties.sender.firstName}</div>
          <div>{parties.sender.phone}</div>
          {parties.sender.address && <div>{parties.sender.address.city}</div>}
        </div>

        <div className="mb-1">
          <div className="font-bold">КОМУ:</div>
          <div>{parties.receiver.lastName} {parties.receiver.firstName}</div>
          <div>{parties.receiver.phone}</div>
          {parties.receiver.address && (
            <div>
              {parties.receiver.address.city}
              {parties.receiver.address.street ? `, ${parties.receiver.address.street}` : ''}
              {parties.receiver.address.npWarehouseNum ? ` | НП №${parties.receiver.address.npWarehouseNum}` : ''}
            </div>
          )}
        </div>

        <div className="border-t border-black pt-1 mb-1">
          <div className="font-bold">ВІДПРАВЛЕННЯ:</div>
          {data.description && <div>{data.description}</div>}
          <div>Місць: {data.totalPlacesCount}</div>
          <div>Вага: {data.totalWeight ? formatWeight(Number(data.totalWeight)) : '—'}</div>
          {data.declaredValue && <div>Оголошена вартість: {formatAmount(Number(data.declaredValue))} {data.declaredValueCurrency === 'UAH' ? 'грн' : 'EUR'}</div>}
          {data.parcelMoneyAmount && Number(data.parcelMoneyAmount) > 0 && (
            // ТЗ: «у підтвердженні для Відправника сума, відображена у віконечку,
            // додається як окреме місце у вигляді числа в круглих дужках».
            <div>Пакет: ({Number(data.parcelMoneyAmount).toFixed(0)})</div>
          )}
          <div>Платник: {data.payer === 'sender' ? 'Відправник' : 'Отримувач'}</div>
          <div>Оплата: {data.paymentMethod === 'cash' ? 'Готівка' : 'Безготівка'}{data.paymentInUkraine ? ' (в Україні)' : ''}</div>
          {data.totalCost && <div className="font-bold mt-0.5">Вартість: {formatAmount(Number(data.totalCost))} EUR</div>}
        </div>

        <div className="border-t border-black pt-1 text-[8px] text-center">
          <div>{formatDate(data.createdAt)}</div>
          <div>Дякуємо за довіру!</div>
        </div>
      </div>
    </div>
  );
}
