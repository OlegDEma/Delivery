'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { type ParcelStatusType } from '@/lib/constants/statuses';
import { COUNTRY_LABELS, type CountryCode } from '@/lib/constants/countries';
import { formatDate } from '@/lib/utils/format';
import { parcelParties } from '@/lib/parcels/party-snapshot';
import { useAuth } from '@/lib/hooks/use-auth';
import { ROLES } from '@/lib/constants/roles';
import { ContactIcons } from '@/components/shared/contact-icons';
import { PhoneInput } from '@/components/shared/phone-input';
import { CapitalizeInput } from '@/components/shared/capitalize-input';
import { toast } from 'sonner';
import { formatPostalCodeInput, postalInputMode } from '@/lib/utils/postal-code';
import { parcelNumberWithJourney } from '@/lib/parcels/display-number';
import { formatJourneyNumber, formatLocalNumber } from '@/lib/utils/journey-number';
import { leadOfRecord } from '@/lib/parcels/trip-grouping';
import { CreateParcelButton } from '@/components/parcels/create-parcel-button';
import { LocalNumber, ParcelNumberLine } from '@/components/parcels/local-number';
import type { PaymentColorInput } from '@/lib/parcels/payment-color';
import { withCountryCode } from '@/lib/utils/phone';
import type { PrintListRow } from '@/components/shared/print-list-sheets';
import { parcelListNote, parcelListNotes, type NoteEntry } from '@/lib/parcels/list-note';
import { ROUTES_PRINT_KEY_PREFIX, type RoutesPrintPayload } from './print/payload';

interface PartyAddr {
  country: string | null;
  city: string;
  street: string | null;
  building: string | null;
  postalCode: string | null;
  landmark: string | null;
  npWarehouseNum: string | null;
  deliveryMethod?: string | null;
}

interface RouteItem {
  id: string;
  internalNumber: string; journeyNumber?: number | null;
  shortNumber: number | null;
  status: ParcelStatusType;
  direction: string;
  totalWeight: number | null;
  totalPlacesCount: number;
  /** ТЗ docx 30.12.26 (п.2): колір локального номера — за оплатою. */
  isPaid: boolean;
  paymentInUkraine: boolean;
  /** ТЗ docx 20.10.26 / 26.10.26: стовпчик «Примітки» у друкованому МЛ — нотатки посилки (isNote). */
  statusHistory?: NoteEntry[];
  clientNote?: string | null;
  assignedCourierId: string | null;
  estimatedDeliveryStart: string | null;
  estimatedDeliveryEnd: string | null;
  sender: { firstName: string; lastName: string; phone: string };
  receiver: { firstName: string; lastName: string; phone: string };
  senderAddress: PartyAddr | null;
  receiverAddress: PartyAddr | null;
  // ТЗ docx 26.07.26 (п.1): знімок сторін для accepted+ (див. parcelParties).
  senderSnapshot: unknown;
  receiverSnapshot: unknown;
  routeTaskStatus: string | null;
  routeTaskFailReason: string | null;
  routeTaskReschedDate: string | null;
}

interface JourneyOption {
  id: string;
  country: string;
  departureDate: string;
  euReturnDate: string | null;
  endDate: string | null;
  vehicleInfo: string | null;
  assignedCourier: { id: string; fullName: string } | null;
  secondCourier: { id: string; fullName: string } | null;
}

type TaskStatus = 'pending' | 'address_confirmed' | 'in_navigator' | 'completed' | 'not_completed' | 'rescheduled';

const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  pending: 'Очікує',
  address_confirmed: 'Адресу підтверджено',
  in_navigator: "Внесено в навігатор",
  completed: 'Виконано',
  not_completed: 'Не виконано',
  rescheduled: 'Перенесено',
};

/**
 * ТЗ docx 02.09.26: нумерацію МЛ прибрано (було «МЛ 1 - …»).
 * ТЗ docx 03.09.26: але букви «МЛ» мають стояти перед кожною датою —
 * «МЛ - Чт, 03.09.26».
 */
function sheetLabel(date: string): string {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "МЛ";
  const wd = d.toLocaleDateString("uk-UA", { weekday: "short" }).replace(/\.$/, "");
  const dmy = d.toLocaleDateString("uk-UA", { day: "2-digit", month: "2-digit", year: "2-digit" });
  return `МЛ - ${wd.charAt(0).toUpperCase()}${wd.slice(1)}, ${dmy}`;
}

