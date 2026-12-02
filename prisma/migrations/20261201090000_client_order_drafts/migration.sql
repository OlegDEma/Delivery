-- ТЗ docx 27.11.26 (Створення посилки Клієнтом): «Мої чернетки» — замовлення Україна → Європа,
-- для якого Клієнт ще не має номера ТТН. Чернетка стає відправленням лише після введення ТТН.
CREATE TABLE IF NOT EXISTS "client_order_drafts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "profile_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "client_order_drafts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "client_order_drafts_profile_id_idx" ON "client_order_drafts"("profile_id");
ALTER TABLE "client_order_drafts" ADD CONSTRAINT "client_order_drafts_profile_id_fkey"
    FOREIGN KEY ("profile_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Аудит 01.10.26: усі таблиці public — з RLS і без грантів для anon/authenticated
-- (застосунок ходить через Prisma з обходом RLS).
ALTER TABLE public."client_order_drafts" ENABLE ROW LEVEL SECURITY;
