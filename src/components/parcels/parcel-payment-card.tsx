'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatCurrency, formatDateTime, formatAmount } from '@/lib/utils/format';

interface ParcelPaymentCardProps {
  parcel: {
    id: string;
    totalCost: number | null;
    declaredValue: number | null;
    declaredValueCurrency?: string | null;
    paymentMethod: string;
    isPaid: boolean;
    paidAt?: string | null;
    costCurrency?: string;
    /** Cost components — for the breakdown row under the total. */
    deliveryCost?: number | null;
    insuranceCost?: number | null;
    packagingCost?: number | null;
    addressDeliveryCost?: number | null;
    pickupPointCost?: number | null;
    parcelMoneyCost?: number | null;
    parcelMoneyAmount?: number | null;
  };
  onUpdate: () => void;
  /** ТЗ docx 03.11.26 (п.3): рейс завершено — оплату не приймаємо і не скасовуємо. */
  locked?: boolean;
  /** ТЗ docx 30.12.26 (п.6): без власної картки й заголовка — усередині картки з деталями. */
  embedded?: boolean;
}

interface PaymentEntry {
  id: string;
  amount: number;
  currency: string;
  paymentMethod: string;
  paymentType: string;
  description: string | null;
  createdAt: string;
  receivedBy: { fullName: string } | null;
  /** ТЗ docx 30.12.26 (п.7): курс рахунку, за яким платили (лише Суперадміну). */
  rateNote?: string;
}

const METHOD_LABELS: Record<string, string> = { cash: 'Готівка', cashless: 'Безготівка' };

