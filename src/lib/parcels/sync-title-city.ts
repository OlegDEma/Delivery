import type { PrismaClient, Prisma } from '@/generated/prisma/client';
import { withCity } from '@/lib/utils/itn';

/**
 * ТЗ docx 30.12.26 (п.1): адресу Отримувача виправлено НА МІСЦІ (той самий запис адреси) —
 * місто оновлюється в назвах усіх посилок «Створена», які на неї посилаються. Прийняті посилки
 * показують адресу зі знімка (party-snapshot), тож їхня назва змінюється лише разом зі знімком —
 * коли Працівник править саму посилку (PATCH /api/parcels/[id]).
 */
export async function syncDraftTitlesCity(
  db: PrismaClient | Prisma.TransactionClient,
  receiverAddressId: string,
  city: string | null | undefined,
): Promise<void> {
  if (!city?.trim()) return;
  const parcels = await db.parcel.findMany({
    where: { receiverAddressId, status: 'draft', deletedAt: null },
    select: { id: true, internalNumber: true },
  });
  for (const p of parcels) {
    const internalNumber = withCity(p.internalNumber, city);
    if (internalNumber !== p.internalNumber) {
      await db.parcel.update({ where: { id: p.id }, data: { internalNumber } });
    }
  }
}
