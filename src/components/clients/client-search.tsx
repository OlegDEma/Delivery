'use client';

import { useState, useEffect, useRef } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ClientCreateForm, type ClientCreateMeta } from './client-create-form';
import { ClientServiceNote } from './client-service-note';
import { ReceiverSheetScanButton } from './receiver-sheet-scan-button';
import type { ReceiverFromSheet } from '@/lib/utils/receiver-sheet-ocr';
import { PhoneInput } from '@/components/shared/phone-input';
import { isAddressOnSide } from '@/lib/utils/pricing-flags';
import { phoneQueryCompleteness } from '@/lib/utils/phone';
import type { CountryCode } from '@/lib/constants/countries';

/**
 * ТЗ docx 26.11.26: форма створення відкривається сама, коли в пошуку набрано номер і нікого
 * не знайдено. Номер, довжина якого однозначна (UA, NL), — одразу; номер, що може бути довшим
 * (AT, DE, невідома країна), — коли Працівник перестав набирати на стільки мілісекунд.
 */
const AUTO_CREATE_IDLE_MS = 1500;

interface ClientResult {
  id: string;
  phone: string;
  firstName: string;
  lastName: string;
  middleName: string | null;
  country: string | null;
  /** ТЗ docx 27.11.26: службова примітка (лише для Працівників). */
  notes?: string | null;
  addresses: {
    id: string;
    country: string;
    city: string;
    street: string | null;
    building: string | null;
    apartment: string | null;
    postalCode: string | null;
    landmark: string | null;
    npWarehouseNum: string | null;
    npPoshtamatNum: string | null;
    deliveryMethod: string;
    usageCount: number;
  }[];
}

interface ClientSearchProps {
  label: string;
  /** meta несе відповідь «Це буде єдина посилка?» (docx 14.05.26 §a) для
   *  відправника при «Виклик кур'єра» — батько кладе її у collection-стан. */
  onSelect: (client: ClientResult, meta?: ClientCreateMeta) => void;
  onClear: () => void;
  selected?: ClientResult | null;
  /** Direction of the parcel (drives default country/phone code in "New client"). */
  direction?: 'eu_to_ua' | 'ua_to_eu';
  /** Role this client will play — sender or receiver. */
  role?: 'sender' | 'receiver';
  /**
   * Inline-edited phone number — per ТЗ: «Заповнену інформацію в кожному полі
   * можна, при бажанні, поміняти окремо ... наприклад лише номер телефону».
   * If parent passes onPhoneEdit, an edit-pencil appears on the selected card.
   */
  onPhoneEdit?: (newPhone: string) => void;
  /**
   * ТЗ (docx §5a): «після адреси додати відомості про місце і спосіб забору
   * посилки». Рендериться ВСЕРЕДИНІ голубого поля, відразу після рядка адреси.
   */
  summaryFooter?: React.ReactNode;
  /**
   * ТЗ docx 21.08.26 («Створити посилку» з Маршрутного листа): дані ручної
   * адреси з МЛ. Форма клієнта відкривається автоматично, вже заповнена цими
   * даними — працівникові лишається дозаповнити те, чого бракує.
   */
  /**
   * ТЗ docx 09.10.26 (п.6): тип екранної клавіатури поля пошуку. ТЗ docx 18.11.26: «При будь
   * якій потребі ввести цифри (номер телефону будь де, в тому числі у вікно пошуку) —
   * обов'язково цифрова клавіатура» — за замовчуванням 'tel' (раніше її мав лише пошук
   * Отримувача, а пошук Відправника відкривав звичайну клавіатуру).
   */
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
  /**
   * ТЗ docx 04.11.26 (п.1): автоперехід курсору. `flowId` — мітка поля пошуку (щоб на нього
   * могли перевести курсор), `autoFocus` — курсор тут одразу після відкриття форми,
   * `nextFocus` — куди перейти, коли Працівник підтвердив/створив клієнта.
   */
  flowId?: string;
  autoFocus?: boolean;
  nextFocus?: () => HTMLElement | null;
  prefill?: {
    phone?: string;
    firstName?: string;
    lastName?: string;
    country?: string;
    city?: string;
    street?: string;
    building?: string;
    postalCode?: string;
  } | null;
}

