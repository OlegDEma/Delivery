import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import type { PaymentMethod, CashPaymentType } from '@/generated/prisma/enums';
import { requireRole, requireStaff } from '@/lib/auth/guards';
import { PAYMENT_ACCEPT_ROLES } from '@/lib/constants/roles';
import { parseBody, acceptPaymentSchema } from '@/lib/validators';
import { isUuid } from '@/lib/validators/common';
import { logger } from '@/lib/logger';
import { lockIfTripCompleted } from '@/lib/trips/completed-lock';
import { formatAmount } from '@/lib/utils/format';
import { rateNote } from '@/lib/constants/rate-source';

// Payments within this tolerance (0.5 EUR / UAH) of totalCost are accepted
// without warning. Larger deviations are blocked unless caller passes
// { allowDeviation: true } — UI surfaces a confirm dialog for that.
const PAYMENT_TOLERANCE = 0.5;

// POST /api/parcels/[id]/payment — прийняти оплату.
// ТЗ docx 23.08.26: Водій теж має право приймати оплату (гроші бере на адресі).
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireRole(PAYMENT_ACCEPT_ROLES);
  if (!guard.ok) return guard.response;
  const userId = guard.user.userId;

  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Невалідний id' }, { status: 400 });

  const raw = await request.clone().json().catch(() => ({}));
  const allowDeviation = !!raw?.allowDeviation;

  const parsed = await parseBody(request, acceptPaymentSchema);
  if (parsed instanceof NextResponse) return parsed;
  const body = parsed;

  const parcel = await prisma.parcel.findFirst({ where: { id, deletedAt: null } });
  if (!parcel) {
    return NextResponse.json({ error: 'Посилку не знайдено' }, { status: 404 });
  }
  // ТЗ docx 03.11.26 (п.3): завершений рейс повністю заблоковано — жодних змін його даних.
  const lockedPay = await lockIfTripCompleted(parcel.tripId, guard.user.role);
  if (lockedPay) return lockedPay;

  // Reject duplicate payment — caller should DELETE existing one first.
  if (parcel.isPaid) {
    return NextResponse.json(
      { error: 'Посилка вже оплачена. Скасуйте попередню оплату, щоб прийняти нову.' },
      { status: 409 }
    );
  }

  // Compare payment amount against expected totalCost (when known). We only
  // validate for EUR since that's how totalCost is stored. For UAH payments
  // we skip the check (FX rate is outside this route's scope).
  if (
    !allowDeviation
    && body.currency === 'EUR'
    && parcel.totalCost != null
    && Number(parcel.totalCost) > 0
  ) {
    const expected = Number(parcel.totalCost);
    if (Math.abs(body.amount - expected) > PAYMENT_TOLERANCE) {
      return NextResponse.json(
        {
          error: `Сума оплати (${formatAmount(body.amount)} EUR) не співпадає з вартістю посилки (${formatAmount(expected)} EUR). Підтвердьте через allowDeviation, якщо це навмисно.`,
          expected,
          mismatch: true,
        },
        { status: 400 }
      );
    }
  }

  const method: PaymentMethod = body.paymentMethod;

  const cashEntry = await prisma.cashRegister.create({
    data: {
      parcelId: id,
      amount: body.amount,
      currency: body.currency,
      paymentMethod: method,
      paymentType: 'income' as CashPaymentType,
      description: body.description ?? null,
      receivedById: userId,
    },
  });

  await prisma.parcel.update({
    where: { id },
    data: {
      isPaid: true,
      paidAt: new Date(),
      paymentMethod: method,
    },
  });

  logger.audit('payment.accepted', {
    parcelId: id, amount: body.amount, currency: body.currency, userId,
  });

  return NextResponse.json({ success: true, cashEntry });
}

// DELETE /api/parcels/[id]/payment — скасувати оплату (ті самі ролі, що й приймають)
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireRole(PAYMENT_ACCEPT_ROLES);
  if (!guard.ok) return guard.response;
  const userId = guard.user.userId;

  const { id } = await params;

  const parcel = await prisma.parcel.findFirst({ where: { id, deletedAt: null } });
  if (!parcel) {
    return NextResponse.json({ error: 'Посилку не знайдено' }, { status: 404 });
  }
  // ТЗ docx 03.11.26 (п.3): завершений рейс повністю заблоковано — жодних змін його даних.
  const lockedCancel = await lockIfTripCompleted(parcel.tripId, guard.user.role);
  if (lockedCancel) return lockedCancel;

  // Per ТЗ: «Доставлено» — фінальний статус. Скасування оплати після доставки
  // створює неконсистентний стан (delivered + не оплачено). Блокуємо.
  if (parcel.status === 'delivered_ua' || parcel.status === 'delivered_eu') {
    return NextResponse.json(
      { error: 'Не можна скасувати оплату на доставленій посилці.' },
      { status: 409 }
    );
  }

  await prisma.$transaction([
    prisma.cashRegister.deleteMany({ where: { parcelId: id, paymentType: 'income' } }),
    prisma.parcel.update({ where: { id }, data: { isPaid: false, paidAt: null } }),
  ]);

  logger.audit('payment.cancelled', { parcelId: id, userId });

  return NextResponse.json({ success: true });
}

// GET /api/parcels/[id]/payment — payment history (any staff)
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;

  const { id } = await params;

  const entries = await prisma.cashRegister.findMany({
    where: { parcelId: id },
    include: {
      receivedBy: { select: { fullName: true } },
    },
    orderBy: { createdAt: 'desc' },
  });

  // ТЗ docx 30.12.26 (п.7): Суперадміну біля оплати — за яким курсом був рахунок, що їй передував.
  const invoices = guard.user.role === 'super_admin' && entries.length
    ? await prisma.smsLog.findMany({
        where: { parcelId: id, kind: 'invoice', status: { not: 'failed' }, fxRate: { not: null } },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true, fxRate: true, fxSource: true },
      })
    : [];
  return NextResponse.json(entries.map((e) => {
    const inv = invoices.find((i) => i.createdAt <= e.createdAt);
    return { ...e, rateNote: inv ? rateNote(inv.fxRate, inv.fxSource) : '' };
  }));
}
