import { randomUUID } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireRole } from '@/lib/auth/guards';
import { ROLES } from '@/lib/constants/roles';
import { IMPORT_SOURCE_NOVA_POSHTA } from '@/lib/constants/import-source';
import { logger } from '@/lib/logger';
import { normalizePhone } from '@/lib/utils/phone';
import {
  CabinetError, cabinetPhone, loadRecipientGroups, loadRecipientPage, loadWaybillPage, personName,
} from '@/lib/nova-poshta/cabinet-clients';
import { loadNpSettings, npSettingsApiKey } from '@/lib/nova-poshta/settings';

export const maxDuration = 60;

/**
 * ТЗ docx 27.12.26 (п.3): перенесення Клієнтів із кабінету Нової пошти. Лише Суперадмін.
 * GET — тільки читання кабінету (попередній перегляд), POST — запис вибраних. Один телефон —
 * один клієнт; наявних (і видалених) не змінюємо, тож повторний запуск нічого не дублює.
 */

const DATE_RE = /^\d{2}\.\d{2}\.\d{4}$/;

/** Телефон міг бути збережений і без коду країни («0671234567», «671234567»). */
const phoneVariants = (phone: string) => {
  const digits = normalizePhone(phone);
  return digits.startsWith('380') ? [digits, digits.slice(2), digits.slice(3)] : [digits];
};

/** Які з телефонів уже є в базі (будь-яка картка, зокрема видалена). */
async function existingPhones(phones: string[]): Promise<Set<string>> {
  const found = await prisma.client.findMany({
    where: { phoneNormalized: { in: phones.flatMap(phoneVariants) } }, select: { phoneNormalized: true },
  });
  const known = new Set(found.map((c) => c.phoneNormalized));
  return new Set(phones.filter((p) => phoneVariants(p).some((v) => known.has(v))));
}

export async function GET(request: NextRequest) {
  const guard = await requireRole([ROLES.SUPER_ADMIN]);
  if (!guard.ok) return guard.response;
  const apiKey = npSettingsApiKey(await loadNpSettings());
  if (!apiKey) return NextResponse.json({ error: 'Кабінет Нової пошти не підключено' }, { status: 422 });

  const q = request.nextUrl.searchParams;
  const page = Math.max(1, Number(q.get('page')) || 1);
  const group = q.get('group');
  const from = q.get('from');
  const to = q.get('to');
  try {
    if (!group && !from) return NextResponse.json({ groups: await loadRecipientGroups(apiKey) });
    if (!group && (!DATE_RE.test(from ?? '') || !DATE_RE.test(to ?? ''))) {
      return NextResponse.json({ error: 'Невірний період' }, { status: 400 });
    }
    const result = group ? await loadRecipientPage(apiKey, group, page) : await loadWaybillPage(apiKey, from!, to!, page);
    const known = await existingPhones(result.items.map((c) => c.phone));
    return NextResponse.json({ ...result, items: result.items.map((c) => ({ ...c, exists: known.has(c.phone) })) });
  } catch (err) {
    if (err instanceof CabinetError) return NextResponse.json({ error: err.message }, { status: 422 });
    logger.error('np.clients.read', { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: 'Нова пошта зараз не відповідає. Спробуйте ще раз.' }, { status: 502 });
  }
}

const nullable = (max: number) => z.string().trim().max(max).nullish().transform((v) => v || null);
const importSchema = z.object({
  clients: z.array(z.object({
    phone: z.string().max(30),
    lastName: z.string().max(100),
    firstName: z.string().max(100),
    middleName: nullable(100),
    address: z.object({
      city: z.string().trim().min(1).max(200),
      street: nullable(200), building: nullable(50), apartment: nullable(50), npWarehouseNum: nullable(50), landmark: nullable(300),
    }).nullish(),
  })).min(1).max(200),
});

export async function POST(request: NextRequest) {
  const guard = await requireRole([ROLES.SUPER_ADMIN]);
  if (!guard.ok) return guard.response;
  const parsed = importSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Невірні дані для перенесення' }, { status: 400 });

  const byPhone = new Map<string, (typeof parsed.data.clients)[number]>();
  for (const c of parsed.data.clients) {
    const phone = cabinetPhone(c.phone);
    if (phone && (personName(c.lastName) || personName(c.firstName)) && !byPhone.has(phone)) byPhone.set(phone, c);
  }
  const known = await existingPhones([...byPhone.keys()]);
  const fresh = [...byPhone].filter(([phone]) => !known.has(phone)).map(([phone, c]) => ({ ...c, id: randomUUID(), phone }));
  const importedAt = new Date();

  const imported = await prisma.$transaction(async (tx) => {
    await tx.client.createMany({
      data: fresh.map((c) => ({
        id: c.id, phone: c.phone, phoneNormalized: normalizePhone(c.phone),
        lastName: personName(c.lastName), firstName: personName(c.firstName),
        middleName: c.middleName ? personName(c.middleName) || null : null,
        country: 'UA' as const, importSource: IMPORT_SOURCE_NOVA_POSHTA, importedAt, createdById: guard.user.userId,
      })),
      // Той самий номер міг щойно створити Працівник — його картка лишається.
      skipDuplicates: true,
    });
    const created = new Set((await tx.client.findMany({ where: { id: { in: fresh.map((c) => c.id) } }, select: { id: true } })).map((c) => c.id));
    await tx.clientAddress.createMany({
      data: fresh.filter((c) => c.address && created.has(c.id)).map((c) => ({
        clientId: c.id, country: 'UA' as const, ...c.address!, isDefault: true,
        deliveryMethod: c.address!.npWarehouseNum || !c.address!.street ? 'np_warehouse' as const : 'address' as const,
      })),
    });
    return created.size;
  });
  logger.info('np.clients.import', { imported, received: parsed.data.clients.length });
  return NextResponse.json({ imported, skipped: parsed.data.clients.length - imported });
}