export function ClientSearch({ label, onSelect, onClear, selected, direction, role, onPhoneEdit, summaryFooter, prefill, inputMode = 'tel', flowId, autoFocus, nextFocus }: ClientSearchProps) {
  const [editingPhone, setEditingPhone] = useState(false);
  const [phoneDraft, setPhoneDraft] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ClientResult[]>([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  // ТЗ docx 26.11.26 + відповідь клієнта 03.12.26: дані з листка Отримувача («Сканувати листок»)
  // — форма створення перевідкривається вже заповненою (key — щоб підхопила нові значення).
  const [sheetData, setSheetData] = useState<ReceiverFromSheet | null>(null);
  const [sheetKey, setSheetKey] = useState(0);
  // Розпізнавання листка триває до півхвилини: результат, що прийшов, коли форму вже закрили,
  // не має заповнити наступну форму.
  const createOpenRef = useRef(false);
  useEffect(() => { createOpenRef.current = showCreateDialog; }, [showCreateDialog]);
  // Per ТЗ: при знаходженні клієнта в пошуку відкривається ТА САМА форма, що
  // й при «+», заповнена даними з останньої відправки. Кнопка «Зберегти»
  // підтверджує актуальність або зберігає правки.
  const [editCandidate, setEditCandidate] = useState<ClientResult | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wrapperRef = useRef<HTMLDivElement>(null);
  // ТЗ docx 04.11.26 (п.1): форми в діалогах — для першого віконця, і ознака «клієнта
  // підтверджено» — тоді після закриття діалогу курсор іде далі за алгоритмом.
  const createFormRef = useRef<HTMLFormElement>(null);
  const editFormRef = useRef<HTMLFormElement>(null);
  const confirmedRef = useRef(false);
  // ТЗ docx 04.11.26 (п.1): Enter, натиснутий поки пошук ще йде, — виконуємо по його завершенні.
  const searchingRef = useRef(false);
  const pendingEnterRef = useRef(false);
  // ТЗ docx 26.11.26: останній набраний запит (відповідь на старіший запит — ігноруємо),
  // час останнього натискання і таймер автовідкриття форми створення.
  const latestQueryRef = useRef('');
  const lastKeyAtRef = useRef(0);
  const autoCreateTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Країна цієї сторони посилки: Отримувач EU→UA і Відправник UA→EU — в Україні.
  const side: 'UA' | 'EU' | null = direction && role
    ? ((direction === 'eu_to_ua') === (role === 'receiver') ? 'UA' : 'EU')
    : null;
  const dialogInitialFocus = (form: React.RefObject<HTMLFormElement | null>) => () =>
    form.current?.querySelector<HTMLElement>('[data-flow-start]') ?? true;
  const dialogFinalFocus = () => {
    if (!confirmedRef.current) return true;
    confirmedRef.current = false;
    return nextFocus?.() ?? true;
  };

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      if (autoCreateTimerRef.current) clearTimeout(autoCreateTimerRef.current);
    };
  }, []);

  /**
   * ТЗ docx 26.11.26: «ввів в пошук номер телефону — нікого не знайдено — автоматично
   * завантажується форма створення відповідного Клієнта з уже введеними цифрами телефону».
   * Лише для номера (не для прізвища) і лише повного: неповний номер («067123456») показує
   * «Нікого не знайдено» і чекає решту цифр. Курсор у формі — на «Прізвище» (ТЗ 04.11.26 п.1).
   */
  function scheduleAutoCreate(value: string) {
    const kind = phoneQueryCompleteness(value, side);
    if (kind !== 'complete' && kind !== 'maybe') return;
    const wait = kind === 'complete' ? 0 : Math.max(0, AUTO_CREATE_IDLE_MS - (Date.now() - lastKeyAtRef.current));
    autoCreateTimerRef.current = setTimeout(() => {
      if (latestQueryRef.current !== value) return;
      handleOpenCreate();
    }, wait);
  }

  // ТЗ docx 21.08.26: прийшли з Маршрутного листа по кнопці «Створити посилку» —
  // одразу відкриваємо форму клієнта, заповнену даними адреси з МЛ.
  const prefillOpenedRef = useRef(false);
  useEffect(() => {
    if (!prefill || prefillOpenedRef.current || selected) return;
    prefillOpenedRef.current = true;
    setShowCreateDialog(true);
  }, [prefill, selected]);

  function handleSearch(rawValue: string) {
    // ТЗ docx 27.11.26: пошук Клієнта при створенні посилки — лише за номером телефону.
    // Літери не приймаємо (з фізичної клавіатури їх можна набрати і в поле type="tel").
    const value = rawValue.replace(/[^\d+\s()-]/g, '');
    setQuery(value);
    setSearchError('');
    latestQueryRef.current = value;
    lastKeyAtRef.current = Date.now();

    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (autoCreateTimerRef.current) clearTimeout(autoCreateTimerRef.current);

    if (value.length < 2) {
      setResults([]);
      setShowDropdown(false);
      setLoading(false);
      searchingRef.current = false;
      return;
    }

    searchingRef.current = true;
    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      let found: ClientResult[] | null = null;
      // ТЗ docx 26.11.26: відповідь на запит, який Працівник уже доповнив, не показуємо —
      // інакше «Нікого не знайдено» від старого запиту могло б відкрити форму не з тим номером.
      const stale = () => latestQueryRef.current !== value;
      try {
        // ТЗ docx 27.11.26: лише за номером телефону (phoneOnly) — прізвище й ім'я, а також
        // ТТН/ІТН посилок (пошук у посилках, ТЗ 26.11.26) тут більше не шукаємо. ТТН Нової пошти
        // скануємо кнопкою «Сканувати» поруч із напрямком.
        const params = new URLSearchParams({ q: value, limit: '10', phoneOnly: '1' });
        if (role) params.set('role', role);
        const res = await fetch(`/api/clients?${params}`);
        if (stale()) return;
        if (res.ok) {
          const data = await res.json();
          if (stale()) return;
          found = data.clients;
          setResults(data.clients);
          setShowDropdown(true);
        } else {
          setSearchError('Помилка пошуку');
          setShowDropdown(true);
        }
      } catch {
        if (!stale()) {
          setSearchError('Помилка мережі');
          setShowDropdown(true);
        }
      } finally {
        // Застаріла відповідь: новий запит уже йде і сам керує станом.
        if (!stale()) {
          setLoading(false);
          searchingRef.current = false;
          if (pendingEnterRef.current) {
            pendingEnterRef.current = false;
            if (found && found.length === 1) handleSelect(found[0]);
            else if (found && found.length === 0) handleOpenCreate();
          } else if (found && found.length === 0) {
            scheduleAutoCreate(value);
          }
        }
      }
    }, 300);
  }

  function handleSelect(client: ClientResult) {
    setQuery('');
    setShowDropdown(false);
    // Open the same modal as «+», prefilled — worker confirms with «Зберегти».
    // ТЗ docx 09.10.26: у клієнта бувають адреси в різних країнах (отримує в
    // Нідерландах, а відправляв з Києва). Форма підставляє addresses[0] — тож першою
    // ставимо адресу «потрібного боку» напрямку. Якщо такої немає — форма відкриється
    // з порожньою адресою (буде ДОДАНО нову), а не перепише адресу в іншій країні.
    if (direction && role) {
      const onSide = client.addresses.filter((a) => isAddressOnSide(a.country, direction, role));
      setEditCandidate({ ...client, addresses: onSide });
    } else {
      setEditCandidate(client);
    }
  }

  function handleEditConfirmed(client: ClientResult, meta?: ClientCreateMeta) {
    confirmedRef.current = true;
    setEditCandidate(null);
    onSelect(client, meta);
  }

  function handleOpenCreate() {
    if (autoCreateTimerRef.current) clearTimeout(autoCreateTimerRef.current);
    setShowDropdown(false);
    setShowCreateDialog(true);
  }

  function handleClientCreated(client: ClientResult, meta?: ClientCreateMeta) {
    confirmedRef.current = true;
    setShowCreateDialog(false);
    setSheetData(null);
    setQuery('');
    onSelect(client, meta);
  }

  // Визначаємо, чи запит схожий на телефон
  function getInitialPhone(): string | undefined {
    if (!query) return undefined;
    const digits = query.replace(/\D/g, '');
    if (query.startsWith('+') || digits.length >= 5) return query;
    return undefined;
  }

  // ── Голубе підсумкове поле обраного клієнта (ТЗ §E7/§E9) ──────────
  // Після вибору: лише голубе поле з підсумком + кнопка «Редагувати»
  // (хрестик-очищення лишаємо дрібним). Лейбл «Пошук...» — прибрано.
  const selectedCard = selected ? (() => {
    const addr = selected.addresses[0];
    const country = addr?.country || selected.country;
    return (
      <div className="flex items-start justify-between bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
        <div>
          <div className="font-medium text-sm">
            {selected.lastName} {selected.firstName}
            {selected.middleName ? ` ${selected.middleName}` : ''}
          </div>
          {editingPhone && onPhoneEdit ? (
            <div className="flex items-center gap-1 mt-1">
              <div className="flex-1">
                <PhoneInput
                  value={phoneDraft}
                  onChange={setPhoneDraft}
                  defaultCountry={(selected.country as CountryCode) || 'UA'}
                />
              </div>
              <button
                type="button"
                className="text-xs text-green-700 hover:text-green-800 font-medium px-1"
                onClick={() => { onPhoneEdit(phoneDraft); setEditingPhone(false); }}
              >✓</button>
              <button
                type="button"
                className="text-xs text-gray-400 hover:text-gray-700 px-1"
                onClick={() => setEditingPhone(false)}
              >×</button>
            </div>
          ) : (
            <div className="text-xs text-gray-600 flex items-center gap-2">
              <span>{selected.phone}</span>
              {onPhoneEdit && (
                <button
                  type="button"
                  className="text-[10px] text-blue-600 hover:underline"
                  onClick={() => { setPhoneDraft(selected.phone); setEditingPhone(true); }}
                  title="Змінити номер"
                >
                  ред.
                </button>
              )}
            </div>
          )}
          {country && (
            <div className="text-xs text-gray-500 mt-0.5">
              <span className="font-medium">Країна:</span> {country}
            </div>
          )}
          {addr && (
            <div className="text-xs text-gray-500">
              <span className="font-medium">Адреса:</span>{' '}
              {addr.city}
              {addr.street ? `, ${addr.street}` : ''}
              {addr.building ? ` ${addr.building}` : ''}
              {addr.npWarehouseNum ? ` | НП №${addr.npWarehouseNum}` : ''}
              {/* ТЗ docx 01.07.26: для сторони в країні ≠ UA обов'язково поштовий код. */}
              {country && country !== 'UA' && addr.postalCode ? `, індекс ${addr.postalCode}` : ''}
            </div>
          )}
          {/* ТЗ §5a: спосіб забору — всередині голубого поля, після адреси. */}
          {summaryFooter && (
            <div className="text-xs text-gray-500">{summaryFooter}</div>
          )}
          {/* ТЗ docx 27.11.26: службова примітка до Клієнта — завжди на виду при створенні посилки. */}
          <ClientServiceNote note={selected.notes} compact />
        </div>
        {/* ТЗ §E7/§E9: хрестик замінено на кнопку «Редагувати» (відкриває
            ту саму форму). Очищення лишаємо окремим дрібним посиланням. */}
        <div className="flex flex-col items-end gap-1 ml-2 shrink-0">
          <button
            type="button"
            onClick={() => setEditCandidate(selected)}
            className="text-xs font-medium text-blue-600 hover:text-blue-800"
          >
            Редагувати
          </button>
          <button
            type="button"
            onClick={onClear}
            className="text-[10px] text-gray-400 hover:text-red-500"
          >
            Очистити
          </button>
        </div>
      </div>
    );
  })() : null;

  return (
    <div ref={wrapperRef} className="relative space-y-1">
      {selected ? (
        selectedCard
      ) : (
      <>
      <Label className="text-xs text-gray-500">{label}</Label>
      <div className="flex gap-1">
        <Input
          value={query}
          onChange={(e) => handleSearch(e.target.value)}
          onFocus={() => {
            if (results.length > 0 || (query.length >= 2)) setShowDropdown(true);
          }}
          // ТЗ docx 27.11.26: лише телефон — поле телефонного типу (цифрова клавіатура на будь-якому
          // смартфоні, навіть де ігнорують inputmode).
          placeholder="Телефон..."
          type="tel"
          autoComplete="off"
          inputMode={inputMode}
          className="text-base flex-1"
          autoFocus={autoFocus}
          data-flow=""
          data-flow-id={flowId}
          enterKeyHint="search"
          // ТЗ docx 04.11.26 (п.1): Enter у пошуку — знайдено одного клієнта → відкриваємо
          // його для підтвердження; нікого не знайдено → форма створення (курсор на «Прізвище»).
          // Головну форму посилки Enter тут не відправляє.
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.stopPropagation();
            if (query.trim().length < 2) return;
            if (loading || searchingRef.current) { pendingEnterRef.current = true; return; }
            if (results.length === 1) handleSelect(results[0]);
            else if (results.length === 0 && showDropdown && !searchError) handleOpenCreate();
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 px-2 h-9 text-lg font-bold text-blue-600 hover:text-blue-700 hover:bg-blue-50"
          onClick={handleOpenCreate}
          title="Новий клієнт"
          aria-label="Новий клієнт"
        >
          +
        </Button>
      </div>
      {loading && (
        <div className="absolute right-14 top-8 text-xs text-gray-400">Завантаження...</div>
      )}

      {/* Порожню рамку (поки йде наступний пошук) не показуємо — раніше її заповнював рядок
          «Створити нового клієнта». */}
      {showDropdown && (searchError || results.length > 0 || (query.length >= 2 && !loading)) && (
        <div className="absolute z-[9999] w-full mt-1 bg-white border-2 border-blue-200 rounded-lg shadow-xl max-h-60 overflow-y-auto">
          {searchError ? (
            <div className="px-3 py-3 text-sm text-red-600">{searchError}</div>
          ) : (
            <>
              {results.map((c) => {
                const addr = c.addresses[0];
                const country = addr?.country || c.country;
                return (
                  <button
                    key={c.id}
                    type="button"
                    className="w-full text-left px-3 py-3 hover:bg-blue-50 border-b border-gray-100 last:border-0 transition-colors"
                    onClick={() => handleSelect(c)}
                  >
                    <div className="flex items-center justify-end gap-2 mb-0.5">
                      <span className="text-sm text-blue-600 font-mono shrink-0">{c.phone}</span>
                    </div>
                    <div className="font-semibold text-sm text-gray-900">{c.lastName} {c.firstName}</div>
                    <ClientServiceNote note={c.notes} compact />
                    {(country || addr) && (
                      <div className="text-xs text-gray-500 mt-0.5">
                        {country && <span className="font-medium text-gray-600">{country}</span>}
                        {country && addr && ' · '}
                        {addr && (
                          <>
                            {addr.city}
                            {addr.street ? `, ${addr.street}` : ''}
                            {addr.building ? ` ${addr.building}` : ''}
                            {addr.landmark ? ` (${addr.landmark})` : ''}
                            {addr.npWarehouseNum ? ` | НП №${addr.npWarehouseNum}` : ''}
                          </>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
              {/* ТЗ docx 26.11.26: рядок «+ Створити нового клієнта» прибрано — коли за набраним
                  номером нікого немає, форма створення відкривається сама (scheduleAutoCreate);
                  для пошуку за прізвищем лишаються кнопка «+» поруч і Enter. */}
              {results.length === 0 && query.length >= 2 && !loading && (
                <div className="px-3 py-3 text-sm text-gray-500">
                  Нікого не знайдено
                </div>
              )}
            </>
          )}
        </div>
      )}
      </>
      )}

      <Dialog open={showCreateDialog} onOpenChange={(o) => { setShowCreateDialog(o); if (!o) setSheetData(null); }}>
        {/* ТЗ docx 04.11.26 (п.1): нового клієнта починаємо з «Прізвище». */}
        <DialogContent className="max-h-[90vh] overflow-y-auto" initialFocus={dialogInitialFocus(createFormRef)} finalFocus={dialogFinalFocus}>
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-3 pr-6">
              {/* Per ТЗ: «вкладка Новий клієнт ... має називатись "Отримувач"
                  замість "Новий клієнт"» (analogously для Відправника). */}
              {role === 'receiver' ? 'Отримувач' : role === 'sender' ? 'Відправник' : 'Новий клієнт'}
              {/* ТЗ docx 26.11.26 + відповідь клієнта 03.12.26: «Сканувати листок» — праворуч від
                  «Отримувач» (друковані літери). */}
              {role === 'receiver' && (
                <ReceiverSheetScanButton
                  side={side}
                  onResult={(d) => {
                    if (!createOpenRef.current) return;
                    setSheetData(d);
                    setSheetKey((k) => k + 1);
                  }}
                />
              )}
            </DialogTitle>
          </DialogHeader>
          {sheetData && (
            <div className="text-xs rounded border border-green-200 bg-green-50 text-green-800 px-2 py-1.5">
              Дані з листка заповнено — перевірте їх і збережіть.
            </div>
          )}
          <ClientCreateForm
            key={sheetKey}
            formRef={createFormRef}
            onSuccess={handleClientCreated}
            onCancel={() => { setShowCreateDialog(false); setSheetData(null); }}
            initialPhone={sheetData?.phone || prefill?.phone || getInitialPhone()}
            direction={direction}
            role={role}
            // ТЗ docx 21.08.26: дані ручної адреси з Маршрутного листа.
            // ТЗ docx 26.11.26: або дані з листка Отримувача.
            prefillAddress={sheetData ? {
              lastName: sheetData.lastName ?? undefined,
              firstName: sheetData.firstName ?? undefined,
              middleName: sheetData.middleName ?? undefined,
              // Країна з листка — лише якщо це країна цієї сторони посилки (Отримувач в Україні не
              // стане «Нідерланди» через рядок Відправника на тому ж листку).
              country: sheetData.country && (!side || (sheetData.country === 'UA') === (side === 'UA'))
                ? sheetData.country : undefined,
              city: sheetData.city ?? undefined,
              street: sheetData.street ?? undefined,
              building: sheetData.building ?? undefined,
              postalCode: sheetData.postalCode ?? undefined,
              // «Нова пошта, відділення № 25» — спосіб «Пошта» з номером відділення.
              ...(sheetData.npWarehouseNum
                ? { deliveryMethod: 'np_warehouse' as const, npWarehouseNum: sheetData.npWarehouseNum }
                : {}),
            } : prefill || undefined}
          />
        </DialogContent>
      </Dialog>

      {/* Edit-existing dialog — opens on search-select per ТЗ. Same form, prefilled. */}
      <Dialog open={!!editCandidate} onOpenChange={(o) => { if (!o) setEditCandidate(null); }}>
        {/* ТЗ docx 04.11.26 (п.1): знайденого клієнта лишається підтвердити — курсор на «Зберегти». */}
        <DialogContent className="max-h-[90vh] overflow-y-auto" initialFocus={dialogInitialFocus(editFormRef)} finalFocus={dialogFinalFocus}>
          <DialogHeader>
            <DialogTitle>
              {role === 'receiver' ? 'Отримувач' : role === 'sender' ? 'Відправник' : 'Клієнт'}
              <span className="text-xs font-normal text-gray-500 ml-2">
                — підтвердьте або оновіть дані
              </span>
            </DialogTitle>
          </DialogHeader>
          {editCandidate && (
            <ClientCreateForm
              formRef={editFormRef}
              onSuccess={handleEditConfirmed}
              onCancel={() => setEditCandidate(null)}
              direction={direction}
              role={role}
              initialData={editCandidate}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
