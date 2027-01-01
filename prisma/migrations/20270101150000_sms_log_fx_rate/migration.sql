-- ТЗ docx 30.12.26 (п.7): за яким курсом виставлено рахунок у гривнях і звідки цей курс
-- ('cash' готівковий / 'interbank' міжбанк / 'nbu' НБУ / 'reserve' резервний). NULL — рахунок у
-- євро, підтвердження або запис, зроблений раніше.
ALTER TABLE "sms_log" ADD COLUMN IF NOT EXISTS "fx_rate" DECIMAL(10,4);
ALTER TABLE "sms_log" ADD COLUMN IF NOT EXISTS "fx_source" VARCHAR(20);
