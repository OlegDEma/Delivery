/**
 * ТЗ docx 27.11.26 (Адміністрування/Клієнти): службова примітка до Клієнта — бачать лише
 * Працівники, «видима постійно при зверненні до запису про даного конкретного Клієнта
 * (наприклад створення посилки)». У клієнтській частині й на друку не показується.
 */
export function ClientServiceNote({ note, compact = false }: { note: string | null | undefined; compact?: boolean }) {
  const text = (note ?? '').trim();
  if (!text) return null;
  return (
    <div className={compact
      ? 'mt-1 text-[11px] text-yellow-900 bg-yellow-100 border border-yellow-300 rounded px-1.5 py-0.5'
      : 'text-xs text-yellow-900 bg-yellow-50 border border-yellow-300 rounded px-2 py-1.5'}
    >
      {/* ТЗ docx 05.12.26: слова «Службова примітка» прибрано — лише сам текст (жовте поле). */}
      <span className="whitespace-pre-wrap" title="Службова примітка (бачать лише Працівники)">{text}</span>
    </div>
  );
}
