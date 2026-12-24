import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/**
 * ТЗ docx 23.12.26 (п.5): ключ API кабінету Нової пошти зберігаємо в БД зашифрованим —
 * хто побачить базу чи її копію, відправлень від імені кабінету не створить.
 * AES-256-GCM; ключ шифрування — похідний від серверного секрету (у БД його немає).
 */
function encryptionKey(): Buffer {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set');
  return createHash('sha256').update(`delivery:np-settings:${secret}`).digest();
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}

/** null — секрет зашифровано іншим серверним ключем (тоді ключ НП треба ввести знову). */
export function decryptSecret(stored: string): string | null {
  try {
    const [iv, tag, data] = stored.split('.').map((p) => Buffer.from(p, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
