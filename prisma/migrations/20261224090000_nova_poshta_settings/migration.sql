-- ТЗ docx 23.12.26 (п.5): кабінет Нової пошти, з якого створюються ТТН, — ключ API (зашифрований)
-- і дані Відправника за замовчуванням. Один рядок на всю програму.
CREATE TABLE IF NOT EXISTS "nova_poshta_settings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "is_singleton" BOOLEAN NOT NULL DEFAULT true,
    "api_key_encrypted" TEXT,
    "api_key_last4" TEXT,
    "sender_ref" TEXT,
    "sender_name" TEXT,
    "contact_ref" TEXT,
    "contact_name" TEXT,
    "contact_phone" TEXT,
    "city_ref" TEXT,
    "city_name" TEXT,
    "warehouse_ref" TEXT,
    "warehouse_name" TEXT,
    "payer_type" TEXT NOT NULL DEFAULT 'Sender',
    "payment_method" TEXT NOT NULL DEFAULT 'Cash',
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT "nova_poshta_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "nova_poshta_settings_is_singleton_key" ON "nova_poshta_settings"("is_singleton");

-- Аудит 01.10.26: усі таблиці public — з RLS і без грантів для anon/authenticated
-- (застосунок ходить через Prisma з обходом RLS).
ALTER TABLE public."nova_poshta_settings" ENABLE ROW LEVEL SECURITY;
