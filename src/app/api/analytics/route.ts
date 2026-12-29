import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireRole } from '@/lib/auth/guards';
import { ADMIN_ROLES } from '@/lib/constants/roles';
import { Prisma } from '@/generated/prisma/client';

export async function GET() {
  const guard = await requireRole(ADMIN_ROLES);
  if (!guard.ok) return guard.response;

  const now = new Date();
  const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);

  // ТЗ docx 27.12.26 (п.4): усі посилки й так потрібні для «Топ клієнтів», тож порівняння
  // місяців і динаміку рахуємо з них — замість 18 окремих запитів до бази.
  const [allParcels, thisMonthClients, lastMonthClients] = await Promise.all([
    prisma.parcel.findMany({
      where: { deletedAt: null },
      select: { senderId: true, receiverId: true, totalCost: true, totalWeight: true, createdAt: true, isPaid: true },
    }),
    prisma.client.count({ where: { deletedAt: null, createdAt: { gte: thisMonthStart } } }),
    prisma.client.count({ where: { deletedAt: null, createdAt: { gte: lastMonthStart, lte: lastMonthEnd } } }),
  ]);

  /** Посилки, створені в періоді: кількість, оплачена сума, вага (Decimal — без похибок). */
  function periodTotals(from: Date, to?: Date) {
    let parcels = 0;
    let revenue = new Prisma.Decimal(0);
    let weight = new Prisma.Decimal(0);
    for (const p of allParcels) {
      if (p.createdAt < from || (to && p.createdAt > to)) continue;
      parcels++;
      if (p.isPaid && p.totalCost) revenue = revenue.plus(p.totalCost);
      if (p.totalWeight) weight = weight.plus(p.totalWeight);
    }
    return { parcels, revenue: Number(revenue), weight: Number(weight) };
  }
  const thisMonth = periodTotals(thisMonthStart);
  const lastMonth = periodTotals(lastMonthStart, lastMonthEnd);

  // Top clients (by number of parcels, all time)
  const clientStats = new Map<string, { count: number; totalCost: number; totalWeight: number }>();
  for (const p of allParcels) {
    for (const cid of [p.senderId, p.receiverId]) {
      const existing = clientStats.get(cid) || { count: 0, totalCost: 0, totalWeight: 0 };
      existing.count++;
      existing.totalCost += Number(p.totalCost) || 0;
      existing.totalWeight += Number(p.totalWeight) || 0;
      clientStats.set(cid, existing);
    }
  }

  const topClientIds = Array.from(clientStats.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 10)
    .map(([id]) => id);

  const topClientsData = await prisma.client.findMany({
    where: { id: { in: topClientIds } },
    select: { id: true, firstName: true, lastName: true, phone: true },
  });

  const topClients = topClientIds.map(id => {
    const client = topClientsData.find(c => c.id === id);
    const stats = clientStats.get(id)!;
    return {
      id,
      name: client ? `${client.lastName} ${client.firstName}` : 'Невідомий',
      phone: client?.phone || '',
      parcelsCount: stats.count,
      totalCost: Math.round(stats.totalCost * 100) / 100,
      totalWeight: Math.round(stats.totalWeight * 100) / 100,
    };
  });

  // Trip capacity
  const activeTrips = await prisma.trip.findMany({
    where: { status: { in: ['planned', 'in_progress'] } },
    include: {
      assignedCourier: { select: { fullName: true } },
      parcels: { select: { totalWeight: true, totalPlacesCount: true } },
    },
    orderBy: { departureDate: 'asc' },
  });

  const tripCapacity = activeTrips.map(t => {
    const currentWeight = t.parcels.reduce((s, p) => s + (Number(p.totalWeight) || 0), 0);
    const currentPlaces = t.parcels.reduce((s, p) => s + p.totalPlacesCount, 0);
    const maxWeight = Number(t.maxWeight) || 1500; // default 1500 kg
    return {
      id: t.id,
      country: t.country,
      direction: t.direction,
      departureDate: t.departureDate,
      status: t.status,
      courier: t.assignedCourier?.fullName || null,
      parcelsCount: t.parcels.length,
      currentWeight: Math.round(currentWeight * 10) / 10,
      currentPlaces,
      maxWeight,
      usagePercent: Math.round((currentWeight / maxWeight) * 100),
    };
  });

  // Monthly breakdown — last 6 months
  const monthly: { month: string; parcels: number; revenue: number }[] = [];
  for (let i = 5; i >= 0; i--) {
    const mStart = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const mEnd = new Date(now.getFullYear(), now.getMonth() - i + 1, 0, 23, 59, 59);
    const totals = periodTotals(mStart, mEnd);
    const ym = `${mStart.getFullYear()}-${String(mStart.getMonth() + 1).padStart(2, '0')}`;
    monthly.push({
      month: ym,
      parcels: totals.parcels,
      revenue: Math.round(totals.revenue * 100) / 100,
    });
  }

  return NextResponse.json({
    comparison: {
      thisMonth: {
        parcels: thisMonth.parcels,
        revenue: thisMonth.revenue,
        clients: thisMonthClients,
        weight: thisMonth.weight,
      },
      lastMonth: {
        parcels: lastMonth.parcels,
        revenue: lastMonth.revenue,
        clients: lastMonthClients,
        weight: lastMonth.weight,
      },
    },
    topClients,
    tripCapacity,
    monthly,
  });
}
