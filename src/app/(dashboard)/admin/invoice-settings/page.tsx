'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from 'sonner';

interface InvoiceSettings {
  id: string;
  bankName: string | null;
  iban: string | null;
  accountHolder: string | null;
  swift: string | null;
  smsTemplate: string | null;
  uahPerEur: string | number;
  /** ТЗ docx 12.07.26: поточний курс НБУ (грн за 1 EUR), підтягується GET-ом. */
  nbuRateNow?: number | null;
  /** ТЗ docx 30.12.26 (п.7): «Курс 48,80 · готівковий» — за яким курсом рахунок був би зараз (Суперадмін). */
  invoiceRateNow?: string;
}

const PLACEHOLDERS_HELP = [
  '{{name}} — Прізвище Ім\'я платника',
  '{{amount}} — сума до оплати (EUR; при «Оплата в Україні» — у гривнях за готівковим курсом продажу євро)',
  // ТЗ docx 04.11.26 (п.7): «EUR» після {{amount}} у шаблоні сам замінюється на «грн».
  '{{currency}} — валюта суми: EUR або грн',
  // ТЗ docx 07.10.26: правила формування ІТН затверджено — {{itn}} знову в списку
  // (за ТЗ 03.10.26 його тимчасово прибирали).
  '{{itn}} — ІТН посилки (X-XX-XXXXXX-X)',
  '{{internalNumber}} — внутрішній номер посилки',
  '{{npTtn}} — ТТН Нової пошти (якщо введено)',
  '{{accountHolder}} — отримувач коштів (з реквізитів вище)',
  '{{iban}}, {{bankName}}, {{swift}} — інші реквізити',
];

export default function InvoiceSettingsPage() {
  const [settings, setSettings] = useState<InvoiceSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch('/api/admin/invoice-settings');
      if (cancelled) return;
      if (res.ok) {
        const data: InvoiceSettings = await res.json();
        if (!cancelled) setSettings(data);
      }
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  async function handleSave() {
    if (!settings) return;
    setSaving(true);
    const res = await fetch('/api/admin/invoice-settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bankName: settings.bankName,
        iban: settings.iban,
        accountHolder: settings.accountHolder,
        swift: settings.swift,
        smsTemplate: settings.smsTemplate,
        uahPerEur: Number(settings.uahPerEur) || 0,
      }),
    });
    setSaving(false);
    if (res.ok) {
      toast.success('Збережено');
    } else {
      const body = await res.json().catch(() => ({}));
      toast.error(body.error || 'Помилка');
    }
  }

  if (loading) return <div className="text-center py-12 text-gray-500">Завантаження...</div>;
  if (!settings) return <div className="text-center py-12 text-red-500">Не вдалося завантажити налаштування</div>;

  function update<K extends keyof InvoiceSettings>(field: K, value: InvoiceSettings[K]) {
    setSettings((prev) => (prev ? { ...prev, [field]: value } : prev));
  }

  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-bold mb-2">Реквізити для рахунка</h1>
      <p className="text-sm text-gray-500 mb-4">
        Реквізити банку та шаблон рахунку, який надсилається платнику (SMS, Viber або
        WhatsApp — кнопкою рахунку біля Отримувача / Відправника в посилці, або чекбоксом
        «Відправити рахунок» у формі посилки). При «Оплата в Україні» сума — у гривнях
        за готівковим курсом продажу євро у Львові на момент рахунку (недоступний — верхній
        курс міжбанку, далі — курс НБУ).
      </p>

      <Card>
        <CardHeader className="py-3 px-4">
          <CardTitle className="text-base">Банківські реквізити</CardTitle>
        </CardHeader>
        <CardContent className="px-4 pb-4 pt-0 space-y-3">
          <div>
            <Label className="text-xs">Отримувач (Account holder)</Label>
            <Input
              value={settings.accountHolder ?? ''}
              onChange={(e) => update('accountHolder', e.target.value)}
              placeholder="ФОП Іваненко І.І."
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Банк</Label>
              <Input
                value={settings.bankName ?? ''}
                onChange={(e) => update('bankName', e.target.value)}
                placeholder="ПриватБанк"
              />
            </div>
            <div>
              {/* ТЗ docx 12.07.26: замість надпису «SWIFT / BIC» — «ЄДРПОУ».
                  Поле в БД лишається swift (та сама підстановка {{swift}}). */}
              <Label className="text-xs">ЄДРПОУ</Label>
              <Input
                value={settings.swift ?? ''}
                onChange={(e) => update('swift', e.target.value)}
                placeholder="2236117857"
              />
            </div>
          </div>
          <div>
            <Label className="text-xs">IBAN</Label>
            <Input
              value={settings.iban ?? ''}
              onChange={(e) => update('iban', e.target.value)}
              placeholder="UA00 0000 0000 0000 0000 0000 0000 0"
              className="font-mono"
            />
          </div>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader className="py-3 px-4">
          <CardTitle className="text-base">Курс обміну</CardTitle>
        </CardHeader>
        <CardContent className="px-4 pb-4 pt-0 space-y-3">
          {settings.invoiceRateNow && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-900">
              <span className="font-medium">Рахунок у гривнях зараз</span>
              <span className="font-semibold">{settings.invoiceRateNow}</span>
            </div>
          )}
          {/* ТЗ docx 12.07.26: за курс береться курс НАЦБАНКУ на момент
              виставлення рахунку — автоматично, редагувати не потрібно. */}
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
            <div className="flex items-center justify-between text-sm">
              <span className="text-blue-900 font-medium">Курс НБУ (для оголошеної вартості)</span>
              <span className="font-mono font-semibold text-blue-800">
                {settings.nbuRateNow
                  ? `${Number(settings.nbuRateNow).toFixed(2)} грн / 1 EUR`
                  : 'НБУ недоступний'}
              </span>
            </div>
            <p className="text-xs text-blue-700 mt-1">
              За величину курсу береться офіційний курс Нацбанку на момент
              виставлення рахунку (конвертація оголошеної вартості UAH → EUR
              при розрахунку страхування).
            </p>
          </div>
          <div>
            <Label className="text-xs">Резервний курс (якщо НБУ недоступний), грн за 1 EUR</Label>
            <Input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              value={String(settings.uahPerEur ?? '')}
              onChange={(e) => update('uahPerEur', e.target.value)}
              placeholder="42.00"
              className="font-mono"
            />
            <p className="text-xs text-gray-500 mt-1">
              Використовується лише коли API НБУ не відповідає. Без курсу
              2500 грн × 1% дають 25 «EUR» страхування — система ведеться в EUR.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader className="py-3 px-4">
          {/* ТЗ docx 04.11.26 (п.7): рахунок — не лише SMS, а й Viber / WhatsApp. */}
          <CardTitle className="text-base">Шаблон рахунку (SMS, Viber, WhatsApp)</CardTitle>
        </CardHeader>
        <CardContent className="px-4 pb-4 pt-0 space-y-3">
          <Textarea
            value={settings.smsTemplate ?? ''}
            onChange={(e) => update('smsTemplate', e.target.value)}
            rows={6}
            className="font-mono text-sm"
          />
          <details className="text-xs text-gray-500">
            <summary className="cursor-pointer">Доступні підстановки</summary>
            <ul className="list-disc pl-5 mt-2 space-y-0.5">
              {PLACEHOLDERS_HELP.map((p) => <li key={p}>{p}</li>)}
            </ul>
          </details>
        </CardContent>
      </Card>

      <div className="mt-4">
        <Button onClick={handleSave} disabled={saving}>
          {saving ? 'Збереження…' : 'Зберегти'}
        </Button>
      </div>
    </div>
  );
}
