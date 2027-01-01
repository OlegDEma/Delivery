import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireStaff } from '@/lib/auth/guards';
import { isUuid } from '@/lib/validators/common';
import { parcelParties } from '@/lib/parcels/party-snapshot';
import { parcelNumberWithJourney } from '@/lib/parcels/display-number';

/**
 * ТЗ docx 30.12.26 (п.13): кілька посилок одному Отримувачу в ТОМУ САМОМУ рейсі — від того
 * самого чи від різних Відправників. Може впливати на ціну, тож кажемо про це Працівнику при
 * створенні й прийнятті посилки (Клієнт цього не бачить; ціну програма сама не змінює).
 *
 * GET /api/parcels/same-receiver?receiverId=…&tripId=…[&excludeId=…]
 */
export async function GET(request: NextRequest) {
  const guard = await requireStaff();
  if (!guard.ok) return guard.response;

  const q = request.nextUrl.searchParams;
  const receiverId = q.get('receiverId') ?? '';
  const tripId = q.get('tripId') ?? '';
  const excludeId = q.get('excludeId');
  if (!isUuid(receiverId) || !isUuid(tripId)) {
    return NextResponse.json({ error: 'receiverId і tripId обовʼязкові' }, { status: 400 });
  }

  const parcels = await prisma.parcel.findMany({
    where: {
      receiverId, tripId, deletedAt: null,
      status: { notIn: ['returned', 'refused'] },
      ...(excludeId && isUuid(excludeId) ? { id: { not: excludeId } } : {}),
    },
    orderBy: [{ journeyNumber: 'asc' }, { createdAt: 'asc' }],
    take: 50,
    select: {
      id: true, internalNumber: true, journeyNumber: true, status: true, senderId: true,
      senderSnapshot: true, receiverSnapshot: true,
      sender: { select: { firstName: true, lastName: true, middleName: true, phone: true } },
    },
  });

  return NextResponse.json({
    parcels: parcels.map((p) => {
      const { sender } = parcelParties(p);
      return {
        id: p.id,
        label: parcelNumberWithJourney(p.internalNumber, p.journeyNumber),
        senderId: p.senderId,
        senderName: [sender.lastName, sender.firstName].filter(Boolean).join(' '),
      };
    }),
  });
}
