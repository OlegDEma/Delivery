import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isUuid } from '@/lib/validators/common';
import { requireClient, readDraftPayload } from '../shared';

type Ctx = { params: Promise<{ id: string }> };

/** Чернетка цього Клієнта (чужу — як неіснуючу). */
async function ownDraft(id: string, userId: string) {
  if (!isUuid(id)) return null;
  return prisma.clientOrderDraft.findFirst({ where: { id, profileId: userId } });
}

// GET /api/client-portal/drafts/[id] — відкрити чернетку у формі «Нове замовлення».
export async function GET(_request: NextRequest, { params }: Ctx) {
  const auth = await requireClient();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const draft = await ownDraft(id, auth.userId);
  if (!draft) return NextResponse.json({ error: 'Чернетку не знайдено' }, { status: 404 });
  return NextResponse.json({ id: draft.id, payload: draft.payload, updatedAt: draft.updatedAt });
}

// PUT /api/client-portal/drafts/[id] — оновити чернетку.
export async function PUT(request: NextRequest, { params }: Ctx) {
  const auth = await requireClient();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const draft = await ownDraft(id, auth.userId);
  if (!draft) return NextResponse.json({ error: 'Чернетку не знайдено' }, { status: 404 });
  const payload = await readDraftPayload(request);
  if (payload instanceof NextResponse) return payload;
  await prisma.clientOrderDraft.update({ where: { id: draft.id }, data: { payload: payload as object } });
  return NextResponse.json({ id: draft.id });
}

// DELETE /api/client-portal/drafts/[id]
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const auth = await requireClient();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const draft = await ownDraft(id, auth.userId);
  if (!draft) return NextResponse.json({ error: 'Чернетку не знайдено' }, { status: 404 });
  await prisma.clientOrderDraft.delete({ where: { id: draft.id } });
  return NextResponse.json({ ok: true });
}
