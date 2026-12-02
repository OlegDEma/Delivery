import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireStaff } from '@/lib/auth/guards';

/**
 * GET /api/parcels/by-ttn?ttn=59000123456789 — staff only.
 *
 * ТЗ docx 27.11.26 (Створення посилки працівником, Україна → Європа): «Якщо при скануванні
 * номера ТТН програма виявить що посилку з таким номером ТТН вже створено (Клієнтом
 * наприклад), то повинно бути виведене повідомлення: “Посилка з таким номером ТТН створена”
 * і повинна відкритися … ця посилка для можливості перевірити всі дані та підтвердити
 * прийняття її до перевезення».
 *
 * Точний збіг номера (14 цифр), без скоупу Водія: посилку Клієнта, прив'язану до чужого
 * рейсу, теж треба знайти, щоб не створити дубль.
 */
export async function GET(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;

  const ttn = (new URL(request.url).searchParams.get('ttn') || '').replace(/\D/g, '');
  if (ttn.length !== 14) {
    return NextResponse.json({ error: 'Номер ТТН — 14 цифр' }, { status: 400 });
  }

  const parcel = await prisma.parcel.findFirst({
    where: { npTtn: ttn, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true, status: true, direction: true, createdSource: true },
  });
  return NextResponse.json({ parcel });
}
