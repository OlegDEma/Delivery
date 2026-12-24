import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/auth/guards';
import { isUuid } from '@/lib/validators';
import { createTtnForParcel, planTtn } from '@/lib/nova-poshta/ttn';

// ТЗ docx 23.12.26 (п.5): ТТН створює будь-який Працівник і ПІСЛЯ завершення поїздки (саме тоді
// посилка «На складі у Львові»), тому блокування завершеної поїздки тут не діє.

/** Кілька послідовних запитів до НП — даємо їм завершитись (не обірвати створення накладної). */
export const maxDuration = 60;

/** GET ?parcelId=… — які дані підуть у накладну і чого бракує. */
export async function GET(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const sp = request.nextUrl.searchParams;
  const parcelId = sp.get('parcelId') ?? '';
  if (!isUuid(parcelId)) return NextResponse.json({ error: 'Невалідний parcelId' }, { status: 400 });
  const plan = await planTtn(parcelId, sp.get('settlementRef'));
  if (!plan) return NextResponse.json({ error: 'Посилку не знайдено' }, { status: 404 });
  return NextResponse.json({ ...plan, canConfigure: guard.user.role === 'super_admin' });
}

/** POST { parcelId, settlementRef? } — створити ТТН, прикріпити номер, статус «На Новій пошті». */
export async function POST(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;
  const body = await request.json().catch(() => null) as { parcelId?: unknown; settlementRef?: unknown } | null;
  const parcelId = typeof body?.parcelId === 'string' ? body.parcelId : '';
  if (!isUuid(parcelId)) return NextResponse.json({ error: 'Невалідний parcelId' }, { status: 400 });
  const result = await createTtnForParcel(
    parcelId, guard.user.userId, typeof body?.settlementRef === 'string' ? body.settlementRef : null,
  );
  if (!result.ok) {
    return NextResponse.json({ error: result.error, settlementOptions: result.settlementOptions ?? [] }, { status: result.status });
  }
  return NextResponse.json(result, { status: 201 });
}
