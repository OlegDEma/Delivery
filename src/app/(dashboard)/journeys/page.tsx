'use client';

import { useEffect, useRef, useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  COUNTRY_LABELS, COUNTRY_LABELS_ACCUSATIVE, COUNTRY_LABELS_GENITIVE, tripRouteLabel, type CountryCode,
} from '@/lib/constants/countries';
import { WEEKDAYS, WEEKDAY_LABELS_FULL } from '@/lib/constants/collection';
import { formatDateWithWeekday, formatDateShortWeekday } from '@/lib/utils/format';
import { cn } from '@/lib/utils';
import { useAuth } from '@/lib/hooks/use-auth';
import { ROLES } from '@/lib/constants/roles';
import { ListSkeleton } from '@/components/shared/skeleton';
import { EmptyState } from '@/components/shared/empty-state';
import { openingFocusId, settleRowUnderHeader } from '@/lib/trips/list-focus';
import { TripStatusRules } from '@/components/trips/trip-status-rules';
// ТЗ docx 27.11.26: початок/завершення і статуси Поїздок і Рейсів — автоматично за розкладом.
import {
  effectiveJourneyStatus, effectiveTripStatus, formatSchedulePoint, journeyWindow, tripWindow,
  JOURNEY_STATUS_LABELS, TRIP_STATUS_LABELS, TRIP_STATUS_COLORS,
} from '@/lib/trips/schedule';

interface Courier {
  id: string;
  fullName: string;
  role: string;
}

interface JourneyTrip {
  id: string;
  direction: string;
  status: string;
  departureDate: string;
  arrivalDate?: string | null;
  _count: { parcels: number };
}

interface Journey {
  id: string;
  country: string;
  departureDate: string;
  euArrivalDate: string | null;
  euReturnDate: string | null;
  endDate: string | null;
  status: string;
  vehicleInfo: string | null;
  vehicleId: string | null;
  passengerCapacity: number;
  notes: string | null;
  assignedCourier: { id: string; fullName: string } | null;
  secondCourier: { id: string; fullName: string } | null;
  trips: JourneyTrip[];
}


const EU_COUNTRY_LABELS: Record<string, string> = { NL: 'Нідерланди', AT: 'Австрія', DE: 'Німеччина' };

/**
 * ТЗ docx 26.07.26 (п.2): поїздка для авто-фокусу/підсвітки —
 *  1) яка відбувається ЗАРАЗ (departure ≤ сьогодні ≤ endDate/euReturn/departure);
 *  2) інакше — найближча МАЙБУТНЯ (найменший departure ≥ сьогодні);
 *  3) інакше (усі в минулому) — найсвіжіша МИНУЛА.
 */
function pickOneFocusId(list: { id: string; departureDate: string; euReturnDate: string | null; endDate: string | null }[]): string | null {
  if (list.length === 0) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const t0 = today.getTime();
  const day = (s: string | null) => {
    if (!s) return null;
    const d = new Date(s); d.setHours(0, 0, 0, 0);
    return Number.isNaN(d.getTime()) ? null : d.getTime();
  };
  for (const j of list) {
    const dep = day(j.departureDate);
    if (dep === null) continue;
    const end = day(j.endDate) ?? day(j.euReturnDate) ?? dep;
    if (dep <= t0 && t0 <= end) return j.id;
  }
  let upId: string | null = null, upBest = Infinity;
  for (const j of list) {
    const dep = day(j.departureDate);
    if (dep !== null && dep >= t0 && dep < upBest) { upBest = dep; upId = j.id; }
  }
  if (upId) return upId;
  let pastId: string | null = null, pastBest = -Infinity;
  for (const j of list) {
    const dep = day(j.departureDate);
    if (dep !== null && dep < t0 && dep > pastBest) { pastBest = dep; pastId = j.id; }
  }
  return pastId;
}

/**
 * ТЗ docx 08.08.26: підсвічувати поточну/найближчу поїздку ОКРЕМО для КОЖНОЇ
 * країни (AT, NL і будь-яка третя), а не одну на весь список.
 */
function pickFocusJourneyIds(list: { id: string; country: string; departureDate: string; euReturnDate: string | null; endDate: string | null }[]): Set<string> {
  const byCountry = new Map<string, typeof list>();
  for (const j of list) {
    const arr = byCountry.get(j.country) ?? [];
    arr.push(j);
    byCountry.set(j.country, arr);
  }
  const ids = new Set<string>();
  for (const group of byCountry.values()) {
    const id = pickOneFocusId(group);
    if (id) ids.add(id);
  }
  return ids;
}