export function ParcelPaymentCard({ parcel, onUpdate, locked = false, embedded = false }: ParcelPaymentCardProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<PaymentEntry[]>([]);

  // IMPORTANT: payment amount must be the DELIVERY COST (calculated from
  // weight & dimensions), never the declared value. Declared value is what
  // the client says the goods are worth (for insurance/customs) — not what
  // they pay for shipping.
  const defaultAmount = parcel.totalCost ? String(parcel.totalCost) : '';
  const [amount, setAmount] = useState(defaultAmount);
  const [currency, setCurrency] = useState(parcel.costCurrency || 'EUR');
  const [method, setMethod] = useState(parcel.paymentMethod || 'cash');
  const [description, setDescription] = useState('');

  // Reset amount when parcel's totalCost changes (e.g. after recalc)
  useEffect(() => {
    setAmount(parcel.totalCost ? String(parcel.totalCost) : '');
  }, [parcel.totalCost]);

  async function loadHistory() {
    const res = await fetch(`/api/parcels/${parcel.id}/payment`);
    if (res.ok) setHistory(await res.json());
  }

  useEffect(() => {
    loadHistory();
  }, [parcel.id, parcel.isPaid]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleAccept(e: React.FormEvent) {
    e.preventDefault();
    if (!amount || Number(amount) <= 0) {
      toast.error('Вкажіть суму');
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/parcels/${parcel.id}/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: Number(amount),
          currency,
          paymentMethod: method,
          description: description || undefined,
        }),
      });
      if (res.ok) {
        toast.success('Оплату прийнято');
        setDialogOpen(false);
        setDescription('');
        onUpdate();
        loadHistory();
      } else {
        const d = await res.json();
        toast.error(d.error || 'Помилка');
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleCancel() {
    if (!confirm('Скасувати оплату? Записи в касі буде видалено.')) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/parcels/${parcel.id}/payment`, { method: 'DELETE' });
      if (res.ok) {
        toast.success('Оплату скасовано');
        onUpdate();
        loadHistory();
      } else {
        toast.error('Помилка');
      }
    } finally {
      setSaving(false);
    }
  }

  // Валюта — та, якою платили: рахунок у гривнях (оплата в Україні) раніше показувався як «2 440 EUR».
  const paidByCurrency = new Map<string, number>();
  for (const h of history) {
    if (h.paymentType === 'income') paidByCurrency.set(h.currency, (paidByCurrency.get(h.currency) ?? 0) + Number(h.amount));
  }
  const totalPaid = [...paidByCurrency].filter(([, sum]) => sum > 0).map(([cur, sum]) => formatCurrency(sum, cur)).join(' + ');

  const body = (<>
          {/* Summary */}
          <div className="flex items-center justify-between text-sm">
            <span className="text-gray-500">До оплати (вартість послуг)</span>
            <span className="font-semibold">
              {parcel.totalCost
                ? formatCurrency(Number(parcel.totalCost), parcel.costCurrency || 'EUR')
                : 'не розраховано'}
            </span>
          </div>

          {/* ТЗ §E4: вкладка «Оплата» — лише «До оплати» + сума. Детальний
              розпис компонентів вартості перенесено у блок «Розрахунок
              вартості» (голубе поле над «Місцями»). Тут — без дублювання. */}

          {!parcel.totalCost && !parcel.isPaid && (
            <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
              ⚠️ Вартість послуг ще не розрахована. Перед прийняттям оплати
              вкажіть вагу та розміри у блоці «Місця» — вартість підрахується
              за вагою + пакування + адресна доставка. Оголошена вартість
              ({parcel.declaredValue ? formatAmount(Number(parcel.declaredValue)) + ' ' + (parcel.declaredValueCurrency === 'UAH' ? 'грн' : 'EUR') : '—'}) —
              це заявлена вартість речей, а не плата за доставку.
            </div>
          )}

          {/* Status + Action */}
          {parcel.isPaid ? (
            <div className="bg-green-50 border border-green-200 rounded-lg p-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-medium text-green-800">
                    ✅ Оплачено {totalPaid}
                  </div>
                  {parcel.paidAt && (
                    <div className="text-xs text-green-700">
                      {formatDateTime(parcel.paidAt)}
                    </div>
                  )}
                  <div className="text-xs text-green-700">
                    Метод: {METHOD_LABELS[parcel.paymentMethod] || parcel.paymentMethod}
                  </div>
                </div>
                {!locked && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={handleCancel}
                  disabled={saving}
                  className="text-xs text-red-600 hover:text-red-700"
                >
                  Скасувати
                </Button>
                )}
              </div>
            </div>
          ) : locked ? (
            <div className="text-sm text-gray-500">Не оплачено. Рейс завершено — прийом оплати заблоковано.</div>
          ) : (
            <Button
              className="w-full bg-green-600 hover:bg-green-700"
              onClick={() => setDialogOpen(true)}
            >
              💰 Прийняти оплату
            </Button>
          )}

          {/* History */}
          {history.length > 0 && (
            <div className="border-t pt-2 mt-2">
              <div className="text-xs text-gray-500 mb-1">Історія оплат ({history.length}):</div>
              <div className="space-y-1">
                {history.map(h => (
                  <div key={h.id} className="flex items-start justify-between text-xs bg-gray-50 rounded p-1.5">
                    <div>
                      <div className="font-medium">
                        {h.paymentType === 'income' ? '+' : '-'}{formatAmount(Number(h.amount))} {h.currency}
                        <span className="text-gray-400 ml-1">({METHOD_LABELS[h.paymentMethod] || h.paymentMethod})</span>
                      </div>
                      {h.rateNote && <div className="text-gray-700">{h.rateNote}</div>}
                      {h.description && <div className="text-gray-500">{h.description}</div>}
                    </div>
                    <div className="text-right text-gray-400 shrink-0">
                      <div>{formatDateTime(h.createdAt)}</div>
                      {h.receivedBy && <div>{h.receivedBy.fullName}</div>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
  </>);

  return (
    <>
      {embedded ? <div className="space-y-1.5">{body}</div> : (
      <Card>
        <CardHeader className="py-2 px-3">
          <CardTitle className="text-sm">💰 Оплата</CardTitle>
        </CardHeader>
        <CardContent className="px-3 pb-3 pt-0 space-y-2">{body}</CardContent>
      </Card>
      )}

      {/* Accept payment dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Прийняти оплату</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleAccept} className="space-y-3">
            {parcel.totalCost ? (
              <div className="text-xs text-gray-600 bg-blue-50 border border-blue-200 rounded p-2">
                Вартість послуг (за вагою та розмірами): <b>{formatCurrency(Number(parcel.totalCost), parcel.costCurrency || 'EUR')}</b>
              </div>
            ) : (
              <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
                ⚠️ Вартість послуг не розрахована. Введіть суму вручну або
                спершу вкажіть вагу/розміри у блоці «Місця».
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label>Сума *</Label>
                <Input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                  autoFocus
                  className="text-base"
                  placeholder="0.00"
                />
              </div>
              <div>
                <Label>Валюта</Label>
                <Select value={currency} onValueChange={(v) => setCurrency(v ?? 'EUR')}>
                  <SelectTrigger><SelectValue>{currency}</SelectValue></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="EUR">EUR</SelectItem>
                    <SelectItem value="UAH">UAH</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Метод оплати</Label>
              <Select value={method} onValueChange={(v) => setMethod(v ?? 'cash')}>
                <SelectTrigger><SelectValue>{METHOD_LABELS[method]}</SelectValue></SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">Готівка</SelectItem>
                  <SelectItem value="cashless">Безготівка</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Нотатка (опціонально)</Label>
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Напр. чек №123, передплата..."
              />
            </div>
            <Button type="submit" className="w-full" disabled={saving}>
              {saving ? 'Збереження...' : 'Підтвердити оплату'}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
