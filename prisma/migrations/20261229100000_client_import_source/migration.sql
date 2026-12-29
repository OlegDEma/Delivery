-- Позначка «звідки дані» для карток клієнтів, перенесених з іншої бази (ТЗ docx 27.12.26 п.3 —
-- імпорт із кабінету Нової пошти: 'nova_poshta'). NULL — картку створено в програмі.
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "import_source" VARCHAR(30);
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "imported_at" TIMESTAMPTZ;
