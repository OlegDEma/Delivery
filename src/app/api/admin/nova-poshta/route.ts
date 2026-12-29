import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireRole } from '@/lib/auth/guards';
import { ROLES } from '@/lib/constants/roles';
import { logger } from '@/lib/logger';
import { normalizePhone } from '@/lib/utils/phone';
import { encryptSecret } from '@/lib/crypto/secret';
import { getContactPersons, getSenderCounterparty, npErrorText } from '@/lib/nova-poshta/client';
import { resolveWarehouse } from '@/lib/nova-poshta/resolve';
import { loadNpSettings, npSettingsApiKey, publicNpSettings } from '@/lib/nova-poshta/settings';
import type { Prisma } from '@/generated/prisma/client';

/**
 * ТЗ docx 23.12.26 (п.5): підключення кабінету Нової пошти. Лише Суперадмін. Ключ приймаємо,
 * але ніколи не повертаємо — на екрані лише останні 4 символи.
 */

/** Зразок із ТЗ: відправляємо зі Львова, Відділення №1 (вул. Городоцька, 359). */
const DEFAULT_SENDER_CITY = 'Львів';
const DEFAULT_SENDER_WAREHOUSE = '1';

interface SenderOption { senderRef: string; senderName: string; contactRef: string; contactName: string; phone: string }

/** Відправники кабінету (контрагент + контактна особа) — водночас і перевірка ключа. */
async function loadSenders(apiKey: string): Promise<{ ok: true; senders: SenderOption[] } | { ok: false; error: string }> {
  const cp = await getSenderCounterparty(apiKey);
  if (!cp.success) return { ok: false, error: await npErrorText(cp) };
  const senders: SenderOption[] = [];
  for (const c of cp.data) {
    const persons = await getContactPersons(apiKey, c.Ref);
    if (!persons.success) return { ok: false, error: await npErrorText(persons) };
    for (const person of persons.data) {
      senders.push({
        senderRef: c.Ref, senderName: c.Description, contactRef: person.Ref, contactName: person.Description,
        phone: String(person.Phones ?? '').split(/[,;]/)[0].replace(/\D/g, ''),
      });
    }
  }
  return senders.length > 0 ? { ok: true, senders } : { ok: false, error: 'У кабінеті немає жодного Відправника з контактною особою' };
}

export async function GET() {
  const guard = await requireRole([ROLES.SUPER_ADMIN]);
  if (!guard.ok) return guard.response;
  const s = await loadNpSettings();
  const key = npSettingsApiKey(s);
  let senders: SenderOption[] = [];
  let keyError: string | null = null;
  if (key) {
    try {
      const r = await loadSenders(key);
      if (r.ok) senders = r.senders; else keyError = r.error;
    } catch { keyError = 'Нова пошта зараз не відповідає — перевірити ключ не вдалося'; }
  }
  return NextResponse.json({ ...publicNpSettings(s), senders, keyError });
}

export async function PATCH(request: NextRequest) {
  const guard = await requireRole([ROLES.SUPER_ADMIN]);
  if (!guard.ok) return guard.response;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'Очікується JSON body' }, { status: 400 });
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : undefined);
  const s = await loadNpSettings();
  const data: Prisma.NovaPoshtaSettingsUpdateInput = {};

  try {
    // Відключити кабінет.
    if (body.removeKey === true) {
      Object.assign(data, {
        apiKeyEncrypted: null, apiKeyLast4: null, senderRef: null, senderName: null,
        contactRef: null, contactName: null, contactPhone: null,
      });
    }

    const newKey = str('apiKey');
    const key = newKey || npSettingsApiKey(s);
    if (newKey) {
      if (!/^[0-9a-z]{32}$/i.test(newKey)) {
        return NextResponse.json({ error: 'Ключ API Нової пошти — 32 символи (цифри й латинські літери). Скопіюйте його повністю.' }, { status: 400 });
      }
      const r = await loadSenders(newKey);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 422 });
      // Той самий кабінет — вибраного Відправника не чіпаємо; інший — беремо першого.
      const current = r.senders.find((x) => x.contactRef === s.contactRef) ?? r.senders[0];
      Object.assign(data, {
        apiKeyEncrypted: encryptSecret(newKey), apiKeyLast4: newKey.slice(-4),
        senderRef: current.senderRef, senderName: current.senderName,
        contactRef: current.contactRef, contactName: current.contactName,
        // Телефон, вписаний вручну (ТЗ 27.12.26), новий ключ того самого кабінету не затирає.
        contactPhone: current.contactRef === s.contactRef && s.contactPhone ? s.contactPhone : current.phone,
      });
      if (!s.warehouseRef) {
        const w = await resolveWarehouse(DEFAULT_SENDER_CITY, DEFAULT_SENDER_WAREHOUSE);
        if (w.ok) {
          Object.assign(data, {
            cityRef: w.value.settlement.cityRef, cityName: DEFAULT_SENDER_CITY,
            warehouseRef: w.value.warehouse.Ref, warehouseName: w.value.warehouse.Description,
          });
        }
      }
    }

    const contactRef = str('contactRef');
    if (contactRef && key) {
      const r = await loadSenders(key);
      if (!r.ok) return NextResponse.json({ error: r.error }, { status: 422 });
      const picked = r.senders.find((x) => x.contactRef === contactRef);
      if (!picked) return NextResponse.json({ error: 'Такого Відправника в кабінеті немає' }, { status: 400 });
      Object.assign(data, {
        senderRef: picked.senderRef, senderName: picked.senderName,
        contactRef: picked.contactRef, contactName: picked.contactName, contactPhone: picked.phone,
      });
    }

    // ТЗ docx 27.12.26 (коментар до 23.12.26): телефон Відправника в накладних можна змінити тут.
    const phone = str('contactPhone');
    if (phone !== undefined) {
      const digits = normalizePhone(phone);
      if (!/^380\d{9}$/.test(digits)) {
        return NextResponse.json({ error: 'Телефон Відправника — український номер: +380 і ще 9 цифр' }, { status: 400 });
      }
      data.contactPhone = digits;
    }

    const city = str('cityName');
    const number = str('warehouseNumber');
    if (city && number) {
      const w = await resolveWarehouse(city, number, { choice: str('settlementRef') });
      if (!w.ok) return NextResponse.json({ error: w.error, settlementOptions: w.options ?? [] }, { status: 422 });
      Object.assign(data, {
        cityRef: w.value.settlement.cityRef, cityName: w.value.settlement.label,
        warehouseRef: w.value.warehouse.Ref, warehouseName: w.value.warehouse.Description,
      });
    }

    const payer = str('payerType');
    if (payer === 'Sender' || payer === 'Recipient') data.payerType = payer;
    const method = str('paymentMethod');
    if (method === 'Cash' || method === 'NonCash') data.paymentMethod = method;
  } catch (e) {
    logger.error('np.settings_failed', e);
    return NextResponse.json({ error: 'Нова пошта зараз не відповідає — спробуйте за хвилину' }, { status: 502 });
  }

  await prisma.novaPoshtaSettings.update({ where: { id: s.id }, data });
  logger.audit('np.settings_updated', { userId: guard.user.userId, fields: Object.keys(data) });
  return GET();
}
