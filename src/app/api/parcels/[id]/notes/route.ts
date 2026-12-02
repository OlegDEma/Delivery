import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireStaff } from '@/lib/auth/guards';
import { isUuid } from '@/lib/validators/common';
import { lockIfParcelTripCompleted } from '@/lib/trips/completed-lock';
import { logger } from '@/lib/logger';

/**
 * ТЗ docx 19.11.26: «при редагуванні створеної раніше посилки мають бути доступні абсолютно
 * усі функції та вікна що і при створенні. Зокрема має бути можливим додати примітку
 * (відредагувати її) та додати фото».
 *
 * Нотатки посилки — нотатка Клієнта з форми замовлення (`parcels.client_note`) і записи
 * «Додати нотатку» (`parcel_status_history.is_note`). Тут Працівник додає нову нотатку (POST)
 * або виправляє текст наявної (PATCH). Друкуються вони у «Примітках» списку рейсу.
 */

const NOTE_MAX = 500;
/** Нотатка Клієнта з форми замовлення — колонка VarChar(150). */
const CLIENT_NOTE_MAX = 150;

function cleanText(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
}

async function loadParcel(id: string) {
  return prisma.parcel.findFirst({ where: { id, deletedAt: null }, select: { id: true, status: true, clientNote: true } });
}

// POST /api/parcels/[id]/notes — { text } → нова нотатка.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });

  const parcel = await loadParcel(id);
  if (!parcel) return NextResponse.json({ error: 'Посилку не знайдено' }, { status: 404 });
  // ТЗ docx 03.11.26 (п.3): у завершеному рейсі — жодних змін.
  const locked = await lockIfParcelTripCompleted(id, guard.user.role);
  if (locked) return locked;

  const body: { text?: unknown } | null = await request.json().catch(() => null);
  const text = cleanText(body?.text);
  if (!text) return NextResponse.json({ error: 'Введіть текст примітки' }, { status: 400 });
  if (text.length > NOTE_MAX) return NextResponse.json({ error: `Примітка — не більше ${NOTE_MAX} знаків` }, { status: 400 });

  const entry = await prisma.parcelStatusHistory.create({
    data: { parcelId: id, status: parcel.status, changedById: guard.user.userId, notes: text, isNote: true },
    select: { id: true },
  });
  return NextResponse.json({ ok: true, id: entry.id }, { status: 201 });
}

// PATCH /api/parcels/[id]/notes — { entryId, text } → новий текст наявної нотатки.
// entryId = 'client' — нотатка Клієнта з форми замовлення.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });

  const parcel = await loadParcel(id);
  if (!parcel) return NextResponse.json({ error: 'Посилку не знайдено' }, { status: 404 });
  const locked = await lockIfParcelTripCompleted(id, guard.user.role);
  if (locked) return locked;

  const body: { entryId?: unknown; text?: unknown } | null = await request.json().catch(() => null);
  const entryId = typeof body?.entryId === 'string' ? body.entryId : '';
  const text = cleanText(body?.text);

  if (entryId === 'client') {
    if (text.length > CLIENT_NOTE_MAX) {
      return NextResponse.json({ error: `Нотатка Клієнта — не більше ${CLIENT_NOTE_MAX} знаків` }, { status: 400 });
    }
    await prisma.parcel.update({ where: { id }, data: { clientNote: text || null } });
    logger.audit('parcel.note_edited', { parcelId: id, userId: guard.user.userId, entry: 'client' });
    return NextResponse.json({ ok: true });
  }

  if (!isUuid(entryId)) return NextResponse.json({ error: 'Невалідна нотатка' }, { status: 400 });
  const entry = await prisma.parcelStatusHistory.findFirst({
    where: { id: entryId, parcelId: id, isNote: true },
    select: { id: true },
  });
  if (!entry) return NextResponse.json({ error: 'Нотатку не знайдено' }, { status: 404 });
  if (text.length > NOTE_MAX) return NextResponse.json({ error: `Примітка — не більше ${NOTE_MAX} знаків` }, { status: 400 });

  if (!text) {
    // Порожній текст — нотатку прибрано (у списку рейсу її більше немає).
    await prisma.parcelStatusHistory.delete({ where: { id: entryId } });
  } else {
    await prisma.parcelStatusHistory.update({ where: { id: entryId }, data: { notes: text } });
  }
  logger.audit('parcel.note_edited', { parcelId: id, userId: guard.user.userId, entry: entryId, removed: !text });
  return NextResponse.json({ ok: true });
}
