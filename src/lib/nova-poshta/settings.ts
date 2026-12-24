import { prisma } from '@/lib/prisma';
import { decryptSecret } from '@/lib/crypto/secret';
import type { NovaPoshtaSettings } from '@/generated/prisma/client';

/** ТЗ docx 23.12.26 (п.5): налаштування кабінету НП — один рядок (створюється при першому зверненні). */
export async function loadNpSettings(): Promise<NovaPoshtaSettings> {
  return prisma.novaPoshtaSettings.upsert({ where: { isSingleton: true }, update: {}, create: { isSingleton: true } });
}

/** Ключ API кабінету; null — не введено (або зашифровано іншим серверним ключем). */
export function npSettingsApiKey(s: NovaPoshtaSettings): string | null {
  return s.apiKeyEncrypted ? decryptSecret(s.apiKeyEncrypted) : null;
}

/** Чого бракує, щоб створювати ТТН (null — усе налаштовано). */
export function npSettingsProblem(s: NovaPoshtaSettings): string | null {
  if (!npSettingsApiKey(s)) return 'Не введено ключ API кабінету Нової пошти';
  if (!s.senderRef || !s.contactRef || !s.contactPhone) return 'Не вибрано Відправника кабінету Нової пошти';
  if (!s.cityRef || !s.warehouseRef) return 'Не вибрано відділення, з якого відправляєте';
  return null;
}

/** Для екрана налаштувань: без ключа — лише останні 4 символи. */
export function publicNpSettings(s: NovaPoshtaSettings) {
  const { apiKeyEncrypted, id, isSingleton, ...rest } = s;
  void id; void isSingleton;
  return { ...rest, hasKey: !!apiKeyEncrypted && !!npSettingsApiKey(s), problem: npSettingsProblem(s) };
}
