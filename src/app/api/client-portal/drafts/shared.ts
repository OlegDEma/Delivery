import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth/guards';

/**
 * ТЗ docx 27.11.26: «Мої чернетки» — лише для самого Клієнта (свої чернетки).
 * Payload — стан форми «Нове замовлення»; обмежуємо розмір, щоб не складати в БД будь-що.
 */
export const DRAFT_MAX_BYTES = 20_000;

export async function requireClient(): Promise<{ ok: true; userId: string } | { ok: false; response: NextResponse }> {
  const auth = await requireAuth();
  if (!auth.ok) return auth;
  if (auth.user.role !== 'client') {
    return { ok: false, response: NextResponse.json({ error: 'Чернетки — лише для Клієнта' }, { status: 403 }) };
  }
  return { ok: true, userId: auth.user.userId };
}

/** Перевіряє тіло { payload: {...} }; повертає payload або відповідь з помилкою. */
export async function readDraftPayload(request: Request): Promise<Record<string, unknown> | NextResponse> {
  const text = await request.text();
  if (text.length > DRAFT_MAX_BYTES) {
    return NextResponse.json({ error: 'Чернетка завелика' }, { status: 413 });
  }
  let body: unknown;
  try { body = JSON.parse(text); } catch { return NextResponse.json({ error: 'Очікується JSON' }, { status: 400 }); }
  const payload = (body as { payload?: unknown })?.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return NextResponse.json({ error: 'Порожня чернетка' }, { status: 400 });
  }
  return payload as Record<string, unknown>;
}

/** Короткий опис чернетки для списку «Мої чернетки» (без зайвих персональних даних). */
export function draftSummary(payload: unknown): { direction: string; receiverName: string; receiverCity: string; receiverCountry: string } {
  const p = (payload ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : '');
  return {
    direction: str('direction'),
    receiverName: [str('receiverLastName'), str('receiverFirstName')].filter(Boolean).join(' '),
    receiverCity: str('receiverCity'),
    receiverCountry: str('receiverCountry'),
  };
}