export default function JourneysPage() {
  // ТЗ docx 08.08.26: Водію заборонено створювати/редагувати/видаляти поїздки — ховаємо кнопки.
  const { role } = useAuth();
  // ТЗ docx 11.08.26 (N6): створювати/редагувати/видаляти поїздки може ЛИШЕ Суперадмін.
  const isSuperAdmin = role === ROLES.SUPER_ADMIN;
  const [journeys, setJourneys] = useState<Journey[]>([]);
  const [couriers, setCouriers] = useState<Courier[]>([]);
  // ТЗ docx 08.08.26: список транспортних засобів для дропдауну у формі поїздки.
  const [vehicles, setVehicles] = useState<{ id: string; brand: string; model: string; regNumber: string; isActive: boolean }[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // ── Форма СТВОРЕННЯ (ТЗ L3d «перша частина»): лише країна + дати/дні ──
  const [country, setCountry] = useState<string>('NL');
  // ТЗ L3b: режим планування — по датах або по днях тижня.
  const [scheduleMode, setScheduleMode] = useState<'dates' | 'weekdays'>('dates');
  const [departureDate, setDepartureDate] = useState('');
  const [euArrivalDate, setEuArrivalDate] = useState('');
  const [euReturnDate, setEuReturnDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [weekdayStart, setWeekdayStart] = useState('');
  const [wdDeparture, setWdDeparture] = useState('');
  const [wdEuArrival, setWdEuArrival] = useState('');
  const [wdEuReturn, setWdEuReturn] = useState('');
  const [wdEnd, setWdEnd] = useState('');
  // ТЗ L3c: циклічність — повторення протягом періоду. ТЗ docx 23.12.26 (п.1): щотижня або
  // через тиждень (0 — без повторення).
  const [cyclicEveryWeeks, setCyclicEveryWeeks] = useState<0 | 1 | 2>(0);
  const cyclic = cyclicEveryWeeks > 0;
  const [cyclicPeriod, setCyclicPeriod] = useState<'3m' | '6m' | '1y'>('3m');
  // ТЗ docx 21.08.26: пасажирські (посадкові) місця — на поїздку.
  const [passengerCapacity, setPassengerCapacity] = useState('');

  // ── Діалог РЕДАГУВАННЯ (ТЗ L3d «друга частина»): водії/транспорт/примітки ──
  const [editJourney, setEditJourney] = useState<Journey | null>(null);
  const [editCourier1, setEditCourier1] = useState('');
  const [editCourier2, setEditCourier2] = useState('');
  const [editVehicleId, setEditVehicleId] = useState('');
  const [editPassengerCapacity, setEditPassengerCapacity] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  // ТЗ docx 02.07.26 (D10): груповий вибір + групування за країною + масові дії.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [groupByCountry, setGroupByCountry] = useState(false);
  // ТЗ docx 09.07.26: фільтр за країною — на відміну від групування ПРИХОВУЄ
  // поїздки до інших країн (показуємо лише обрану). '' = всі.
  const [filterCountry, setFilterCountry] = useState<string>('');
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkCourier1, setBulkCourier1] = useState('');
  const [bulkCourier2, setBulkCourier2] = useState('');
  const [bulkVehicle, setBulkVehicle] = useState('');
  const [bulkSaving, setBulkSaving] = useState(false);

  // ТЗ docx 26.07.26 (п.2): авто-фокус + підсвітка поточної/найближчої поїздки.
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  // Липка шапка — рядок ставимо одразу під неї.
  const headerRef = useRef<HTMLDivElement>(null);
  // ТЗ docx 23.08.26: після виходу з форми редагування повертаємось саме до тієї
  // поїздки, яку редагували (а не до найближчої за датою).
  const pendingFocusId = useRef<string | null>(null);

  async function fetchJourneys() {
    setLoading(true);
    const res = await fetch('/api/journeys');
    if (res.ok) setJourneys(await res.json());
    setLoading(false);
  }

  useEffect(() => {
    fetchJourneys();
    // ТЗ docx 08.08.26: транспортні засоби для дропдауну.
    fetch('/api/vehicles').then(r => r.ok ? r.json() : []).then((v) => { if (Array.isArray(v)) setVehicles(v); }).catch(() => {});
    fetch('/api/users').then(r => r.ok ? r.json() : []).then((users: Courier[]) => {
      setCouriers(users.filter(u => u.role === 'driver_courier'));
    });
  }, []);

  const accusative = COUNTRY_LABELS_ACCUSATIVE[country as CountryCode];
  const genitive = COUNTRY_LABELS_GENITIVE[country as CountryCode];

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSaving(true);

    const res = await fetch('/api/journeys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        country, scheduleMode,
        // режим по датах
        departureDate: scheduleMode === 'dates' ? departureDate : undefined,
        euArrivalDate: euArrivalDate || undefined,
        euReturnDate: euReturnDate || undefined,
        endDate: endDate || undefined,
        // режим по днях тижня
        weekdayStart: scheduleMode === 'weekdays' ? (weekdayStart || undefined) : undefined,
        weekdays: scheduleMode === 'weekdays'
          ? { departure: wdDeparture, euArrival: wdEuArrival, euReturn: wdEuReturn, end: wdEnd }
          : undefined,
        // циклічність
        cyclic,
        cyclicPeriod: cyclic ? cyclicPeriod : undefined,
        cyclicEveryWeeks: cyclic ? cyclicEveryWeeks : undefined,
        // ТЗ docx 21.08.26: пасажирські місця — на поїздку.
        passengerCapacity: passengerCapacity ? Number(passengerCapacity) : 0,
      }),
    });

    if (res.ok) {
      const data = await res.json();
      setDialogOpen(false);
      setDepartureDate(''); setEuArrivalDate(''); setEuReturnDate(''); setEndDate('');
      setWeekdayStart(''); setWdDeparture(''); setWdEuArrival(''); setWdEuReturn(''); setWdEnd('');
      setCyclicEveryWeeks(0); setScheduleMode('dates'); setPassengerCapacity('');
      toast.success(
        data.count > 1
          ? `Створено ${data.count} поїздок (по 2 рейси кожна)`
          : 'Поїздку створено (2 рейси додано автоматично)'
      );
      fetchJourneys();
    } else {
      const d = await res.json();
      setError(d.error || 'Помилка');
    }
    setSaving(false);
  }

  function openEdit(j: Journey) {
    setEditJourney(j);
    setEditCourier1(j.assignedCourier?.id || '');
    setEditCourier2(j.secondCourier?.id || '');
    setEditVehicleId(j.vehicleId || '');
    setEditPassengerCapacity(j.passengerCapacity ? String(j.passengerCapacity) : '');
    setEditNotes(j.notes || '');
  }

  async function handleEditSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editJourney) return;
    setEditSaving(true);
    const res = await fetch(`/api/journeys?id=${editJourney.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignedCourierId: editCourier1 || null,
        secondCourierId: editCourier2 || null,
        // ТЗ docx 08.08.26: обираємо ТЗ зі списку (id); vehicleInfo сервер виведе сам.
        vehicleId: editVehicleId || null,
        // ТЗ docx 21.08.26: пасажирські місця поїздки (синкнуться на обидва рейси).
        passengerCapacity: editPassengerCapacity ? Number(editPassengerCapacity) : 0,
        notes: editNotes || null,
      }),
    });
    setEditSaving(false);
    if (res.ok) {
      // ТЗ docx 23.08.26: після виходу з редагування — курсор на цю ж поїздку.
      pendingFocusId.current = editJourney.id;
      toast.success('Збережено');
      setEditJourney(null);
      fetchJourneys();
    } else {
      const d = await res.json().catch(() => ({}));
      toast.error(d.error || 'Помилка');
    }
  }

  // ТЗ docx 20.06.26: видалення поїздки (з усіма рейсами). Посилки лише
  // відв'язуються від рейсів (бекенд), самі поїздка+рейси зникають.
  async function handleDeleteJourney(j: Journey) {
    if (!confirm('Видалити поїздку разом з усіма її рейсами? Прив\'язані посилки буде відв\'язано (не видалено).')) return;
    const res = await fetch(`/api/journeys?id=${j.id}`, { method: 'DELETE' });
    if (res.ok) {
      toast.success('Поїздку видалено');
      fetchJourneys();
    } else {
      const d = await res.json().catch(() => ({}));
      toast.error(d.error || 'Помилка видалення');
    }
  }

  // Підпис напрямку рейсу з КОНКРЕТНОЮ країною (ТЗ L2 — замість «EU»).
  // ТЗ docx 29.06.26 «Рейси»: країна виїзду першою, стрілка завжди вправо (→).
  function tripLabel(direction: string, c: string) {
    return tripRouteLabel(c, direction);
  }

  // ── ТЗ docx 02.07.26 (D10): груповий вибір ──────────────────────
  function toggleSelect(id: string) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function toggleAllVisible() {
    // «Вибрати всі» діє на ВИДИМІ (з урахуванням фільтра країни).
    const visible = filterCountry ? journeys.filter(j => j.country === filterCountry) : journeys;
    setSelectedIds(prev => {
      const allSel = visible.length > 0 && visible.every(j => prev.has(j.id));
      const next = new Set(prev);
      if (allSel) visible.forEach(j => next.delete(j.id));
      else visible.forEach(j => next.add(j.id));
      return next;
    });
  }
  function clearSelection() { setSelectedIds(new Set()); }
  const selectedJourneys = journeys.filter(j => selectedIds.has(j.id));

  async function handleBulkDelete() {
    if (selectedJourneys.length === 0) return;
    if (!confirm(`Видалити вибрані поїздки (${selectedJourneys.length}) разом з усіма їхніми рейсами? Прив'язані посилки буде відв'язано (не видалено).`)) return;
    setBulkSaving(true);
    const results = await Promise.all(selectedJourneys.map(j =>
      fetch(`/api/journeys?id=${j.id}`, { method: 'DELETE' }).then(r => r.ok).catch(() => false)
    ));
    setBulkSaving(false);
    const ok = results.filter(Boolean).length;
    if (ok === results.length) toast.success(`Видалено поїздок: ${ok}`);
    else toast.error(`Видалено ${ok}/${results.length}`);
    clearSelection();
    fetchJourneys();
  }

  async function handleBulkEditSave(e: React.FormEvent) {
    e.preventDefault();
    if (selectedJourneys.length === 0) return;
    // Надсилаємо лише заповнені поля (щоб не затерти наявні порожніми).
    const patch: Record<string, unknown> = {};
    if (bulkCourier1) patch.assignedCourierId = bulkCourier1 === '_none' ? null : bulkCourier1;
    if (bulkCourier2) patch.secondCourierId = bulkCourier2 === '_none' ? null : bulkCourier2;
    if (bulkVehicle) patch.vehicleInfo = bulkVehicle;
    if (Object.keys(patch).length === 0) { toast.error('Заповніть хоча б одне поле для масового редагування'); return; }
    setBulkSaving(true);
    const results = await Promise.all(selectedJourneys.map(j =>
      fetch(`/api/journeys?id=${j.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      }).then(r => r.ok).catch(() => false)
    ));
    setBulkSaving(false);
    const ok = results.filter(Boolean).length;
    if (ok === results.length) toast.success(`Оновлено поїздок: ${ok}`);
    else toast.error(`Оновлено ${ok}/${results.length}`);
    setBulkEditOpen(false);
    setBulkCourier1(''); setBulkCourier2(''); setBulkVehicle('');
    clearSelection();
    fetchJourneys();
  }

  // ТЗ docx 09.07.26: спершу застосовуємо ФІЛЬТР країни (ховає інші), потім
  // (за потреби) групуємо відфільтрований список.
  // ТЗ docx 20.08.26: хронологічний порядок — раніші поїздки ВГОРІ (прокрутити),
  // пізніші НИЖЧЕ; поточна/найближча авто-скролиться у верх екрана (див. нижче).
  const filteredJourneys = (filterCountry ? journeys.filter(j => j.country === filterCountry) : journeys)
    .slice()
    .sort((a, b) => new Date(a.departureDate).getTime() - new Date(b.departureDate).getTime());
  // ТЗ docx 08.08.26: набір id поїздок для підсвітки — поточна/найближча ОКРЕМО
  // для кожної країни.
  const focusIds = useMemo(() => pickFocusJourneyIds(filteredJourneys), [filteredJourneys]);
  // Групування за країною (ТЗ D10: у Поїздок немає напрямку → групуємо за країною).
  const journeyGroups: { key: string; label: string; items: Journey[] }[] = groupByCountry
    ? (() => {
        const map = new Map<string, Journey[]>();
        for (const j of filteredJourneys) {
          if (!map.has(j.country)) map.set(j.country, []);
          map.get(j.country)!.push(j);
        }
        return [...map.entries()].map(([key, items]) => ({
          key, label: COUNTRY_LABELS[key as CountryCode] || key, items,
        }));
      })()
    : [{ key: '', label: '', items: filteredJourneys }];
  const allSelected = filteredJourneys.length > 0 && filteredJourneys.every(j => selectedIds.has(j.id));

  // ТЗ docx 23.12.26 (п.2): при відкритті «Поїздок» (і щоразу, коли список перемальовується —
  // фільтр, групування, створення, видалення) на екрані стоять дві найближчі ЗАПЛАНОВАНІ
  // поїздки. Виняток з ТЗ 23.08.26: після редагування — та сама поїздка.
  const openingId = openingFocusId(journeyGroups.flatMap((g) => g.items).map((j) => {
    const withTrips = { ...j, trips: j.trips.map((t) => ({ ...t, country: j.country })) };
    return { id: j.id, status: effectiveJourneyStatus(withTrips), startMs: journeyWindow(withTrips)?.start.at.getTime() ?? Infinity };
  }));
  useEffect(() => {
    if (loading || !openingId) return;
    const edited = pendingFocusId.current;
    pendingFocusId.current = null;
    const target = edited && rowRefs.current.has(edited) ? edited : openingId;
    const cancel = settleRowUnderHeader(() => rowRefs.current.get(target), () => headerRef.current);
    const el = target === edited ? rowRefs.current.get(target) : null;
    el?.classList.add('ring-2', 'ring-blue-400', 'ring-offset-1');
    const t = window.setTimeout(() => el?.classList.remove('ring-2', 'ring-blue-400', 'ring-offset-1'), 2200);
    return () => {
      cancel();
      window.clearTimeout(t);
      el?.classList.remove('ring-2', 'ring-blue-400', 'ring-offset-1');
    };
  }, [loading, journeys, openingId, groupByCountry, filterCountry]);

  return (
    <div>
      {/* ТЗ docx 27.11.26 (Поїздки): «Шапку закріпити. При прокрутці вона не повинна рухатися» —
          заголовок, «+ Нова поїздка» і рядок вибору/групування/фільтра лишаються вгорі екрана.
          top-14 — під мобільною панеллю, на десктопі — top-0 (як шапка рейсу). */}
      <div ref={headerRef} className="sticky top-14 md:top-0 z-20 bg-gray-50 -mx-4 px-4 md:-mx-6 md:px-6 pt-2 pb-2 mb-3 border-b">
      <div className="flex items-center justify-between mb-2">
        <div>
          <h1 className="text-2xl font-bold">Поїздки</h1>
          {/* ТЗ docx 23.12.26 (п.2): на телефоні без підзаголовка — щоб на екрані стояли дві поїздки. */}
          <p className="hidden md:block text-sm text-gray-500">Повний цикл: UA → країна → UA</p>
          {/* ТЗ docx 27.11.26: розділ «Статуси поїздок» / «Статуси рейсів». */}
          <Dialog>
            <DialogTrigger render={<button type="button" className="text-xs text-blue-600 hover:underline mt-0.5">ℹ️ Статуси поїздок і рейсів</button>} />
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
              <DialogHeader><DialogTitle>Статуси поїздок і рейсів</DialogTitle></DialogHeader>
              <TripStatusRules />
            </DialogContent>
          </Dialog>
        </div>
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          {/* ТЗ docx 08.08.26: Водію заборонено створювати поїздки. */}
          {isSuperAdmin && <DialogTrigger render={<Button>+ Нова поїздка</Button>} />}
          <DialogContent className="max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Нова поїздка</DialogTitle>
            </DialogHeader>
            {/* ТЗ L3d «перша частина»: при створенні — лише країна + дати/дні.
                Водії/транспорт/примітки вносяться пізніше через «Редагувати». */}
            <form onSubmit={handleCreate} className="space-y-3">
              <div>
                <Label>Країна призначення *</Label>
                <Select value={country} onValueChange={(v) => setCountry(v ?? 'NL')}>
                  <SelectTrigger><SelectValue>{EU_COUNTRY_LABELS[country]}</SelectValue></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NL">Нідерланди</SelectItem>
                    <SelectItem value="AT">Австрія</SelectItem>
                    <SelectItem value="DE">Німеччина</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* ТЗ L3b: перемикач режиму планування. */}
              <div className="flex gap-2 border-t pt-3">
                <button
                  type="button"
                  onClick={() => setScheduleMode('dates')}
                  className={cn('text-xs px-3 py-1.5 rounded border transition-colors',
                    scheduleMode === 'dates' ? 'bg-blue-50 border-blue-300 text-blue-700 font-medium' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50')}
                >
                  По датах
                </button>
                <button
                  type="button"
                  onClick={() => setScheduleMode('weekdays')}
                  className={cn('text-xs px-3 py-1.5 rounded border transition-colors',
                    scheduleMode === 'weekdays' ? 'bg-blue-50 border-blue-300 text-blue-700 font-medium' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50')}
                >
                  По днях тижня
                </button>
              </div>

              {scheduleMode === 'dates' ? (
                <div className="space-y-2">
                  <div className="text-sm font-medium text-gray-700">📅 Дати поїздки</div>
                  <div className="grid grid-cols-2 gap-2">
                    {/* ТЗ L3a: лейбли з назвою країни призначення. */}
                    <div>
                      <Label className="text-xs">Виїзд з України *</Label>
                      <Input type="date" value={departureDate} onChange={(e) => setDepartureDate(e.target.value)} required />
                    </div>
                    <div>
                      <Label className="text-xs">Приїзд в {accusative}</Label>
                      <Input type="date" value={euArrivalDate} onChange={(e) => setEuArrivalDate(e.target.value)} />
                    </div>
                    <div>
                      <Label className="text-xs">Виїзд з {genitive}</Label>
                      <Input type="date" value={euReturnDate} onChange={(e) => setEuReturnDate(e.target.value)} />
                    </div>
                    <div>
                      <Label className="text-xs">Приїзд в Україну</Label>
                      <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="text-sm font-medium text-gray-700">📅 Дні тижня</div>
                  <div>
                    <Label className="text-xs">Перший тиждень з *</Label>
                    <Input type="date" value={weekdayStart} onChange={(e) => setWeekdayStart(e.target.value)} required />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <WeekdaySelect label="Виїзд з України *" value={wdDeparture} onChange={setWdDeparture} />
                    <WeekdaySelect label={`Приїзд в ${accusative}`} value={wdEuArrival} onChange={setWdEuArrival} />
                    <WeekdaySelect label={`Виїзд з ${genitive}`} value={wdEuReturn} onChange={setWdEuReturn} />
                    <WeekdaySelect label="Приїзд в Україну" value={wdEnd} onChange={setWdEnd} />
                  </div>
                </div>
              )}

              {/* ТЗ L3c: циклічність. */}
              <div className="border-t pt-3 space-y-2">
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox checked={cyclicEveryWeeks === 1} onCheckedChange={(c) => setCyclicEveryWeeks(c === true ? 1 : 0)} />
                  Циклічність (повторювати щотижня)
                </label>
                {/* ТЗ docx 23.12.26 (п.1). */}
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox checked={cyclicEveryWeeks === 2} onCheckedChange={(c) => setCyclicEveryWeeks(c === true ? 2 : 0)} />
                  Повторювати через тиждень
                </label>
                {cyclic && (
                  <div>
                    <Label className="text-xs">Період повторення</Label>
                    <Select value={cyclicPeriod} onValueChange={(v) => setCyclicPeriod((v ?? '3m') as '3m' | '6m' | '1y')}>
                      <SelectTrigger>
                        <SelectValue>
                          {cyclicPeriod === '3m' ? 'Три місяці' : cyclicPeriod === '6m' ? 'Півроку' : 'Рік'}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="3m">Три місяці</SelectItem>
                        <SelectItem value="6m">Півроку</SelectItem>
                        <SelectItem value="1y">Рік</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>

              {/* ТЗ docx 21.08.26: пасажирські місця задаються на поїздку (успадковуються рейсами). */}
              <div className="border-t pt-3">
                <Label className="text-xs">Пасажирських місць (опціонально)</Label>
                <Input
                  type="number" inputMode="numeric" min={0} max={99}
                  value={passengerCapacity}
                  onChange={(e) => setPassengerCapacity(e.target.value)}
                  placeholder="0 — пасажирів не возимо"
                />
                <p className="text-[10px] text-gray-400 mt-0.5">Можна змінити пізніше при редагуванні поїздки.</p>
              </div>

              <p className="text-xs text-gray-400">
                Автоматично створиться 2 рейси на поїздку: UA→{country} та {country}→UA.
                {' '}Водіїв і транспорт можна вказати пізніше, відкривши поїздку («Редагувати»).
              </p>

              {error && <p className="text-sm text-red-600">{error}</p>}
              <Button type="submit" className="w-full" disabled={saving}>
                {saving ? 'Створення...' : 'Створити поїздку'}
              </Button>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      {/* ТЗ docx 02.07.26 (D10): панель групового вибору + групування за країною. */}
      {!loading && journeys.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2 cursor-pointer">
            <Checkbox checked={allSelected} onCheckedChange={() => toggleAllVisible()} />
            Вибрати всі
          </label>
          {selectedIds.size > 0 && <span className="text-gray-500">Вибрано: {selectedIds.size}</span>}
          <label className="flex items-center gap-2 cursor-pointer">
            <Checkbox checked={groupByCountry} onCheckedChange={(c) => setGroupByCountry(c === true)} />
            Групувати за країною
          </label>
          {/* ТЗ docx 09.07.26: фільтр за країною — показує лише поїздки до
              обраної країни (на відміну від групування, що лишає всі). */}
          <div className="flex items-center gap-1">
            <span className="text-gray-500">Країна:</span>
            <Select value={filterCountry || 'all'} onValueChange={(v) => setFilterCountry(v === 'all' ? '' : (v ?? ''))}>
              <SelectTrigger className="h-8 w-40">
                <SelectValue>{filterCountry ? (EU_COUNTRY_LABELS[filterCountry] || filterCountry) : 'Усі країни'}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Усі країни</SelectItem>
                <SelectItem value="NL">Нідерланди</SelectItem>
                <SelectItem value="AT">Австрія</SelectItem>
                <SelectItem value="DE">Німеччина</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {selectedIds.size > 0 && (
            <div className="flex items-center gap-2 ml-auto">
              <Button size="sm" variant="outline" onClick={() => { setBulkCourier1(''); setBulkCourier2(''); setBulkVehicle(''); setBulkEditOpen(true); }} disabled={bulkSaving}>
                Редагувати вибрані
              </Button>
              <Button size="sm" variant="outline" className="text-red-600 hover:text-red-700" onClick={handleBulkDelete} disabled={bulkSaving}>
                Видалити вибрані
              </Button>
            </div>
          )}
        </div>
      )}
      </div>

      {loading ? (
        <ListSkeleton />
      ) : journeys.length === 0 ? (
        <EmptyState title="Ще немає поїздок" description="Створіть першу поїздку — автоматично додасться 2 рейси" />
      ) : filteredJourneys.length === 0 ? (
        <div className="text-sm text-gray-500 py-6 text-center">
          Немає поїздок до обраної країни.{' '}
          <button type="button" onClick={() => setFilterCountry('')} className="text-blue-600 hover:underline">Скинути фільтр</button>
        </div>
      ) : (
        <div className="space-y-4">
          {journeyGroups.map(group => (
            <div key={group.key || 'all'}>
              {groupByCountry && (
                <div className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-1 px-1">
                  {group.label} ({group.items.length})
                </div>
              )}
              <div className="space-y-3">
          {group.items.map(j => {
            // ТЗ docx 27.11.26: статус і рамки поїздки — автоматично за розкладом. Завершену
            // поїздку змінює лише Суперадмін (видаляти — заборонено, ТЗ 08.08.26).
            const jTrips = j.trips.map((t) => ({ ...t, country: j.country }));
            const jWindow = journeyWindow({ ...j, trips: jTrips });
            const jStatus = effectiveJourneyStatus({ ...j, trips: jTrips });
            const isJourneyCompleted = jStatus === 'completed';
            return (
            <div
              key={j.id}
              ref={(el) => { if (el) rowRefs.current.set(j.id, el); else rowRefs.current.delete(j.id); }}
              className={cn(
                'rounded-lg border overflow-hidden transition-colors',
                // ТЗ docx 08.08.26: поточна/найближча поїздка (окремо по кожній країні) — фон+рамка.
                focusIds.has(j.id)
                  ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-400 ring-offset-1 shadow-sm'
                  : 'bg-white'
              )}
            >
              {/* Journey header */}
              <div className="p-3 flex items-start gap-2 bg-gradient-to-r from-blue-50 to-transparent">
                {/* ТЗ docx 02.07.26 (D10): чекбокс вибору поїздки. */}
                <div className="pt-0.5">
                  <Checkbox checked={selectedIds.has(j.id)} onCheckedChange={() => toggleSelect(j.id)} />
                </div>
                <div className="flex-1 min-w-0">
                  {/* ТЗ docx 11.08.26 (N5.2): замість «UA-Нідерланди-UA» — два рядки рейсів
                      з кодами країн + день тижня + дата (рейс З України — першим). */}
                  <div className="mb-1">
                    {[...j.trips]
                      .sort((a, b) => (a.direction === 'ua_to_eu' ? 0 : 1) - (b.direction === 'ua_to_eu' ? 0 : 1))
                      .map((t, ti) => (
                        // ТЗ docx 23.08.26 (Поїздки, п.2): рейси у поїздці мають стояти
                        // чітко один під другим. Емодзі 🚐 виносимо в окрему колонку
                        // фіксованої ширини, інакше другий рядок «зʼїжджає» вліво.
                        <div key={t.id} className="font-semibold text-sm leading-tight flex items-baseline gap-1">
                          <span className="w-5 shrink-0">{ti === 0 ? '🚐' : ''}</span>
                          <span>
                            {t.direction === 'ua_to_eu' ? `UA-${j.country}` : `${j.country}-UA`} {formatDateShortWeekday(t.departureDate)}
                          </span>
                        </div>
                      ))}
                  </div>
                  {/* ТЗ docx 11.08.26 (N5.1): проміжок поїздки без слів «Виїзд/Повернення».
                      ТЗ docx 27.11.26: конкретно — з годинами початку і завершення + статус поїздки. */}
                  <div className="text-xs text-gray-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>
                      {jWindow
                        ? `${formatSchedulePoint(jWindow.start)} – ${formatSchedulePoint(jWindow.end)}`
                        : `${formatDateShortWeekday(j.departureDate)}${j.endDate ? ` - ${formatDateShortWeekday(j.endDate)}` : ''}`}
                    </span>
                    <Badge className={cn('text-[10px] px-1.5 py-0', TRIP_STATUS_COLORS[jStatus])}>
                      {JOURNEY_STATUS_LABELS[jStatus]}
                    </Badge>
                  </div>
                  {jWindow && (
                    <div className="text-[11px] text-gray-400">
                      {jWindow.start.place} → {jWindow.end.place}
                    </div>
                  )}
                  {j.assignedCourier && (
                    <div className="text-xs text-gray-600 mt-0.5">
                      👤 {j.assignedCourier.fullName}
                      {j.secondCourier && ` + ${j.secondCourier.fullName}`}
                    </div>
                  )}
                  {j.vehicleInfo && <div className="text-xs text-gray-500 mt-0.5">🚛 {j.vehicleInfo}</div>}
                  {j.notes && <div className="text-xs text-gray-400 italic mt-0.5">{j.notes}</div>}
                </div>
                {/* ТЗ docx 27.11.26: завершену поїздку змінює лише Суперадмін (ред. — лише йому і
                    так); видаляти завершену — заборонено (ТЗ 08.08.26). Водію — нічого.
                    ТЗ docx 20.06.26: «Видалити» під «Редагувати». */}
                {isSuperAdmin && (
                <div className="flex flex-col items-end gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEdit(j)}
                    className="text-xs font-medium text-blue-600 hover:text-blue-800"
                  >
                    Редагувати
                  </button>
                  {!isJourneyCompleted && (
                  <button
                    type="button"
                    onClick={() => handleDeleteJourney(j)}
                    className="text-xs font-medium text-red-600 hover:text-red-800"
                  >
                    Видалити
                  </button>
                  )}
                </div>
                )}
              </div>

              {/* Child trips */}
              <div className="divide-y border-t">
                {/* ТЗ docx 08.08.26: першим завжди рейс З України (ua_to_eu), потім — ДО України. */}
                {[...j.trips]
                  .sort((a, b) => (a.direction === 'ua_to_eu' ? 0 : 1) - (b.direction === 'ua_to_eu' ? 0 : 1))
                  .map(t => {
                    // ТЗ docx 27.11.26: початок і завершення рейсу + статус (автоматично, за розкладом).
                    const tw = tripWindow({ ...t, country: j.country });
                    const ts = effectiveTripStatus({ ...t, country: j.country });
                    return (
                  <Link
                    key={t.id}
                    href={`/trips/${t.id}`}
                    className="block px-4 py-2 hover:bg-gray-50 flex items-center justify-between text-sm gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span>{tripLabel(t.direction, j.country)}</span>
                        {/* ТЗ docx 27.11.26: статуси відображаються всі, включно з «Запланований». */}
                        <Badge className={cn('text-xs', TRIP_STATUS_COLORS[ts])}>
                          {TRIP_STATUS_LABELS[ts]}
                        </Badge>
                      </div>
                      <div className="text-xs text-gray-500">
                        {tw
                          ? `${formatSchedulePoint(tw.start)} → ${formatSchedulePoint(tw.end)}`
                          : formatDateWithWeekday(t.departureDate)}
                      </div>
                    </div>
                    <span className="text-xs text-gray-500 shrink-0">📦 {t._count.parcels}</span>
                  </Link>
                    );
                  })}
              </div>
            </div>
          ); })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ТЗ L3d «друга частина»: редагування існуючої поїздки. */}
      <Dialog open={!!editJourney} onOpenChange={(o) => { if (!o) setEditJourney(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              Редагувати поїздку
              {editJourney && (
                <span className="text-xs font-normal text-gray-500 ml-2">
                  UA → {COUNTRY_LABELS[editJourney.country as CountryCode]} → UA
                </span>
              )}
            </DialogTitle>
          </DialogHeader>
          {editJourney && (
            <form onSubmit={handleEditSave} className="space-y-3">
              <div className="text-sm font-medium text-gray-700">👤 Водії</div>
              <div>
                <Label className="text-xs">Водій 1</Label>
                <Select value={editCourier1} onValueChange={(v) => setEditCourier1(v === '_none' ? '' : (v ?? ''))}>
                  <SelectTrigger>
                    <SelectValue>{editCourier1 ? (couriers.find(c => c.id === editCourier1)?.fullName || '') : 'Не призначено'}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="_none">Не призначено</SelectItem>
                    {couriers.map(c => (<SelectItem key={c.id} value={c.id}>{c.fullName}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Водій 2 (опціонально)</Label>
                <Select value={editCourier2} onValueChange={(v) => setEditCourier2(v === '_none' ? '' : (v ?? ''))}>
                  <SelectTrigger>
                    <SelectValue>{editCourier2 ? (couriers.find(c => c.id === editCourier2)?.fullName || '') : 'Не призначено'}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="_none">Не призначено</SelectItem>
                    {couriers.map(c => (<SelectItem key={c.id} value={c.id}>{c.fullName}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Транспорт</Label>
                {/* ТЗ docx 08.08.26: вибір ТЗ зі списку зареєстрованих транспортних засобів. */}
                <Select value={editVehicleId || '_none'} onValueChange={(v) => setEditVehicleId(v === '_none' ? '' : (v ?? ''))}>
                  <SelectTrigger>
                    <SelectValue>
                      {(() => {
                        const v = vehicles.find(x => x.id === editVehicleId);
                        return v ? `${v.brand} ${v.model} · ${v.regNumber}` : 'Не вибрано';
                      })()}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="_none">Не вибрано</SelectItem>
                    {vehicles.filter(v => v.isActive || v.id === editVehicleId).map(v => (
                      <SelectItem key={v.id} value={v.id}>{v.brand} {v.model} · {v.regNumber}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {vehicles.length === 0 && (
                  <p className="text-[10px] text-gray-400 mt-0.5">Додайте транспорт у розділі «Транспортні засоби».</p>
                )}
              </div>
              {/* ТЗ docx 21.08.26: пасажирські місця — на поїздку (спільні для обох рейсів). */}
              <div>
                <Label className="text-xs">Пасажирських місць</Label>
                <Input
                  type="number" inputMode="numeric" min={0} max={99}
                  value={editPassengerCapacity}
                  onChange={(e) => setEditPassengerCapacity(e.target.value)}
                  placeholder="0 — пасажирів не возимо"
                />
                <p className="text-[10px] text-gray-400 mt-0.5">
                  Задається на поїздку — обидва рейси успадкують це число. Місце водія завжди зайняте;
                  недоступні місця = загальні місця транспорту − пасажирські.
                </p>
              </div>
              <div>
                <Label className="text-xs">Примітки</Label>
                <Input value={editNotes} onChange={(e) => setEditNotes(e.target.value)} />
              </div>
              <Button type="submit" className="w-full" disabled={editSaving}>
                {editSaving ? 'Збереження...' : 'Зберегти'}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* ТЗ docx 02.07.26 (D10): масове редагування вибраних поїздок. */}
      <Dialog open={bulkEditOpen} onOpenChange={setBulkEditOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Масове редагування ({selectedJourneys.length})</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleBulkEditSave} className="space-y-3">
            <p className="text-xs text-gray-500">Заповніть лише ті поля, які треба змінити для всіх вибраних поїздок.</p>
            <div>
              <Label className="text-xs">Водій 1</Label>
              <Select value={bulkCourier1} onValueChange={(v) => setBulkCourier1(v ?? '')}>
                <SelectTrigger>
                  <SelectValue>{bulkCourier1 && bulkCourier1 !== '_none' ? (couriers.find(c => c.id === bulkCourier1)?.fullName || '') : (bulkCourier1 === '_none' ? 'Прибрати' : 'Не змінювати')}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">Прибрати водія</SelectItem>
                  {couriers.map(c => (<SelectItem key={c.id} value={c.id}>{c.fullName}</SelectItem>))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Водій 2</Label>
              <Select value={bulkCourier2} onValueChange={(v) => setBulkCourier2(v ?? '')}>
                <SelectTrigger>
                  <SelectValue>{bulkCourier2 && bulkCourier2 !== '_none' ? (couriers.find(c => c.id === bulkCourier2)?.fullName || '') : (bulkCourier2 === '_none' ? 'Прибрати' : 'Не змінювати')}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="_none">Прибрати водія</SelectItem>
                  {couriers.map(c => (<SelectItem key={c.id} value={c.id}>{c.fullName}</SelectItem>))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Транспорт</Label>
              <Input value={bulkVehicle} onChange={(e) => setBulkVehicle(e.target.value)} placeholder="Не змінювати" />
            </div>
            <Button type="submit" className="w-full" disabled={bulkSaving}>
              {bulkSaving ? 'Збереження…' : 'Застосувати до вибраних'}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Селектор дня тижня (ТЗ L3b). */
function WeekdaySelect({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <Label className="text-xs">{label}</Label>
      <Select value={value} onValueChange={(v) => onChange(v ?? '')}>
        <SelectTrigger>
          <SelectValue>
            {value ? WEEKDAY_LABELS_FULL[value as keyof typeof WEEKDAY_LABELS_FULL] : <span className="text-gray-400">День…</span>}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {WEEKDAYS.map(w => (
            <SelectItem key={w} value={w}>{WEEKDAY_LABELS_FULL[w]}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
