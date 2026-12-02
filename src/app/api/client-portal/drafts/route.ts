import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireClient, readDraftPayload, draftSummary } from './shared';

/** Скільки чернеток може тримати один Клієнт (захист від засмічення БД). */
const MAX_DRAFTS = 30;

// GET /api/client-portal/drafts — «Мої чернетки» (ТЗ docx 27.11.26).
export async function GET() {
  const auth = await requireClient();
  if (!auth.ok) return auth.response;
  const drafts = await prisma.clientOrderDraft.findMany({
    where: { profileId: auth.userId },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, payload: true, createdAt: true, updatedAt: true },
  });
  return NextResponse.json(drafts.map((d) => ({
    id: d.id, createdAt: d.createdAt, updatedAt: d.updatedAt, ...draftSummary(d.payload),
  })));
}

// POST /api/client-portal/drafts — зберегти нову чернетку.
export async function POST(request: NextRequest) {
  const auth = await requireClient();
  if (!auth.ok) return auth.response;
  const payload = await readDraftPayload(request);
  if (payload instanceof NextResponse) return payload;
  const count = await prisma.clientOrderDraft.count({ where: { profileId: auth.userId } });
  if (count >= MAX_DRAFTS) {
    return NextResponse.json({ error: `Чернеток уже ${MAX_DRAFTS} — видаліть непотрібні в «Моїх чернетках».` }, { status: 409 });
  }
  const draft = await prisma.clientOrderDraft.create({
    data: { profileId: auth.userId, payload: payload as object },
    select: { id: true },
  });
  return NextResponse.json(draft, { status: 201 });
}
