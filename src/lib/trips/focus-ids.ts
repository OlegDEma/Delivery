interface FocusTrip {
  id: string;
  country: string;
  departureDate: string;
  arrivalDate?: string | null;
}

/**
 * ТЗ docx 23.08.26: рейси підсвічуються так само, як Поїздки — поточний/найближчий ОКРЕМО
 * для кожної країни: 1) що триває зараз; 2) інакше найближчий майбутній; 3) інакше
 * найсвіжіший минулий. Одне правило для «Рейсів» і «Пасажирів» (ТЗ docx 27.12.26, п.4).
 */
export function pickFocusTripIds(list: FocusTrip[]): Set<string> {
  const day = (s: string | null | undefined) => {
    if (!s) return null;
    const d = new Date(s);
    d.setHours(0, 0, 0, 0);
    return Number.isNaN(d.getTime()) ? null : d.getTime();
  };
  const today = new Date().setHours(0, 0, 0, 0);

  const byCountry = new Map<string, { id: string; dep: number; end: number }[]>();
  for (const t of list) {
    const dep = day(t.departureDate);
    if (dep === null) continue;
    const group = byCountry.get(t.country) ?? [];
    group.push({ id: t.id, dep, end: day(t.arrivalDate) ?? dep });
    byCountry.set(t.country, group);
  }

  const ids = new Set<string>();
  for (const group of byCountry.values()) {
    const current = group.find((t) => t.dep <= today && today <= t.end);
    // За однакових дат лишається перший у списку.
    const next = group.reduce<typeof group[number] | null>(
      (best, t) => (t.dep >= today && (!best || t.dep < best.dep) ? t : best), null);
    const past = group.reduce<typeof group[number] | null>(
      (best, t) => (t.dep < today && (!best || t.dep > best.dep) ? t : best), null);
    const picked = current ?? next ?? past;
    if (picked) ids.add(picked.id);
  }
  return ids;
}
