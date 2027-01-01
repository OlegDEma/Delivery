'use client';

import { CalendarDays } from 'lucide-react';

/** «2027-01-05» → «05.01.27». */
function shortDate(iso: string): string {
  const m = /^(\d{2})(\d{2})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[4]}.${m[3]}.${m[2]}` : '';
}

/**
 * ТЗ docx 30.12.26 (п.5): дата компактно — «05.01.27». Рідне поле дати на смартфоні показує
 * «5 січ. 2027 р.» і не вміщується, тож видно наш підпис, а саме поле (прозоре) лежить зверху:
 * календар телефона/браузера відкривається натисканням, як і раніше.
 */
export function CompactDateInput({ value, onChange, ariaLabel }: {
  value: string;
  onChange: (iso: string) => void;
  ariaLabel: string;
}) {
  return (
    <div className="relative inline-flex h-8 w-[6.5rem] items-center justify-between gap-1 rounded-lg border border-input bg-white px-2 text-sm focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
      <span className={value ? 'text-gray-900' : 'text-gray-400'}>{shortDate(value) || 'дд.мм.рр'}</span>
      <CalendarDays className="h-3.5 w-3.5 shrink-0 text-gray-400" aria-hidden />
      <input
        type="date"
        value={value}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
        onClick={(e) => { try { e.currentTarget.showPicker?.(); } catch { /* поле відкриється само */ } }}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </div>
  );
}
