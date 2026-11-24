'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { SendInvoiceButton } from '@/components/parcels/send-invoice-button';

/**
 * ТЗ docx 19.11.26: «додати можливість відправити рахунок платнику, зайшовши в уже створену
 * раніше посилку, а не лише на етапі створення» — кнопка з підписом на сторінці посилки
 * (вікно WhatsApp / Viber / SMS, як і в 04.11.26).
 *
 * Форми «Створити» / «Редагувати» з позначкою «Відправити рахунок» відкривають посилку з
 * ?invoice=1 — тоді вікно відкривається саме, з телефоном Платника, вказаним у формі
 * (sessionStorage `invoicePhone:<id>`). Параметр читаємо через useSearchParams: при переході
 * всередині застосунку window.location на момент першого рендеру ще стара.
 */
export function PayerInvoiceButton({
  parcelId,
  payer,
  disabled,
  onSent,
}: {
  parcelId: string;
  payer: string;
  disabled?: boolean;
  onSent?: () => void;
}) {
  const searchParams = useSearchParams();
  // Перше значення «засуваємо»: далі ?invoice=1 прибираємо з адреси, а вікно лишається відкритим.
  const [request] = useState(() => {
    const open = searchParams.get('invoice') === '1';
    let phone = '';
    if (open && typeof window !== 'undefined') {
      try { phone = window.sessionStorage.getItem(`invoicePhone:${parcelId}`) ?? ''; } catch { /* приватний режим */ }
    }
    return { open, phone };
  });

  // Прибираємо ?invoice=1 (і збережений телефон), щоб оновлення сторінки не відкривало вікно вдруге.
  useEffect(() => {
    if (!request.open) return;
    try { window.sessionStorage.removeItem(`invoicePhone:${parcelId}`); } catch { /* приватний режим */ }
    window.history.replaceState(null, '', window.location.pathname);
  }, [request.open, parcelId]);

  const toParty = payer === 'receiver' ? 'receiver' : 'sender';
  return (
    <SendInvoiceButton
      parcelId={parcelId}
      toParty={toParty}
      label={`Відправити рахунок ${toParty === 'receiver' ? 'Отримувачу' : 'Відправнику'}`}
      disabled={disabled}
      autoOpen={request.open}
      overridePhone={request.phone}
      onSent={onSent}
    />
  );
}
