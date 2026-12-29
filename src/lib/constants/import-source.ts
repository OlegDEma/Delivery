/**
 * Звідки перенесено картку клієнта (clients.import_source). Імпорт бази Нової пошти
 * (ТЗ docx 27.12.26 п.3) ставить IMPORT_SOURCE_NOVA_POSHTA — так Працівник бачить, що дані
 * не введено в програмі, і їх варто звірити.
 */
export const IMPORT_SOURCE_NOVA_POSHTA = 'nova_poshta';

const IMPORT_SOURCE_LABELS: Record<string, string> = {
  [IMPORT_SOURCE_NOVA_POSHTA]: 'З Нової пошти',
};

/** Підпис позначки; null — картку створено в програмі. */
export function importSourceLabel(source: string | null | undefined): string | null {
  return source ? IMPORT_SOURCE_LABELS[source] ?? source : null;
}
