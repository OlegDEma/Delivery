import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { findOwnOpenOrder } from '@/lib/client-portal/own-order';
import { NOTE_MAX, NOTE_TOO_LONG_MESSAGE, cleanNote } from '@/lib/constants/note';

/**
 * POST /api/client-portal/orders/[id]/notes — нотатка Клієнта до свого замовлення.
 *
 * ТЗ docx 26.10.26 (п.1): «створити нотатку має бути у будь-кого, хто створює посилку».
 * ТЗ docx 27.12.26 (п.2а): у Клієнта — ОДНА нотатка на посилку: та сама, що в полі «Нотатка»
 * форми (clientNote). Нова замінює попередню, у т.ч. його давні записи «Додати нотатку» в
 * історії (саме вони друкувались у списку другою нотаткою). Нотаток Працівника не чіпаємо.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const own = await findOwnOpenOrder(id);
  if (!own.ok) return own.response;

  const body: { text?: unknown } | null = await request.json().catch(() => null);
  const text = cleanNote(body?.text);
  if (!text) return NextResponse.json({ error: 'Введіть текст нотатки' }, { status: 400 });
  if (text.length > NOTE_MAX) return NextResponse.json({ error: NOTE_TOO_LONG_MESSAGE }, { status: 400 });

  await prisma.$transaction([
    prisma.parcel.update({ where: { id }, data: { clientNote: text } }),
    prisma.parcelStatusHistory.deleteMany({ where: { parcelId: id, isNote: true, changedById: own.userId } }),
  ]);
  return NextResponse.json({ ok: true }, { status: 201 });
}
