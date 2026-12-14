/**
 * ТЗ docx 10.12.26 (Різне, п.1): «Чому клієнт не зміг встановити бажаний номер?»
 *
 * Раніше Відправником замовлення з кабінету Клієнта ЗАВЖДИ ставав сам власник акаунта (номер
 * з профілю), а номер Відправника, введений у формі, мовчки відкидався. Так замовлення
 * Україна → Європа, яке оформив Отримувач у Європі для свого Відправника у Львові, отримало
 * номер Отримувача замість номера Відправника.
 *
 * Тепер Відправник — той, чий номер введено у формі (за замовчуванням форма підставляє номер
 * власника акаунта). Тож «моє замовлення» в кабінеті — те, де я Відправник, Отримувач
 * АБО автор (createdById), а не лише Відправник.
 */
import type { Country } from '@/generated/prisma/enums';
import { prisma } from '@/lib/prisma';
import { canonicalPhone, normalizePhone } from '@/lib/utils/phone';
import { capitalize } from '@/lib/utils/format';

/** Умова Prisma: посилки, які Клієнт бачить у кабінеті (Відправник, Отримувач або автор). */
export function clientVisibleParcelsWhere(clientId: string | null, userId: string) {
  return {
    OR: [
      ...(clientId ? [{ senderId: clientId }, { receiverId: clientId }] : []),
      { createdById: userId },
    ],
  };
}

/** Картка клієнта власника акаунта (за номером профілю) — може бути відсутня. */
export async function findProfileClient(userId: string) {
  const profile = await prisma.profile.findUnique({ where: { id: userId } });
  const client = profile?.phone
    ? await prisma.client.findUnique({ where: { phone: profile.phone } })
    : null;
  return { profile, client };
}

interface SenderInput {
  phone?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  middleName?: string | null;
  country?: Country | null;
}

/**
 * Відправник замовлення Клієнта: картка за введеним номером (або номером профілю, якщо поле
 * порожнє). Немає картки — створюємо з введеним ПІБ. Наявну картку перейменовуємо лише якщо
 * вона «належить» цьому замовнику: її не використано в чужих посилках і це не зареєстрований
 * користувач кабінету (зокрема і сам власник акаунта — так 06.12 його картка отримала ПІБ
 * Відправника). Інакше ПІБ лишається, а Клієнт отримує пояснення (warning).
 */
export async function resolveOrderSender(
  input: SenderInput,
  ctx: { profilePhone: string; profileFullName: string; userId: string; allowRename: boolean },
): Promise<{ sender: { id: string; phone: string; firstName: string; lastName: string; middleName: string | null }; warning: string | null; renamed: boolean }> {
  const phone = canonicalPhone(input.phone ?? '') || ctx.profilePhone;
  const typed = {
    firstName: input.firstName ? capitalize(input.firstName) : '',
    lastName: input.lastName ? capitalize(input.lastName) : '',
    middleName: input.middleName ? capitalize(input.middleName) : null,
  };

  const existing = await prisma.client.findFirst({
    where: { deletedAt: null, OR: [{ phone }, { phoneNormalized: normalizePhone(phone) }] },
  });
  if (!existing) {
    const profileNameParts = phone === ctx.profilePhone ? ctx.profileFullName.split(/\s+/).filter(Boolean) : [];
    const created = await prisma.client.create({
      data: {
        phone,
        phoneNormalized: normalizePhone(phone),
        firstName: typed.firstName || capitalize(profileNameParts[1] || profileNameParts[0] || 'Клієнт'),
        lastName: typed.lastName || capitalize(profileNameParts[0] || 'Клієнт'),
        middleName: typed.middleName,
        country: input.country ?? null,
      },
    });
    return { sender: created, warning: null, renamed: false };
  }

  const differs = !!typed.firstName && !!typed.lastName && (
    typed.firstName !== existing.firstName
    || typed.lastName !== existing.lastName
    || (typed.middleName ?? null) !== (existing.middleName ?? null)
  );
  if (!differs || !ctx.allowRename) return { sender: existing, warning: null, renamed: false };

  const [foreignParcels, registered] = await Promise.all([
    prisma.parcel.count({
      where: {
        deletedAt: null,
        OR: [{ senderId: existing.id }, { receiverId: existing.id }],
        NOT: { createdById: ctx.userId },
      },
    }),
    prisma.profile.findFirst({ where: { phone: existing.phone }, select: { id: true } }),
  ]);
  if (foreignParcels === 0 && !registered) {
    const updated = await prisma.client.update({ where: { id: existing.id }, data: typed });
    return { sender: updated, warning: null, renamed: true };
  }
  return {
    sender: existing,
    renamed: false,
    warning:
      `Відправник з номером ${existing.phone} уже є в нашій базі як «${existing.lastName} ${existing.firstName}» — ` +
      'його прізвище та імʼя може змінити лише оператор.',
  };
}
