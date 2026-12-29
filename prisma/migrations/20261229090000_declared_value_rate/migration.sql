-- ТЗ docx 27.12.26 (п.1): «Відсоток за оголошену вартість» — окремо від «Страхування».
-- Діє лише одне: галочка «Страхування» стоїть — insurance_rate; не стоїть — declared_value_rate,
-- коли оголошена вартість понад мінімальну (insurance_threshold, EUR; для гривні — *_uah).
ALTER TABLE "pricing_config" ADD COLUMN IF NOT EXISTS "declared_value_rate" DECIMAL(5,4) NOT NULL DEFAULT 0;
ALTER TABLE "pricing_config" ADD COLUMN IF NOT EXISTS "declared_value_min_uah" DECIMAL(10,2) NOT NULL DEFAULT 1000;
ALTER TABLE "parcels" ADD COLUMN IF NOT EXISTS "declared_value_cost" DECIMAL(10,2) DEFAULT 0;

-- Досі понад мінімум автоматично брався відсоток страхування — переносимо його, щоб суми за
-- чинними тарифами не змінились, доки відсоток не задасть клієнт.
UPDATE "pricing_config" SET "declared_value_rate" = "insurance_rate" WHERE "insurance_enabled";
