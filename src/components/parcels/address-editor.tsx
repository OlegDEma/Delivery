'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CapitalizeInput } from '@/components/shared/capitalize-input';
import { FieldHint } from '@/components/shared/field-hint';
import { AddressInput } from '@/components/parcels/address-input';
import { formatPostalCodeInput, postalInputMode } from '@/lib/utils/postal-code';

export interface AddressEditorState {
  deliveryMethod: string; // 'address' | 'np_warehouse' | 'pickup_point'
  postalCode: string;
  city: string;
  street: string;
  building: string;
  landmark: string;
  npWarehouseNum: string;
  pickupPointText: string;
}

export interface AddressEditorProps {
  state: AddressEditorState;
  onChange: (next: Partial<AddressEditorState>) => void;
  /** Optional title above the editor (e.g. "Адреса доставки"). */
  title?: string;
  cityPlaceholder?: string;
  /** Whether to show the delivery-method selector (default true). */
  showDeliveryMethod?: boolean;
  /** ISO country code (UA / NL / AT / DE). When provided, city & street
   *  fields use AddressInput with autocomplete + Latin keyboard for EU. */
  country?: string | null;
  /**
   * Per ТЗ — для відправника опція "address" має називатись «Адреса
   * відправки» (бо звідти забирають), для отримувача — «Адресна доставка»
   * (бо туди привозять). Default 'receiver' зберігає попередню поведінку.
   */
  role?: 'sender' | 'receiver';
}

/**
 * Inline address editor used on both Receiver and Sender blocks of the
 * /parcels/new form. Mirrors the "Новий клієнт" dialog so worker sees the
 * same fields whether they create a new client or edit a chosen one inline.
 *
 * Fields per ТЗ: «Адреса» selector → 3 options (Адресна доставка / Відділення /
 * Пункт збору), Індекс (postal code) before Населений пункт, виразні заголовки.
 */
// Hoisted out of AddressEditor — declaring components inside render resets
// their state each render and trips the react-hooks/static-components rule.
function SectionTitle({ children }: { children: React.ReactNode }) {
  return <p className="text-sm font-bold text-blue-700 underline underline-offset-4">{children}</p>;
}

export function AddressEditor({
  state,
  onChange,
  title,
  cityPlaceholder,
  showDeliveryMethod = true,
  country,
  role = 'receiver',
}: AddressEditorProps) {
  const dm = state.deliveryMethod || 'address';
  // When country is known we wire AddressInput (autocomplete + Latin keyboard
  // for EU per ТЗ). Otherwise fall back to CapitalizeInput so editor still
  // works in screens that don't pass country down yet.
  const useAutocomplete = !!country;
  // Lable of the "address" delivery method differs for sender vs receiver.
  const addressMethodLabel = role === 'sender' ? 'Адреса відправки' : 'Адресна доставка';

  return (
    <div className="space-y-2">
      {title && (
        <Label className="text-xs text-gray-500 font-medium">{title}</Label>
      )}
      {/* Per ТЗ: «надпис "Індекс" поставити справа від надрису "Адреса", а поле
          "Індекс" поставити справа від випадаючого списку "Адреса"». Також не
          дублювати назву методу нижче — селектор уже показує що вибрано. */}
      {showDeliveryMethod && (
        <div className="grid grid-cols-[1fr_8rem] gap-2 items-end">
          <div>
            <SectionTitle>Адреса</SectionTitle>
            <Select
              value={dm}
              onValueChange={(v) => onChange({ deliveryMethod: (v ?? 'address') })}
            >
              <SelectTrigger className="h-8">
                <SelectValue>
                  {dm === 'np_warehouse' ? 'Відділення' : dm === 'pickup_point' ? 'Пункт збору' : addressMethodLabel}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="address">{addressMethodLabel}</SelectItem>
                <SelectItem value="np_warehouse">Відділення</SelectItem>
                <SelectItem value="pickup_point">Пункт збору</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">
              Індекс <FieldHint text="Поштовий код, призначений даній адресі." />
            </Label>
            <Input
              value={state.postalCode}
              // ТЗ docx 12.10.26: NL-індекс — «1234 AB».
              onChange={(e) => onChange({ postalCode: formatPostalCodeInput(e.target.value, state.postalCode, country) })}
              placeholder={country === 'NL' ? '1234 AB' : '00-000'}
              inputMode={postalInputMode(country)}
              className="h-8"
            />
          </div>
        </div>
      )}

      <div className="border-l-2 border-blue-100 pl-3 space-y-2">
        {!showDeliveryMethod && (
          <div>
            <Label className="text-xs">
              Індекс <FieldHint text="Поштовий код, призначений даній адресі." />
            </Label>
            <Input
              value={state.postalCode}
              onChange={(e) => onChange({ postalCode: formatPostalCodeInput(e.target.value, state.postalCode, country) })}
              placeholder={country === 'NL' ? '1234 AB' : '00-000'}
              inputMode={postalInputMode(country)}
            />
          </div>
        )}
        <div>
          <Label className="text-xs">Населений пункт</Label>
          {useAutocomplete ? (
            <AddressInput
              field="city"
              country={country!}
              value={state.city}
              onChange={(v) => onChange({ city: v })}
              placeholder={cityPlaceholder}
            />
          ) : (
            <CapitalizeInput
              value={state.city}
              onChange={(v) => onChange({ city: v })}
              placeholder={cityPlaceholder}
            />
          )}
        </div>

        {dm === 'np_warehouse' && (
          <div>
            <Label className="text-xs">Номер складу/поштомату НП</Label>
            <Input
              value={state.npWarehouseNum}
              onChange={(e) => onChange({ npWarehouseNum: e.target.value })}
              placeholder="1"
              inputMode="numeric"
            />
          </div>
        )}

        {dm === 'pickup_point' && (
          <div>
            <Label className="text-xs">Опис пункту збору</Label>
            <Input
              value={state.pickupPointText}
              onChange={(e) => onChange({ pickupPointText: e.target.value })}
              placeholder="Назва, орієнтир, контакт..."
            />
          </div>
        )}

        {dm === 'address' && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-xs">Вулиця</Label>
                {useAutocomplete ? (
                  <AddressInput
                    field="street"
                    country={country!}
                    value={state.street}
                    onChange={(v) => onChange({ street: v })}
                  />
                ) : (
                  <CapitalizeInput
                    value={state.street}
                    onChange={(v) => onChange({ street: v })}
                  />
                )}
              </div>
              <div>
                <Label className="text-xs">Будинок</Label>
                <Input
                  value={state.building}
                  onChange={(e) => onChange({ building: e.target.value })}
                />
              </div>
            </div>
            <div>
              <Label className="text-xs">Орієнтир</Label>
              <Input
                value={state.landmark}
                onChange={(e) => onChange({ landmark: e.target.value })}
                placeholder="Біля магазину..."
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