/** Ключ знімка друку МЛ (див. openPrint) — унікальний для кожного натискання 🖨. */
function nextPrintKey(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** UA → {EU} → UA · дата — компактний лейбл поїздки для селектора. */
function journeyLabel(j: JourneyOption): string {
  const c = COUNTRY_LABELS[j.country as CountryCode] || j.country;
  return `UA → ${c} → UA · ${formatDate(j.departureDate)}`;
}

/**
 * ТЗ docx 21.08.26: у Маршрутному листі показуємо сторону в обраній «країні
 * перебування». За замовчуванням — країна призначення поїздки (EU): посилка
 * EU→UA → Відправник у EU; UA→EU → Отримувач у EU. Якщо перемкнути на UA —
 * показуємо українську сторону (EU→UA → Отримувач; UA→EU → Відправник).
 */
function partyInCountry(p: RouteItem, showUA: boolean) {
  const showSender = showUA ? p.direction === 'ua_to_eu' : p.direction === 'eu_to_ua';
  // ТЗ docx 26.07.26 (п.1): для accepted+ беремо сторону зі знімка, не з живих даних.
  const pt = parcelParties(p);
  const party = showSender ? pt.sender : pt.receiver;
  return {
    roleLabel: showSender ? 'Відправник' : 'Отримувач',
    name: `${party.lastName} ${party.firstName}`,
    phone: party.phone,
    addr: party.address,
  };
}

export default function RoutesPage() {
  // ТЗ docx 21.08.26: селектор поїздок — лише Суперадміну; водій бачить текучу поїздку.
  const { role } = useAuth();
  const isSuperAdmin = role === ROLES.SUPER_ADMIN;
  const [journeys, setJourneys] = useState<JourneyOption[]>([]);
  const [selectedJourneyId, setSelectedJourneyId] = useState('');
  const [journeysLoaded, setJourneysLoaded] = useState(false);
  const [parcels, setParcels] = useState<RouteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [taskStatuses, setTaskStatuses] = useState<Record<string, TaskStatus>>({});
  const [failureReasons, setFailureReasons] = useState<Record<string, string>>({});
  const [reschedDates, setReschedDates] = useState<Record<string, string>>({});
  // ТЗ docx 08.08.26 (v12): вибір адрес у загальному списку → для нового Маршрутного листа.
  const [selectedParcelIds, setSelectedParcelIds] = useState<Set<string>>(new Set());
  // ТЗ docx 08.08.26 (v12): RouteTask — адреса на маршруті (посилка або ручна).
  const [routeTasks, setRouteTasks] = useState<{
    id: string; parcelId: string | null; taskDate: string | null;
    status: string | null; failureReason: string | null;
    addressText: string | null; postalCode: string | null;
    manualName: string | null; manualPhone: string | null; manualDirection: string | null; manualCity: string | null;
    manualStreet?: string | null; manualBuilding?: string | null;
    manualLastName?: string | null; manualFirstName?: string | null;
    // ТЗ docx 03.09.26: статус клієнта ручної адреси (для другого рядка запису).
    manualClientStatus?: string | null;
    routeSheetId?: string | null;
    // ТЗ docx 11.09.26: посилка, створена з цієї ручної адреси.
    createdParcelId?: string | null;
    createdParcel?: { id: string; internalNumber: string; journeyNumber?: number | null; isPaid?: boolean; paymentInUkraine?: boolean } | null;
  }[]>([]);
  // ТЗ docx 08.08.26 (v12): операційне вікно для РУЧНИХ адрес у листі (статус/причина
  // зберігаються на самому RouteTask, бо посилки немає). Ключ — id задачі.
  const [manualStatuses, setManualStatuses] = useState<Record<string, TaskStatus>>({});
  const [manualReasons, setManualReasons] = useState<Record<string, string>>({});
  // ТЗ docx 02.09.26: обрана дата переносу для КОЖНОЇ адреси (підтверджується «Готово»).
  const [moveDates, setMoveDates] = useState<Record<string, string>>({});
  const [sheetDate, setSheetDate] = useState('');
  const [creatingSheet, setCreatingSheet] = useState(false);
  // ТЗ docx 30.08.26: створені Маршрутні листи як окрема сутність (можуть бути порожні).
  const [routeSheets, setRouteSheets] = useState<{ id: string; sheetDate: string; ownerName?: string | null; isMine?: boolean; canMutate?: boolean }[]>([]);
  // Поле дати показуємо після кліку по «Створити Маршрутний лист» («Оберіть дату»).
  const [askSheetDate, setAskSheetDate] = useState(false);
  const sheetDateRef = useRef<HTMLInputElement>(null);
  // ТЗ docx 08.08.26 (v12): «Додати адресу» — ручний ввід довільної адреси.
  const [manualOpen, setManualOpen] = useState(false);
  const [manualForm, setManualForm] = useState({ postalCode: '', manualCity: '', manualStreet: '', manualBuilding: '', manualLastName: '', manualFirstName: '', manualPhone: '', manualDirection: '' });
  // ТЗ docx 21.08.26: «Статус клієнта» (Відправник/Отримувач/Пасажир) — визначає напрямок.
  const [clientStatus, setClientStatus] = useState('');
  const [addingManual, setAddingManual] = useState(false);
  // ТЗ docx 21.08.26: форма «Додати адресу» автоматично прокручується у верх екрану.
  const manualFormRef = useRef<HTMLDivElement>(null);
  const EMPTY_MANUAL_FORM = { postalCode: "", manualCity: "", manualStreet: "", manualBuilding: "", manualLastName: "", manualFirstName: "", manualPhone: "", manualDirection: "" };
  function resetManualForm() { setManualForm(EMPTY_MANUAL_FORM); }
  function openManualForm() {
    setManualOpen(true);
    // ТЗ docx 30.08.26: «Поле має автоматично розміщуватись вверху екрану». behavior:'auto'
    // (не 'smooth') — миттєвий скрол спрацьовує надійно, зокрема у неактивній вкладці.
    setTimeout(() => manualFormRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' }), 60);
  }
  // ТЗ docx 08.08.26 (v12): групування списку адрес — за номером/індексом/містом.
  // ТЗ docx 03.09.26: за замовчуванням адреси групуються за «Місто».
  const [groupMode, setGroupMode] = useState<"number" | "postal" | "city">("city");
  // ТЗ docx 21.08.26: «Країна перебування» — яку сторону адрес показувати. Порожньо =
  // країна призначення поїздки (EU); 'UA' = українська сторона.
  const [stayCountry, setStayCountry] = useState('');
  // ТЗ docx 21.08.26: МЛ показуються згорнутими кнопками; клік розгортає один лист
  // (тоді ховаємо загальний список). null = бачимо лише кнопки МЛ + загальний список.
  // ТЗ docx 02.09.26: ключ — id листа (на одну дату їх може бути кілька).
  const [expandedSheet, setExpandedSheet] = useState<string | null>(null);
  // ТЗ docx 02.09.26: «При відкритті якогось МЛ він повинен переміститись на самий
  // верх екрану з тим щоб вверху була його шапка, нижче — адреси цього МЛ».
  const expandedSheetRef = useRef<HTMLDivElement>(null);
  function toggleSheet(id: string) {
    const opening = expandedSheet !== id;
    setExpandedSheet(opening ? id : null);
    if (opening) {
      setTimeout(() => expandedSheetRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' }), 60);
    }
  }

  // Завантажуємо поїздки; дефолт — ?journeyId з URL або найближча до сьогодні.
  useEffect(() => {
    fetch('/api/journeys')
      .then(r => (r.ok ? r.json() : []))
      .then((data: JourneyOption[]) => {
        setJourneys(data);
        setJourneysLoaded(true);
        const urlId = new URLSearchParams(window.location.search).get('journeyId');
        if (urlId && data.some(j => j.id === urlId)) {
          setSelectedJourneyId(urlId);
        } else if (data.length > 0) {
          const now = Date.now();
          const nearest = [...data].sort(
            (a, b) =>
              Math.abs(new Date(a.departureDate).getTime() - now) -
              Math.abs(new Date(b.departureDate).getTime() - now)
          )[0];
          setSelectedJourneyId(nearest.id);
        } else {
          setLoading(false);
        }
      })
      .catch(() => { setJourneysLoaded(true); setLoading(false); });
  }, []);

  // reload-лічильник: після призначення кур'єра піднімаємо його, і ефект нижче
  // перезавантажує посилки (setState лише в .then-колбеку, не синхронно в ефекті).
  const [reload, setReload] = useState(0);

  /**
   * ТЗ docx 02.09.26: «Має бути можливість одночасно залогінитись двом водіям…
   * Обидва водії можуть бачити всі маршрутні листи даної поїздки».
   * Аудит 04.10.26: дані тягнулись лише при завантаженні сторінки і після
   * ВЛАСНИХ дій, тож другий водій бачив чужі зміни лише після F5. Оновлюємо,
   * коли вкладка знову стає видимою (водій повернувся в застосунок), але не
   * частіше ніж раз на 30 с — щоб не смикати мережу на телефоні.
   */
  useEffect(() => {
    let lastAt = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastAt < 30_000) return;
      lastAt = Date.now();
      setReload(n => n + 1);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  useEffect(() => {
    if (!selectedJourneyId) return;
    let active = true;
    // ТЗ docx 30.08.26: створені Маршрутні листи поїздки (можуть бути ще порожні).
    fetch(`/api/route-sheets?journeyId=${selectedJourneyId}`)
      .then(r => (r.ok ? r.json() : []))
      .then(d => { if (active && Array.isArray(d)) setRouteSheets(d); })
      .catch(() => {});
    // ТЗ docx 08.08.26: задачі маршрутних листів (за датами) цієї поїздки.
    fetch(`/api/route-tasks?journeyId=${selectedJourneyId}`)
      .then(r => (r.ok ? r.json() : []))
      .then(d => {
        if (!active || !Array.isArray(d)) return;
        setRouteTasks(d);
        // Сідимо статуси/причини РУЧНИХ задач (без посилки) з даних сервера.
        const ms: Record<string, TaskStatus> = {};
        const mr: Record<string, string> = {};
        for (const t of d) {
          if (t.parcelId) continue;
          ms[t.id] = (t.status as TaskStatus) || 'pending';
          if (t.failureReason) mr[t.id] = t.failureReason;
        }
        setManualStatuses(ms);
        setManualReasons(mr);
      })
      .catch(() => {});
    /**
     * Аудит 04.10.26: раніше бралася ЛИШЕ перша сторінка (limit=100 — це ще й
     * стеля API), тому у великій поїздці частина адрес не показувалась, а
     * підсумок «Всього по поїздці N адрес» (ТЗ 11.09.26 п.4) був занижений.
     * Дочитуємо всі сторінки.
     */
    const fetchAllJourneyParcels = async () => {
      const first = await fetch(`/api/parcels?journeyId=${selectedJourneyId}&limit=100`);
      if (!first.ok) return null;
      const data = await first.json();
      const pages: number = Number(data?.pages) || 1;
      for (let page = 2; page <= pages; page++) {
        const res = await fetch(`/api/parcels?journeyId=${selectedJourneyId}&limit=100&page=${page}`);
        if (!res.ok) break;
        const next = await res.json();
        if (Array.isArray(next?.parcels)) data.parcels.push(...next.parcels);
      }
      return data;
    };
    fetchAllJourneyParcels()
      .then(data => {
        if (!active) return;
        if (data?.parcels) {
          // ТЗ docx 08.08.26: у Маршрутному листі водій бачить УСІ посилки поїздки —
          // незалежно від статусу (раніше «Створена» ховались). Сортуємо за індексом
          // сторони в країні призначення.
          const sorted = (data.parcels as RouteItem[]).slice().sort((a, b) => {
            const ca = partyInCountry(a, false).addr?.postalCode || '';
            const cb = partyInCountry(b, false).addr?.postalCode || '';
            return ca.localeCompare(cb);
          });
          setParcels(sorted);
          const statuses: Record<string, TaskStatus> = {};
          const reasons: Record<string, string> = {};
          const rescheds: Record<string, string> = {};
          sorted.forEach(p => {
            statuses[p.id] = (p.routeTaskStatus as TaskStatus) || 'pending';
            if (p.routeTaskFailReason) reasons[p.id] = p.routeTaskFailReason;
            if (p.routeTaskReschedDate) rescheds[p.id] = p.routeTaskReschedDate.split('T')[0];
          });
          setTaskStatuses(statuses);
          setFailureReasons(reasons);
          setReschedDates(rescheds);
        }
        setLoading(false);
      })
      .catch(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [selectedJourneyId, reload]);

  function toggleParcelSelection(parcelId: string) {
    setSelectedParcelIds(prev => {
      const next = new Set(prev);
      if (next.has(parcelId)) next.delete(parcelId);
      else next.add(parcelId);
      return next;
    });
  }

  /**
   * ТЗ docx 08.08.26: відмічати можна саме адреси ЗАГАЛЬНОГО списку — ті, що
   * ще не в жодному Маршрутному листі, і посилки, і ручні.
   * Аудит 04.10.26: раніше бралися ВСІ посилки поїздки (включно з тими, що вже
   * лежать у листах — звідси дублі задач), а ручні адреси не бралися взагалі,
   * хоча підпис кнопки рахував саме загальний список.
   */
  function toggleAllGeneral() {
    const allIds = [
      ...generalParcels.map(p => p.id),
      ...manualGeneral.map(t => `m:${t.id}`),
    ];
    const allSelected = allIds.length > 0 && allIds.every(id => selectedParcelIds.has(id));
    setSelectedParcelIds(allSelected ? new Set() : new Set(allIds));
  }

  // ТЗ docx 08.08.26 (v12): «Створити Маршрутний лист» — відмічені у списку адреси
  // (посилки + ручні) переміщуються у лист на обрану дату (зникають із загального списку).
  /** ТЗ docx 02.09.26: прикріпити відмічені адреси до КОНКРЕТНОГО листа (не до дати). */
  async function attachSelectedTo(routeSheetId: string) {
    const sel = Array.from(selectedParcelIds);
    if (sel.length === 0) return true;
    // Ручні адреси у виборі позначені префіксом «m:» (task id), решта — id посилок.
    const parcelIds = sel.filter(id => !id.startsWith('m:'));
    const taskIds = sel.filter(id => id.startsWith('m:')).map(id => id.slice(2));
    const res = await fetch('/api/route-tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ routeSheetId, parcelIds, taskIds }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      toast.error(d.error || 'Не вдалося додати адреси');
    }
    return res.ok;
  }

  /**
   * ТЗ docx 30.08.26: кнопка «Створити Маршрутний лист» АКТИВНА завжди. Клік →
   * просимо дату → створюємо лист (навіть порожній, без жодної адреси). Раніше
   * кнопка була заблокована, поки не обрано дату І адреси — тому клієнт писав
   * «Не створюється маршрутний лист».
   */
  async function handleCreateSheet() {
    if (!selectedJourneyId) return;
    if (!sheetDate) {
      // Перший клік — показуємо поле дати («Оберіть дату» за ТЗ).
      setAskSheetDate(true);
      setTimeout(() => sheetDateRef.current?.focus(), 50);
      toast.info('Оберіть дату Маршрутного листа');
      return;
    }
    setCreatingSheet(true);
    const res = await fetch('/api/route-sheets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ journeyId: selectedJourneyId, sheetDate }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setCreatingSheet(false);
      toast.error(data.error || 'Не вдалося створити Маршрутний лист');
      return;
    }
    // Якщо адреси були відмічені — одразу кладемо їх у новий лист (за його id).
    const attached = await attachSelectedTo(data.id);
    setCreatingSheet(false);
    toast.success(`Маршрутний лист на ${formatDate(sheetDate)} створено`);
    if (!attached) toast.error('Лист створено, але частину адрес не вдалося додати');
    setSelectedParcelIds(new Set());
    setSheetDate('');
    setAskSheetDate(false);
    setReload(n => n + 1);
  }

  /** ТЗ docx 30.08.26: додати відмічені адреси у ВЖЕ створений Маршрутний лист. */
  async function handleAddToSheet(sheetId: string, date: string) {
    if (selectedParcelIds.size === 0) return;
    setCreatingSheet(true);
    const ok = await attachSelectedTo(sheetId);
    setCreatingSheet(false);
    if (ok) {
      toast.success(`Додано у Маршрутний лист ${formatDate(date)}`);
      setSelectedParcelIds(new Set());
      setReload(n => n + 1);
    }
  }

  /** Видалити Маршрутний лист — адреси повертаються у загальний список. */
  async function handleDeleteSheet(sheetId: string, date: string) {
    if (!confirm(`Видалити Маршрутний лист ${formatDate(date)}? Адреси повернуться у загальний список.`)) return;
    const res = await fetch(`/api/route-sheets?id=${sheetId}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (res.ok) { toast.success('Маршрутний лист видалено'); setExpandedSheet(null); setReload(n => n + 1); }
    else toast.error(data.error || 'Не вдалося видалити');
  }

  // ТЗ docx 08.08.26 (v12): додати довільну адресу вручну (без посилки) у загальний список.
  async function handleAddManual() {
    if (!selectedJourneyId) { toast.error('Спершу оберіть поїздку'); return; }
    // ТЗ docx 02.09.26: вулиця БІЛЬШЕ НЕ обовʼязкова. Клієнт заповнював лише індекс і
    // місто — кнопка була заблокована, натискання нічого не робило («Не можу додати
    // ручну адресу»). Тепер достатньо будь-якої складової адреси, а якщо порожньо —
    // кажемо про це прямо, а не мовчимо.
    const hasAddress = [manualForm.manualStreet, manualForm.manualCity, manualForm.postalCode]
      .some(v => v.trim().length > 0);
    if (!hasAddress) { toast.error("Вкажіть хоча б місто, індекс або вулицю"); return; }
    // ТЗ docx 11.09.26 (п.1): статус клієнта — ОБОВʼЯЗКОВО.
    if (!clientStatus) { toast.error("Оберіть статус клієнта: Відправник, Отримувач або Пасажир"); return; }
    setAddingManual(true);
    const res = await fetch('/api/route-tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // ТЗ docx 03.09.26: статус клієнта зберігаємо разом з адресою.
      body: JSON.stringify({ manual: true, journeyId: selectedJourneyId, clientStatus, ...manualForm }),
    });
    setAddingManual(false);
    if (!res.ok) {
      // Раніше помилка серверa проковтувалась і користувач бачив «нічого не сталось».
      const d = await res.json().catch(() => ({}));
      toast.error(d.error || 'Не вдалося додати адресу');
      return;
    }
    if (res.ok) {
      toast.success('Адресу додано у загальний список');
      setManualOpen(false);
      resetManualForm();
      setClientStatus('');
      setReload(n => n + 1);
    }
  }

  /**
   * ТЗ docx 03.09.26: «Прибрати» з Маршрутного листа ПОВЕРТАЄ адресу в загальний
   * список (клієнт: «створив 5 адрес… залишилось три; зникають лише ручні»).
   * «Видалити» в загальному списку — справжнє видалення, і для ручної адреси
   * перепитуємо підтвердження.
   */
  async function handleRemoveFromSheet(taskId: string, isManual = false, isDelete = false) {
    if (isDelete && isManual && !confirm('Дійсно бажаєте видалити?')) return;
    const res = await fetch(`/api/route-tasks/${taskId}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(data.error || 'Не вдалося виконати дію'); return; }
    toast.success(data.returnedToGeneral ? 'Адресу повернуто у загальний список' : 'Адресу видалено');
    setReload(n => n + 1);
  }

  function updateTaskStatus(parcelId: string, status: TaskStatus) {
    setTaskStatuses(prev => ({ ...prev, [parcelId]: status }));
    fetch(`/api/parcels/${parcelId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ routeTaskStatus: status }),
    });
  }

  function updateFailReason(parcelId: string, reason: string) {
    setFailureReasons(prev => ({ ...prev, [parcelId]: reason }));
    fetch(`/api/parcels/${parcelId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ routeTaskFailReason: reason }),
    });
  }

  function updateReschedDate(parcelId: string, date: string) {
    setReschedDates(prev => ({ ...prev, [parcelId]: date }));
    fetch(`/api/parcels/${parcelId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ routeTaskReschedDate: date || null }),
    });
  }

  // ТЗ docx 08.08.26 (v12): «Перенести» — адреса переміщується у Маршрутний лист
  // обраної дати (змінюємо taskDate задачі → вона зникає з поточного листа і
  // з'являється в цільовому). Порожня дата = скасувати (лишити де є).
  async function handleRescheduleTask(taskId: string, date: string) {
    if (!date) return;
    // ТЗ docx 21.08.26: обрана дата має попадати в діапазон якоїсь зареєстрованої
    // поїздки (цієї або іншої). Якщо ні — попередження, перенесення не відбувається.
    const inSomeJourney = journeys.some(j => {
      const start = j.departureDate?.slice(0, 10);
      const end = (j.endDate || j.euReturnDate || j.departureDate)?.slice(0, 10);
      return !!start && !!end && date >= start && date <= end;
    });
    if (!inSomeJourney) {
      toast.error('Поїздки на таку дату не існує. Виберіть іншу');
      return;
    }
    const res = await fetch(`/api/route-tasks/${taskId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskDate: date }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(data.error || 'Не вдалося перенести адресу'); return; }
    // ТЗ 30.08.26 (п.2): якщо листа на цю дату немає — адреса йде у загальний список.
    toast.success(data?.movedToGeneral
      ? 'Маршрутного листа на цю дату немає — адресу повернуто у загальний список'
      : `Адресу перенесено на ${formatDate(date)}`);
    setMoveDates(m => ({ ...m, [taskId]: '' }));
    setReload(n => n + 1);
  }

  // Операційний статус/причина РУЧНОЇ адреси в листі (зберігаються на RouteTask).
  function updateManualStatus(taskId: string, status: TaskStatus) {
    setManualStatuses(prev => ({ ...prev, [taskId]: status }));
    fetch(`/api/route-tasks/${taskId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
  }
  function updateManualReason(taskId: string, reason: string) {
    setManualReasons(prev => ({ ...prev, [taskId]: reason }));
    fetch(`/api/route-tasks/${taskId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ failureReason: reason }),
    });
  }


  const TASK_LABELS = TASK_STATUS_LABELS;

  // ТЗ docx 08.08.26: групуємо задачі за ДАТОЮ — кожна дата = окремий Маршрутний лист.
  const parcelById = new Map(parcels.map(p => [p.id, p]));
  // ТЗ docx 02.09.26: лист = ОКРЕМИЙ запис (на одну дату їх може бути кілька — по
  // одному на водія). Адреси беремо по routeSheetId, а не по даті.
  const sheets = routeSheets
    .map(s => ({
      id: s.id,
      date: String(s.sheetDate).slice(0, 10),
      ownerName: s.ownerName ?? null,
      canMutate: s.canMutate !== false,
      tasks: routeTasks.filter(t => t.routeSheetId === s.id),
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.ownerName ?? "").localeCompare(b.ownerName ?? ""));

  // ТЗ docx 08.08.26 (v12): посилки, вже переміщені у якийсь лист (RouteTask з датою),
  // зникають із загального списку. Загальний список = посилки поїздки ЩЕ не в листі.
  // ТЗ docx 02.09.26: адреса «в листі» = має routeSheetId (у т.ч. чужий лист —
  // вона зникає із загального списку для обох водіїв).
  const sheetedParcelIds = new Set(
    routeTasks.filter(t => t.routeSheetId && t.parcelId).map(t => t.parcelId as string),
  );
  const generalParcels = parcels.filter(p => !sheetedParcelIds.has(p.id));
  // ТЗ docx 08.08.26 (v12): ручні адреси (без посилки), ще не переміщені в лист (taskDate=null).
  const manualGeneral = routeTasks.filter(t => !t.parcelId && !t.routeSheetId);
  /** Скільки всього адрес у загальному списку — для підпису «Вибрати все»/«Зняти все». */
  const generalTotal = generalParcels.length + manualGeneral.length;
  // ТЗ docx 21.08.26: обрана «країна перебування» = UA → показуємо українську сторону.
  const showUA = stayCountry === 'UA';

  /**
   * ТЗ docx 08.08.26 (v12) + 02.09.26: групування загального списку.
   * ТЗ 02.09.26 уточнює: групуються ВСІ «вільні» адреси — і з посилок, і ручні,
   * навіть якщо ручна адреса має лише місто (без індексу й номера). Заголовки
   * груп («Місто: Rotterdam») клієнт просив не показувати — просто список.
   */
  type ManualTask = (typeof routeTasks)[number];
  /**
   * Аудит 04.10.26 (ТЗ 03.09.26 «всі адреси групуються згідно того, що є у
   * віконечку "Місто"»): ключ групи нормалізуємо — інакше «Wien», «wien» і
   * «Wien » дають три окремі групи того самого міста. Для показу беремо перше
   * написання, яке трапилось.
   */
  const normKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase('uk');
  /**
   * Аудит 04.10.26: «Номер» сортувався лексикографічно, тому «10 Київ…» ставало
   * перед «2 Київ…». Внутрішній номер починається з порядкового числа посилки —
   * сортуємо саме по ньому, а решту рядка лишаємо як вторинний ключ.
   */
  const parcelOrdinal = (n: string) => {
    const m = /^\s*(\d+)/.exec(n);
    return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
  };
  /**
   * ТЗ docx 12.10.26: старий порядковий номер на екрані більше не показується — водій бачить
   * номер посилки в поїздці («028»). Тож «Номер» сортує саме за ним; старий порядковий —
   * лише запасний ключ для посилок без номера в поїздці.
   */
  const byParcelNumber = (a: RouteItem, b: RouteItem) =>
    (a.journeyNumber ?? Number.MAX_SAFE_INTEGER) - (b.journeyNumber ?? Number.MAX_SAFE_INTEGER) ||
    parcelOrdinal(a.internalNumber) - parcelOrdinal(b.internalNumber) ||
    a.internalNumber.localeCompare(b.internalNumber);
  const parcelGroupKey = (p: RouteItem) => {
    if (groupMode === 'postal') return partyInCountry(p, showUA).addr?.postalCode || 'Без індексу';
    if (groupMode === 'city') return partyInCountry(p, showUA).addr?.city || 'Без міста';
    return '';
  };
  const manualGroupKey = (t: ManualTask) => {
    if (groupMode === 'postal') return t.postalCode || 'Без індексу';
    if (groupMode === 'city') return t.manualCity || 'Без міста';
    return '';
  };
  const groupedGeneral = (() => {
    const parcelKey = parcelGroupKey;
    const manualKey = manualGroupKey;
    if (groupMode === 'number') {
      return [{
        key: '',
        parcels: [...generalParcels].sort(byParcelNumber),
        manuals: manualGeneral,
      }];
    }
    const map = new Map<string, { label: string; parcels: RouteItem[]; manuals: ManualTask[] }>();
    const bucket = (raw: string) => {
      const k = normKey(raw);
      const b = map.get(k) ?? { label: raw.trim(), parcels: [], manuals: [] };
      map.set(k, b);
      return b;
    };
    for (const p of generalParcels) bucket(parcelKey(p)).parcels.push(p);
    for (const t of manualGeneral) bucket(manualKey(t)).manuals.push(t);
    return Array.from(map.values())
      .sort((a, b) => a.label.localeCompare(b.label, 'uk'))
      .map(({ label, parcels, manuals }) => ({ key: label, parcels, manuals }));
  })();

  /**
   * ТЗ docx 20.10.26: «Можливість групування застосовувати як до Маршрутів, так і до
   * Маршрутних листів». Адреси листа впорядковуємо тією ж ознакою (Місто / Індекс / Номер),
   * що й загальний список: групи — за абеткою, усередині групи — у порядку додавання;
   * для «Номер» — посилки за номером у поїздці, ручні адреси — після них.
   */
  function orderSheetTasks(tasks: ManualTask[]): ManualTask[] {
    const parcelOf = (t: ManualTask) => (t.parcelId ? parcelById.get(t.parcelId) ?? null : null);
    if (groupMode === 'number') {
      const withParcel = tasks.filter(t => parcelOf(t));
      const rest = tasks.filter(t => !parcelOf(t));
      return [...withParcel.sort((a, b) => byParcelNumber(parcelOf(a)!, parcelOf(b)!)), ...rest];
    }
    const keyOf = (t: ManualTask) => {
      const p = parcelOf(t);
      return normKey(p ? parcelGroupKey(p) : manualGroupKey(t));
    };
    return tasks
      .map((t, i) => ({ t, i, k: keyOf(t) }))
      .sort((a, b) => a.k.localeCompare(b.k, 'uk') || a.i - b.i)
      .map(x => x.t);
  }

  // ТЗ docx 02.09.26: класти адреси можна лише у СВОЇ листи.
  const mySheets = sheets.filter(s => s.canMutate);

  /**
   * ТЗ docx 11.09.26 (п.2): усі адреси загального списку — і готові, і ручні —
   * нумеруються наскрізно зверху донизу, у тому порядку, в якому вони показані
   * (група за групою: спершу посилки групи, потім ручні).
   */
  const generalNumberOf = (() => {
    const map = new Map<string, number>();
    let n = 0;
    for (const grp of groupedGeneral) {
      for (const p of grp.parcels) map.set(p.id, ++n);
      for (const t of grp.manuals) map.set(`m:${t.id}`, ++n);
    }
    return map;
  })();

  /**
   * ТЗ docx 11.09.26 (п.4): «Всього по поїздці N адрес» — сума ВСІХ адрес поїздки:
   * і тих, що в Маршрутних листах, і тих, що в загальному списку. Посилка = одна
   * адреса; ручна адреса = одна адреса.
   */
  const totalAddresses = parcels.length + routeTasks.filter(t => !t.parcelId).length;
  function addressesWord(n: number): string {
    const d10 = n % 10, d100 = n % 100;
    if (d10 === 1 && d100 !== 11) return 'адреса';
    if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) return 'адреси';
    return 'адрес';
  }

  /**
   * ТЗ docx 11.09.26 (п.1, третій рядок): перший елемент залежить від статусу:
   *  • Відправник → «Створити посилку» (а коли посилку вже створено з цієї адреси —
   *    її номер);
   *  • Отримувач → номер уже створеної посилки (для адреси з посилки — її номер);
   *  • Пасажир → нічого.
   */
  function parcelSlot(t: ManualTask): { kind: 'number'; node: ReactNode; href: string } | { kind: 'create' } | null {
    const v = addressView(t);
    if (v.parcel) return { kind: 'number', node: <ParcelNumberLine internalNumber={v.parcel.internalNumber} journeyNumber={v.parcel.journeyNumber} payment={v.payment} />, href: `/parcels/${v.parcel.id}` };
    if (t.createdParcel) return { kind: 'number', node: <ParcelNumberLine internalNumber={t.createdParcel.internalNumber} journeyNumber={t.createdParcel.journeyNumber} payment={v.payment} />, href: `/parcels/${t.createdParcel.id}` };
    if (v.status === 'Відправник') return { kind: 'create' };
    return null;
  }

  const selectedJourney = journeys.find(j => j.id === selectedJourneyId) || null;

  // ТЗ docx 21.08.26: авто-напрямок посилки за «Статусом клієнта» + країною перебування.
  // Тут — країна перебування; other — протилежна сторона поїздки.
  const stayHere = showUA ? 'UA' : (selectedJourney?.country || '');
  const stayOther = showUA ? (selectedJourney?.country || '') : 'UA';
  const autoDirection = (status: string) =>
    status === 'sender' ? `${stayHere}-${stayOther}`
      : status === 'receiver' ? `${stayOther}-${stayHere}`
        : '';

  /**
   * ТЗ docx 03.09.26: вигляд запису адреси уніфіковано — і для готової посилки,
   * і для ручної адреси. Відрізняються лише кольором номера; слово «Ручна адреса»
   * прибрано. Рядок 2 усюди однаковий: статус · телефон · імʼя · напрямок.
   */
  function manualStatusLabel(t: ManualTask): string {
    const s = t.manualClientStatus;
    if (s === 'sender') return 'Відправник';
    if (s === 'receiver') return 'Отримувач';
    if (s === 'passenger') return 'Пасажир';
    // Записи, створені до 03.09.26, статусу не зберігали — виводимо його з напрямку.
    const dir = t.manualDirection || '';
    if (dir && stayHere) {
      if (dir.startsWith(`${stayHere}-`)) return 'Відправник';
      if (dir.endsWith(`-${stayHere}`)) return "Отримувач";
    }
    // ТЗ docx 11.09.26: статус — ОБОВʼЯЗКОВО. Старий запис без статусу і без напрямку —
    // це пасажир: лише йому напрямок не заповнювався автоматично.
    return "Пасажир";
  }

  function addressView(t: ManualTask) {
    const p = t.parcelId ? parcelById.get(t.parcelId) : null;
    if (p) {
      const d = partyInCountry(p, showUA);
      const a = d.addr;
      return {
        parcel: p,
        isManual: false,
        address: a
          ? [a.postalCode, a.city, [a.street, a.building].filter(Boolean).join(' ')].filter(Boolean).join(', ')
          : 'Адресу не вказано',
        status: d.roleLabel,
        phone: d.phone || '',
        name: d.name || '',
        direction: p.direction === 'eu_to_ua' ? `${selectedJourney?.country}-UA` : `UA-${selectedJourney?.country}`,
        number: parcelNumberWithJourney(p.internalNumber, p.journeyNumber),
        parts: a ? { postalCode: a.postalCode, city: a.city, street: a.street, building: a.building } : null,
        localNo: formatLocalNumber(p.journeyNumber, p.totalPlacesCount),
        payment: { isPaid: p.isPaid, paymentInUkraine: p.paymentInUkraine },
      };
    }
    return {
      parcel: null,
      isManual: true,
      address: [t.postalCode, t.manualCity, t.addressText].filter(Boolean).join(', ') || 'Адресу не вказано',
      status: manualStatusLabel(t),
      phone: t.manualPhone || '',
      name: t.manualName || '',
      direction: t.manualDirection || '',
      number: null as string | null,
      parts: { postalCode: t.postalCode, city: t.manualCity, street: t.manualStreet || t.addressText, building: t.manualStreet ? t.manualBuilding : null },
      localNo: formatLocalNumber(t.createdParcel?.journeyNumber),
      payment: { isPaid: t.createdParcel?.isPaid, paymentInUkraine: t.createdParcel?.paymentInUkraine },
    };
  }
  /**
   * ТЗ docx 03.11.26 (Посилка п.2, Рейси п.2): у записі першим іде те, за чим групуємо —
   * «Місто» → місто, «Індекс» → індекс, «Номер» → локальний номер посилки («106/3»).
   * ТЗ docx 30.12.26 (п.2): номер — більший, жирний і кольором оплати; у групуваннях
   * «Місто» / «Індекс» він так само виділений у рядку з номером посилки (ParcelNumberLine).
   */
  function recordLine(parts: ReturnType<typeof addressView>['parts'], localNo: string, payment: PaymentColorInput) {
    if (!parts) return <>{localNo ? <LocalNumber value={localNo} payment={payment} className="mr-1" /> : null}Адресу не вказано</>;
    const { lead, rest } = leadOfRecord(parts, groupMode, localNo);
    if (!lead) return <>{rest || 'Адресу не вказано'}</>;
    return <>{groupMode === 'number' ? <LocalNumber value={lead} payment={payment} /> : <b className="font-semibold">{lead}</b>}{rest ? <>{groupMode === 'number' ? ' · ' : ', '}{rest}</> : null}</>;
  }

  // Дані ручної адреси → префіл форми створення посилки (ТЗ 21.08 «Створити посилку»).
  function createParcelHref(rec: {
    // ТЗ docx 11.09.26: id ручної адреси — щоб привʼязати створену з неї посилку.
    id?: string;
    manualCity?: string | null; postalCode?: string | null; addressText?: string | null;
    manualName?: string | null; manualPhone?: string | null; manualDirection?: string | null;
    // ТЗ docx 30.08.26: окремі поля форми — переносимо їх точно, без розбору рядка.
    manualStreet?: string | null; manualBuilding?: string | null;
    manualLastName?: string | null; manualFirstName?: string | null;
  }) {
    const dirText = rec.manualDirection || '';
    const isSender = dirText.startsWith(stayHere + '-');
    const params = new URLSearchParams();
    if (selectedJourney) params.set('journeyId', selectedJourney.id);
    params.set('role', isSender ? 'sender' : 'receiver');
    // Форм-напрямок: «UA-XX» → ua_to_eu; інакше (XX-UA) → eu_to_ua.
    if (dirText) params.set('dir', dirText.startsWith('UA-') ? 'ua_to_eu' : 'eu_to_ua');
    // Країна адреси = поточна країна перебування (адреса саме звідти).
    if (stayHere) params.set('country', stayHere);
    if (rec.manualLastName) params.set('lastName', rec.manualLastName);
    if (rec.manualFirstName) params.set('firstName', rec.manualFirstName);
    // Legacy-записи (до 30.08) мають лише склеєне «Прізвище Імʼя».
    if (!rec.manualLastName && rec.manualName) params.set('name', rec.manualName);
    if (rec.manualPhone) params.set('phone', rec.manualPhone);
    if (rec.manualCity) params.set('city', rec.manualCity);
    if (rec.postalCode) params.set('postalCode', rec.postalCode);
    const street = [rec.manualStreet, rec.manualBuilding].filter(Boolean).join(' ') || rec.addressText || '';
    if (street) params.set('address', street);
    if (rec.id) params.set("fromTaskId", rec.id);
    return `/parcels/new?${params.toString()}`;
  }

  /**
   * ТЗ docx 20.10.26: запис друкованого МЛ — у форматі списку рейсу. № — номер посилки в
   * поїздці (з кількістю місць «003/2»), у «Примітках» — статус адреси (Відправник /
   * Отримувач / Пасажир: МЛ змішує обидва напрямки) і нотатки посилки (ТЗ docx 26.10.26).
   */
  function printRowOf(t: ManualTask | null, parcel: RouteItem | null): PrintListRow {
    const p = parcel ?? (t?.parcelId ? parcelById.get(t.parcelId) ?? null : null);
    if (p) {
      const d = partyInCountry(p, showUA);
      const a = d.addr;
      const num = p.journeyNumber != null ? formatJourneyNumber(p.journeyNumber) : '';
      const places = p.totalPlacesCount > 1 ? `/${p.totalPlacesCount}` : '';
      // Українська сторона може мати лише відділення НП (без вулиці).
      const street = a?.street || (a?.npWarehouseNum ? `НП №${a.npWarehouseNum}` : '');
      return {
        kind: 'record',
        key: t?.id ?? p.id,
        num: num ? `${num}${places}` : (places ? `—${places}` : ''),
        label: num ? `№${num}` : (a?.city || d.name),
        noteLead: d.roleLabel,
        // ТЗ docx 26.10.26: у «Примітках» — саме нотатки посилки (форма Клієнта + «Додати нотатку»).
        note: parcelListNote(p),
        // ТЗ docx 19.11.26: текст нотатки до «!» — жирним.
        notes: parcelListNotes(p),
        cityStreet: [a?.city, street].filter(Boolean).join(', '),
        building: a?.building || '',
        postal: (a?.postalCode || '').toUpperCase(),
        name: d.name.trim(),
        phone: withCountryCode(d.phone, a?.country),
      };
    }
    const m = t as ManualTask;
    const created = m.createdParcel?.journeyNumber != null ? formatJourneyNumber(m.createdParcel.journeyNumber) : '';
    const name = [m.manualLastName, m.manualFirstName].filter(Boolean).join(' ') || m.manualName || '';
    return {
      kind: 'record',
      key: m.id,
      num: created,
      label: created ? `№${created}` : (m.manualCity || name || 'ручна адреса'),
      noteLead: manualStatusLabel(m),
      note: '',
      cityStreet: [m.manualCity, m.manualStreet || m.addressText].filter(Boolean).join(', '),
      building: m.manualBuilding || '',
      postal: (m.postalCode || '').toUpperCase(),
      name,
      phone: withCountryCode(m.manualPhone || '', stayHere),
    };
  }

  /**
   * Відкрити друк у новій вкладці (як друк списку рейсу). Записи вже впорядковані так,
   * як на екрані, — передаємо їх через localStorage (вкладка друку того самого сайту).
   */
  function openPrint(title: string, rows: PrintListRow[]) {
    const key = nextPrintKey();
    const payload: RoutesPrintPayload = { title, addressHeader: 'Адреса, прізвище та імʼя', rows };
    try {
      // Старі знімки друку прибираємо — потрібен лише щойно відкритий.
      for (let i = window.localStorage.length - 1; i >= 0; i--) {
        const k = window.localStorage.key(i);
        if (k?.startsWith(ROUTES_PRINT_KEY_PREFIX)) window.localStorage.removeItem(k);
      }
      window.localStorage.setItem(ROUTES_PRINT_KEY_PREFIX + key, JSON.stringify(payload));
    } catch {
      toast.error('Не вдалося підготувати друк (сховище браузера недоступне)');
      return;
    }
    window.open(`/routes/print?key=${key}`, '_blank');
  }

  const journeyTitle = selectedJourney
    ? `UA → ${COUNTRY_LABELS[selectedJourney.country as CountryCode] || selectedJourney.country} → UA`
    : '';
  const stayNote = showUA ? ' · адреси в Україні' : '';

  function printSheet(sheet: (typeof sheets)[number]) {
    const rows = orderSheetTasks(sheet.tasks).map(t => printRowOf(t, null));
    openPrint(`${sheetLabel(sheet.date)} · ${journeyTitle}${sheet.ownerName ? ` · ${sheet.ownerName}` : ''}${stayNote}`, rows);
  }

  function printGeneral() {
    const rows: PrintListRow[] = [];
    for (const grp of groupedGeneral) {
      for (const p of grp.parcels) rows.push(printRowOf(null, p));
      for (const t of grp.manuals) rows.push(printRowOf(t, null));
    }
    openPrint(`Загальний список адрес · ${journeyTitle}${selectedJourney ? ` · ${formatDate(selectedJourney.departureDate)}` : ''}${stayNote}`, rows);
  }

  return (
    <div>
      <div className="flex items-start justify-between mb-4">
        <div>
          {/* ТЗ docx 02.09.26: сторінка називається «Маршрути» — Маршрутні листи нижче. */}
          <h1 className="text-2xl font-bold">Маршрути</h1>
          {/* ТЗ docx 03.11.26 (Маршрути): рядок «UA → Австрія → UA · дати · водії · транспорт»
              під заголовком прибрано («Виділене червоним забрати»). Поїздку Суперадмін бачить у
              селекторі нижче; у друку назва поїздки лишається в заголовку аркуша. */}
        </div>
        {/* ТЗ docx 20.10.26: друк — шаблоном списку рейсу. Відкрито МЛ — друкується він,
            інакше — загальний список адрес (у вибраному групуванні). */}
        <Button variant="outline" size="sm" disabled={!selectedJourney} onClick={() => {
          const open = sheets.find(s => s.id === expandedSheet);
          if (open) printSheet(open); else printGeneral();
        }}>Друкувати</Button>
      </div>

      {/* ТЗ docx 21.08.26: селектор поїздок — лише Суперадміну (бачить усі поїздки).
          Водій бачить лише ТЕКУЧУ поїздку (авто-вибір найближчої), тож селектор прибрано. */}
      {isSuperAdmin && (
      <div className="flex gap-2 mb-4 print:hidden">
        <Select value={selectedJourneyId} onValueChange={(v) => { setSelectedJourneyId(v ?? ''); setLoading(true); }}>
          <SelectTrigger className="w-96 h-9 text-sm">
            <SelectValue placeholder="Виберіть поїздку">
              {selectedJourney ? journeyLabel(selectedJourney) : 'Виберіть поїздку'}
            </SelectValue>
          </SelectTrigger>
          <SelectContent className="min-w-[24rem]">
            {journeys.map(j => (
              <SelectItem key={j.id} value={j.id}>{journeyLabel(j)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      )}

      {/* ТЗ docx 21.08.26: «Країна перебування» — перше, що обираємо. Визначає, адреси
          якої країни (сторони) показувати у Маршрутному листі. Дефолт — країна поїздки (EU). */}
      {selectedJourney && (
        <div className="flex items-center gap-2 mb-3 text-sm print:hidden">
          <span className="text-gray-500">Країна перебування:</span>
          <Select value={stayCountry || selectedJourney.country} onValueChange={(v) => setStayCountry((v ?? '') === selectedJourney.country ? '' : (v ?? ''))}>
            <SelectTrigger className="h-8 w-48 text-sm">
              <SelectValue>
                {(stayCountry || selectedJourney.country) === 'UA' ? 'Україна' : (COUNTRY_LABELS[selectedJourney.country as CountryCode] || selectedJourney.country)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={selectedJourney.country}>{COUNTRY_LABELS[selectedJourney.country as CountryCode] || selectedJourney.country}</SelectItem>
              <SelectItem value="UA">Україна</SelectItem>
            </SelectContent>
          </Select>
          <span className="text-xs text-gray-400">показуються адреси цієї країни</span>
        </div>
      )}

      {/* ТЗ docx 08.08.26 (v12): панель формування Маршрутного листа —
          групування списку + дата + кнопка «Створити» (з відмічених адрес). */}
      {selectedJourney && (
        <div className="flex flex-wrap items-center gap-2 mb-3 text-sm print:hidden">
          <span className="text-gray-500">Групувати:</span>
          {/* ТЗ docx 02.09.26: порядок віконечок зліва направо — місто, індекс, номер. */}
          {(['city', 'postal', 'number'] as const).map((m) => (
            <button key={m} type="button" onClick={() => setGroupMode(m)}
              className={`px-2 py-1 rounded border text-xs ${groupMode === m ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-gray-300 hover:bg-gray-50'}`}>
              {m === 'number' ? 'Номер' : m === 'postal' ? 'Індекс' : 'Місто'}
            </button>
          ))}
          <span className="mx-1 text-gray-300">|</span>
          {/* ТЗ docx 02.09.26: кнопка активна завжди; після кліку поле дати зʼявляється
              ПІД нею (окремим рядком), а коли дату обрано — сама кнопка підсвічується,
              щоб було зрозуміло, що на неї треба натиснути ще раз. */}
          <Button
            size="sm"
            onClick={handleCreateSheet}
            disabled={creatingSheet}
            className={askSheetDate && sheetDate ? 'bg-amber-500 hover:bg-amber-600 text-white animate-pulse ring-2 ring-amber-300' : undefined}
          >
            {creatingSheet ? 'Створення…' : askSheetDate && sheetDate ? 'Створити Маршрутний лист ✓' : 'Створити Маршрутний лист'}
          </Button>
          {/* ТЗ docx 30.08.26: відмічені адреси можна покласти у ВЖЕ створений лист. */}
          {selectedParcelIds.size > 0 && mySheets.length > 0 && (
            <Select value="" onValueChange={(v) => {
              const s = mySheets.find(x => x.id === v);
              if (s) handleAddToSheet(s.id, s.date);
            }}>
              <SelectTrigger className="h-8 w-56 text-xs">
                <SelectValue>{`Додати вибрані (${selectedParcelIds.size}) у МЛ…`}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {/* ТЗ docx 03.09.26: у списку прізвища водія прибрано — лише дати
                    створених МЛ. Автора дописуємо тільки якщо на одну дату справді
                    є кілька доступних листів (у водія такого не буває — лише в
                    суперадміна, який бачить чужі); інакше вони нерозрізненні. */}
                {mySheets.map((s) => {
                  const sameDate = mySheets.filter(x => x.date === s.date).length > 1;
                  return (
                    <SelectItem key={s.id} value={s.id}>
                      {sheetLabel(s.date)}{sameDate && s.ownerName ? ` · ${s.ownerName}` : ''}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          )}
          <Button size="sm" variant="outline" onClick={toggleAllGeneral}>
            {generalTotal > 0 && selectedParcelIds.size === generalTotal ? 'Зняти все' : 'Вибрати все'}
          </Button>
          {/* Поле дати — окремим рядком ПІД кнопкою (ТЗ 02.09.26). */}
          {askSheetDate && (
            <div className="w-full flex items-center gap-2 mt-1">
              <span className="text-gray-500 text-xs">Оберіть дату:</span>
              <Input
                ref={sheetDateRef} type="date" value={sheetDate}
                onChange={(e) => setSheetDate(e.target.value)}
                className="h-8 w-40 text-xs"
              />
              {sheetDate && <span className="text-xs text-amber-600 font-medium">↑ тепер натисніть «Створити Маршрутний лист»</span>}
            </div>
          )}
        </div>
      )}

      {/* ТЗ docx 08.08.26 (v12): створені Маршрутні листи по датах. Відкритий лист:
          країна · дата · відповідальний водій · транспорт · Друк + адреси зі статусами. */}
      {selectedJourney && sheets.length > 0 && (
        <div className="mb-4 space-y-2">
          {sheets.map((sheet) => {
            // ТЗ docx 21.08.26: розгорнутий лист бачимо повністю; згорнутий — лише кнопка.
            const isExpanded = expandedSheet === sheet.id;
            return (
            <div key={sheet.id} ref={isExpanded ? expandedSheetRef : undefined}
              // Без overflow-hidden: інакше sticky-шапка всередині картки не працює.
              className="border rounded-lg bg-white scroll-mt-2">
              {/* Клік по шапці — розгорнути/згорнути цей МЛ.
                  ТЗ docx 11.09.26 (п.6): шапка ВІДКРИТОГО листа лишається видимою вгорі
                  екрана під час прокрутки адрес (на смартфоні — під верхньою панеллю h-14). */}
              <button type="button" onClick={() => toggleSheet(sheet.id)}
                className={`w-full px-2 py-1.5 border-b rounded-t-lg flex items-center justify-between text-sm gap-2 text-left hover:bg-blue-100/60 ${isExpanded ? 'sticky top-14 md:top-0 z-20 bg-blue-50 shadow-sm' : 'bg-blue-50/60'}`}>
                <div className="min-w-0">
                  <span className="text-gray-400 mr-1">{isExpanded ? '▾' : '▸'}</span>
                  <span className="font-semibold">{sheetLabel(sheet.date)}</span>
                  {/* ТЗ docx 02.09.26: у шапці листа — лише той, хто його створив.
                      Прізвища всіх водіїв поїздки та транспорт прибрано. */}
                  {sheet.ownerName && (
                    <span className="ml-2 text-gray-600 text-xs">{sheet.ownerName}</span>
                  )}
                  {!sheet.canMutate && <span className="ml-1 text-[10px] text-gray-400">(чужий)</span>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-xs text-gray-400">{sheet.tasks.length}</span>
                  {isExpanded && (<>
                    {/* ТЗ docx 20.10.26: друк МЛ тим самим шаблоном, що й список рейсу. */}
                    <span role="button" tabIndex={0} title="Друкувати Маршрутний лист" className="h-6 px-1.5 flex items-center text-xs text-gray-600 hover:text-gray-900 print:hidden"
                      onClick={(e) => { e.stopPropagation(); printSheet(sheet); }}>🖨</span>
                    {/* ТЗ docx 02.09.26: видалити можна ЛИШЕ свій лист. */}
                    {sheet.canMutate && (
                      <span role="button" tabIndex={0} className="h-6 px-1.5 flex items-center text-xs text-red-500 hover:text-red-700 print:hidden"
                        onClick={(e) => { e.stopPropagation(); handleDeleteSheet(sheet.id, sheet.date); }}>Видалити</span>
                    )}
                  </>)}
                </div>
              </button>
              <div className={`divide-y ${isExpanded ? '' : 'hidden'}`}>
                {/* ТЗ docx 20.10.26: групування (Місто / Індекс / Номер) діє і в листі. */}
                {orderSheetTasks(sheet.tasks).map((t, ti) => {
                  const p = t.parcelId ? parcelById.get(t.parcelId) : null;
                  const isManual = !t.parcelId;
                  // ТЗ docx 03.09.26: єдиний вигляд запису — і посилка, і ручна адреса.
                  const v = addressView(t);
                  // Статус: посилка → parcel.routeTaskStatus (taskStatuses); ручна → RouteTask.status.
                  const ts: TaskStatus = (p ? taskStatuses[p.id] : manualStatuses[t.id]) || 'pending';
                  const onStatus = (v: string | null) => (p
                    ? updateTaskStatus(p.id, (v ?? 'pending') as TaskStatus)
                    : updateManualStatus(t.id, (v ?? 'pending') as TaskStatus));
                  return (
                    <div key={t.id} className="px-3 py-2 text-sm">
                      {/* ТЗ docx 03.09.26 (в): запис у Маршрутному листі — 4 рядки.
                          1) індекс · місто · вулиця і будинок … справа «Прибрати»
                          2) статус · телефон · імʼя · напрямок
                          3) «Створити посилку» · іконки звʼязку
                          4) випадаючий список статусів і дій. */}
                      <div className="flex items-center gap-2">
                        {/* ТЗ docx 11.09.26 (п.3): номер — чорний у посилки, помаранчевий у ручної. */}
                        <span className={`text-xs font-mono shrink-0 ${v.isManual ? 'text-amber-500' : 'text-gray-900'}`}>{ti + 1}.</span>
                        {p ? (
                          <Link href={`/parcels/${p.id}`} className="min-w-0 flex-1 text-gray-900 hover:text-blue-600 truncate">{recordLine(v.parts, v.localNo, v.payment)}</Link>
                        ) : (
                          <span className="min-w-0 flex-1 text-gray-900 truncate">{recordLine(v.parts, v.localNo, v.payment)}</span>
                        )}
                        <button type="button" onClick={() => handleRemoveFromSheet(t.id, v.isManual)}
                          className="text-xs text-red-500 hover:text-red-700 shrink-0 print:hidden">Прибрати</button>
                      </div>
                      <div className="text-xs text-gray-900 mt-0.5 ml-5 truncate">
                        <span className="font-medium">{v.status}:</span>{' '}
                        {[v.phone, v.name, v.direction].filter(Boolean).join(' · ')}
                      </div>
                      {/* ТЗ docx 11.09.26 (п.1): третій рядок — номер посилки / «Створити посилку» / нічого · іконки. */}
                      <div className="text-xs mt-0.5 ml-5 flex items-center gap-2 flex-wrap print:hidden">
                        {(() => {
                          const slot = parcelSlot(t);
                          if (!slot) return null;
                          if (slot.kind === 'create') {
                            return <CreateParcelButton href={createParcelHref(t)} plainAnchor />;
                          }
                          return <Link href={slot.href} className="font-mono text-gray-900 hover:text-blue-600">{slot.node}</Link>;
                        })()}
                        {v.phone && <ContactIcons phone={v.phone} />}
                      </div>
                      {/* ТЗ docx 08.08.26 (v12): операційне вікно статусу адреси в листі (посилки і ручні). */}
                      {(p || isManual) && (
                        <div className="mt-1 flex flex-wrap gap-1 print:hidden">
                          <Select value={ts} onValueChange={onStatus}>
                            <SelectTrigger className="h-7 text-xs w-44"><SelectValue>{TASK_LABELS[ts]}</SelectValue></SelectTrigger>
                            <SelectContent>
                              {/* ТЗ docx 03.09.26: список звужено до чотирьох дій. */}
                              <SelectItem value="pending">Очікує</SelectItem>
                              <SelectItem value="in_navigator">Внесено в навігатор</SelectItem>
                              <SelectItem value="completed">Виконано</SelectItem>
                              <SelectItem value="rescheduled">Перенести</SelectItem>
                            </SelectContent>
                          </Select>
                          {ts === 'not_completed' && (
                            <Input className="h-7 text-xs w-40" placeholder="Причина..."
                              value={(p ? failureReasons[p.id] : manualReasons[t.id]) || ''}
                              onChange={(e) => (p ? updateFailReason(p.id, e.target.value) : updateManualReason(t.id, e.target.value))} />
                          )}
                          {/* ТЗ docx 02.09.26: «Перенести» → зʼявляється ВИДІЛЕНЕ віконце
                              «Виберіть дату», і лише після «Готово» адреса переїжджає.
                              Раніше перенос спрацьовував просто на зміну поля. */}
                          {ts === 'rescheduled' && (
                            <span className="inline-flex items-center gap-1">
                              <span className="text-[11px] text-amber-700 font-medium">Виберіть дату:</span>
                              <Input type="date" autoFocus
                                className="h-7 text-xs w-36 border-amber-400 ring-2 ring-amber-200 bg-amber-50"
                                title="Оберіть дату і натисніть «Готово»"
                                value={(p ? reschedDates[p.id] : moveDates[t.id]) || ''}
                                onChange={(e) => {
                                  if (p) updateReschedDate(p.id, e.target.value);
                                  setMoveDates(m => ({ ...m, [t.id]: e.target.value }));
                                }} />
                              <Button size="sm" className="h-7 px-2 text-xs"
                                disabled={!((p ? reschedDates[p.id] : moveDates[t.id]) || '')}
                                onClick={() => handleRescheduleTask(t.id, (p ? reschedDates[p.id] : moveDates[t.id]) || '')}>
                                Готово
                              </Button>
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            );
          })}
        </div>
      )}

      {/* ТЗ docx 02.09.26: «При відкритті якогось МЛ він повинен переміститись на самий
          верх екрану». Коли лист розгорнуто, загальний список ховається і сторінка стає
          короткою — без цього запасу скрол упирається в кінець документа і шапка листа
          лишається посеред екрана. */}
      {expandedSheet && <div aria-hidden className="h-screen print:hidden" />}

      {loading ? (
        <div className="text-center py-12 text-gray-500">Завантаження...</div>
      ) : !selectedJourney ? (
        <div className="text-center py-12 text-gray-500">
          {journeysLoaded && journeys.length === 0
            ? 'Немає активних поїздок. Створіть поїздку у розділі «Поїздки».'
            : 'Виберіть поїздку, щоб побачити маршрутний лист.'}
        </div>
      ) : expandedSheet ? (
        // ТЗ docx 21.08.26: відкрито конкретний МЛ — загальний список не показуємо.
        <div className="text-center py-6 text-gray-400 text-sm print:hidden">
          Відкрито Маршрутний лист. Згорніть його (клік по шапці), щоб побачити загальний список адрес поїздки.
        </div>
      ) : (
        // ТЗ docx 08.08.26 (v12): загальний список адрес (посилки + ручні), ще не в листах.
        // Кожен запис — 2 рядки: [№ + адреса в країні перебування + чекбокс справа] / [клієнт · тел · напрямок].
        <div className="space-y-3">
          {generalParcels.length === 0 && manualGeneral.length === 0 && (
            <div className="text-center py-8 text-gray-500 border rounded-lg bg-white">
              {parcels.length === 0 ? 'У цій поїздці ще немає посилок' : 'Усі адреси поїздки вже у Маршрутних листах'}
            </div>
          )}
          {groupedGeneral.map((grp, gi) => (
            <div key={grp.key || `g${gi}`}>
              {/* ТЗ docx 02.09.26: заголовки груп («Місто: Rotterdam») не показуємо —
                  просто список, згрупований за обраною ознакою. */}
              <div className="bg-white rounded-lg border divide-y">
                {/* ТЗ docx 03.09.26 (б): запис у загальному списку — 3 рядки.
                    1) індекс · місто · вулиця і будинок … справа чекбокс
                    2) статус · телефон · імʼя · напрямок
                    3) «Створити посилку» · іконки звʼязку · «Видалити».
                    Готова посилка і ручна адреса відрізняються лише кольором номера. */}
                {grp.parcels.map((p) => {
                  const d = partyInCountry(p, showUA);
                  const a = d.addr;
                  const addr = a
                    ? [a.postalCode, a.city, [a.street, a.building].filter(Boolean).join(' ')].filter(Boolean).join(', ')
                    : 'Адресу не вказано';
                  return (
                    <div key={p.id} className="px-3 py-2">
                      {/* ТЗ docx 11.09.26 (п.2–3): наскрізний номер; у посилки — звичайний
                          чорний, як і всі решта даних. */}
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-gray-900 font-mono shrink-0">{generalNumberOf.get(p.id)}.</span>
                        <Link href={`/parcels/${p.id}`} className="min-w-0 flex-1 text-sm text-gray-900 hover:text-blue-600 truncate">{a ? recordLine({ postalCode: a.postalCode, city: a.city, street: a.street, building: a.building }, formatLocalNumber(p.journeyNumber, p.totalPlacesCount), p) : addr}</Link>
                        <div className="shrink-0">
                          <Checkbox checked={selectedParcelIds.has(p.id)} onCheckedChange={() => toggleParcelSelection(p.id)} />
                        </div>
                      </div>
                      {/* ТЗ docx 11.09.26 (п.1): статус · телефон · імʼя · напрямок. */}
                      <div className="text-xs text-gray-900 mt-0.5 ml-5 truncate">
                        <span className="font-medium">{d.roleLabel}:</span>{' '}
                        {[d.phone, d.name, p.direction === 'eu_to_ua' ? `${selectedJourney.country}-UA` : `UA-${selectedJourney.country}`].filter(Boolean).join(' · ')}
                      </div>
                      {/* ТЗ docx 11.09.26 (п.1): третій рядок — номер уже створеної посилки · іконки. */}
                      <div className="text-xs mt-0.5 ml-5 flex items-center gap-2 flex-wrap print:hidden">
                        <Link href={`/parcels/${p.id}`} className="font-mono text-gray-900 hover:text-blue-600"><ParcelNumberLine internalNumber={p.internalNumber} journeyNumber={p.journeyNumber} payment={p} /></Link>
                        <ContactIcons phone={d.phone} />
                      </div>
                    </div>
                  );
                })}
                {/* ТЗ docx 02.09.26: ручні адреси групуються РАЗОМ із адресами посилок —
                    за тією ж ознакою (місто/індекс), навіть якщо інших даних немає. */}
                {grp.manuals.map((t) => {
                const selId = `m:${t.id}`;
                return (
                  <div key={t.id} className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      {/* ТЗ docx 11.09.26 (п.2–3): наскрізний номер; у ручної адреси —
                          помаранчевий, і це ЄДИНА відмінність від посилки. */}
                      <span className="text-xs text-amber-500 font-mono shrink-0">{generalNumberOf.get(selId)}.</span>
                      <span className="min-w-0 flex-1 text-sm text-gray-900 truncate">{recordLine(addressView(t).parts, addressView(t).localNo, addressView(t).payment)}</span>
                      <div className="shrink-0">
                        <Checkbox checked={selectedParcelIds.has(selId)} onCheckedChange={() => toggleParcelSelection(selId)} />
                      </div>
                    </div>
                    {/* ТЗ docx 11.09.26 (п.1): статус (обовʼязково) · телефон · імʼя · напрямок. */}
                    <div className="text-xs text-gray-900 mt-0.5 ml-5 truncate">
                      <span className="font-medium">{addressView(t).status}:</span>{' '}
                      {[t.manualPhone, t.manualName, t.manualDirection].filter(Boolean).join(' · ')}
                    </div>
                    <div className="text-xs mt-0.5 ml-5 flex items-center gap-2 flex-wrap print:hidden">
                      {/* ТЗ docx 11.09.26 (п.1): Відправник → «Створити посилку»; коли посилку
                          вже створено — її номер; Отримувач → номер посилки; Пасажир — нічого.
                          Звичайний <a> — щоб форма перечитала префіл-параметри з URL. */}
                      {(() => {
                        const slot = parcelSlot(t);
                        if (!slot) return null;
                        if (slot.kind === 'create') {
                          return <CreateParcelButton href={createParcelHref(t)} plainAnchor />;
                        }
                        return <Link href={slot.href} className="font-mono text-gray-900 hover:text-blue-600">{slot.node}</Link>;
                      })()}
                      {t.manualPhone && <ContactIcons phone={t.manualPhone} />}
                      {/* ТЗ docx 03.09.26: видалення ручної адреси — з підтвердженням. */}
                      <button type="button" onClick={() => handleRemoveFromSheet(t.id, true, true)} className="text-red-500 hover:text-red-700">Видалити</button>
                    </div>
                  </div>
                );
              })}
              </div>
            </div>
          ))}

          {/* ТЗ docx 11.09.26 (п.4): підсумок під загальним списком, над «Додати адресу» —
              загальна кількість адрес поїздки (у всіх МЛ + у загальному списку). */}
          <div className="text-sm font-medium text-gray-900 px-1" data-testid="journey-address-total">
            Всього по поїздці {totalAddresses} {addressesWord(totalAddresses)}
          </div>

          {/* ТЗ docx 08.08.26 (v12): «Додати адресу» — завжди під останнім записом. */}
          {!manualOpen ? (
            <Button variant="outline" size="sm" onClick={openManualForm} className="print:hidden">+ Додати адресу</Button>
          ) : (
            <div ref={manualFormRef} className="border rounded-lg p-3 bg-amber-50/40 space-y-2 print:hidden scroll-mt-4">
              {/* ТЗ docx 21.08.26 / 30.08.26: «Статус клієнта» — з самого верху,
                  «Напрямок» — справа від нього (заповнюється автоматично за статусом). */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-gray-600">Статус клієнта</label>
                  <Select value={clientStatus || '_none'} onValueChange={(v) => {
                    const s = (v ?? '') === '_none' ? '' : (v ?? '');
                    setClientStatus(s);
                    setManualForm(f => ({ ...f, manualDirection: autoDirection(s) || f.manualDirection }));
                  }}>
                    <SelectTrigger className="h-8 text-sm">
                      <SelectValue>
                        {clientStatus === 'sender' ? 'Відправник' : clientStatus === 'receiver' ? 'Отримувач' : clientStatus === 'passenger' ? 'Пасажир' : 'Оберіть статус'}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="sender">Відправник</SelectItem>
                      <SelectItem value="receiver">Отримувач</SelectItem>
                      <SelectItem value="passenger">Пасажир</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className="text-xs text-gray-600">Напрямок</label>
                  <Input
                    placeholder="визначиться автоматично"
                    value={manualForm.manualDirection}
                    onChange={(e) => setManualForm(f => ({ ...f, manualDirection: e.target.value }))}
                    className="h-8 text-sm"
                  />
                </div>
              </div>
              {/* ТЗ docx 30.08.26: Індекс | Місто */}
              <div className="grid grid-cols-2 gap-2">
                {/* ТЗ docx 12.10.26: NL-індекс — «1234 AB». */}
                <Input placeholder="Індекс" inputMode={postalInputMode(showUA ? 'UA' : selectedJourney?.country)} value={manualForm.postalCode} onChange={(e) => { const v = e.target.value; setManualForm(f => ({ ...f, postalCode: formatPostalCodeInput(v, f.postalCode, showUA ? 'UA' : selectedJourney?.country) })); }} className="h-8 text-sm" />
                <Input placeholder="Місто" value={manualForm.manualCity} onChange={(e) => setManualForm(f => ({ ...f, manualCity: e.target.value }))} className="h-8 text-sm" />
              </div>
              {/* ТЗ docx 30.08.26: Вулиця | Номер будинку (раніше був один рядок адреси). */}
              <div className="grid grid-cols-2 gap-2">
                <Input placeholder="Вулиця" value={manualForm.manualStreet} onChange={(e) => setManualForm(f => ({ ...f, manualStreet: e.target.value }))} className="h-8 text-sm" />
                <Input placeholder="Номер будинку" value={manualForm.manualBuilding} onChange={(e) => setManualForm(f => ({ ...f, manualBuilding: e.target.value }))} className="h-8 text-sm" />
              </div>
              {/* ТЗ docx 25.08.26 / 30.08.26: телефон — окреме вікно коду країни + номер. */}
              <PhoneInput
                value={manualForm.manualPhone}
                onChange={(v) => setManualForm(f => ({ ...f, manualPhone: v }))}
                defaultCountry={(showUA ? 'UA' : (selectedJourney?.country as CountryCode)) || 'UA'}
              />
              {/* ТЗ docx 30.08.26: Прізвище | Імʼя (раніше одне поле «Клієнт»). */}
              <div className="grid grid-cols-2 gap-2">
                <CapitalizeInput placeholder="Прізвище" value={manualForm.manualLastName} onChange={(v) => setManualForm(f => ({ ...f, manualLastName: v }))} className="h-8 text-sm" />
                <CapitalizeInput placeholder="Імʼя" value={manualForm.manualFirstName} onChange={(v) => setManualForm(f => ({ ...f, manualFirstName: v }))} className="h-8 text-sm" />
              </div>
              <div className="flex gap-2">
                {/* ТЗ docx 02.09.26: кнопка більше НЕ блокується мовчки — раніше без
                    заповненої «Вулиці» вона була сірою, натискання нічого не робило
                    і клієнт не міг додати адресу. Тепер вона активна, а чого бракує —
                    підказує повідомлення. */}
                <Button size="sm" onClick={handleAddManual} disabled={addingManual}>{addingManual ? 'Додавання…' : 'Додати'}</Button>
                {/* ТЗ docx 02.09.26: після «Скасувати» форма має відкритись ЧИСТОЮ. */}
                <Button size="sm" variant="ghost" onClick={() => { setManualOpen(false); setClientStatus(''); resetManualForm(); }}>Скасувати</Button>
              </div>
            </div>
          )}
          {/* ТЗ docx 30.08.26: «Поле має автоматично розміщуватись ВВЕРХУ екрану».
              Форма — останній блок сторінки, тож без запасу знизу браузеру нікуди її
              піднімати (скрол упирається в кінець документа). Цей резерв існує лише
              поки форма відкрита і дає їй стати рівно вгорі екрана. */}
          {manualOpen && <div aria-hidden className="h-[70vh] print:hidden" />}
        </div>
      )}
    </div>
  );
}
