'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { STATUS_LABELS, STATUS_COLORS, type ParcelStatusType } from '@/lib/constants/statuses';
import { formatCurrency, formatAmount, formatWeight } from '@/lib/utils/format';
import { parcelParties } from '@/lib/parcels/party-snapshot';
import { parcelNumberWithJourney } from '@/lib/parcels/display-number';
import { TRIP_STATUS_LABELS } from '@/lib/trips/schedule';

interface WarehouseParcel {
  id: string;
  internalNumber: string; journeyNumber?: number | null;
  totalWeight: number | null;
  totalPlacesCount: number;
  // ТЗ docx 26.07.26 (п.1): статус потрібен parcelParties, щоб брати знімок для accepted+.
  status: string;
  receiver: { firstName: string; lastName: string; phone: string };
  receiverAddress: { city: string } | null;
  // ТЗ docx 26.07.26 (п.1): знімок сторін для accepted+ (див. parcelParties).
  senderSnapshot: unknown;
  receiverSnapshot: unknown;
}

interface CourierUser {
  id: string;
  fullName: string;
  role: string;
}

interface CourierReport {
  courier: CourierUser;
  parcelCount: number;
  totalWeight: number;
  totalCost: number;
}

interface TripData {
  id: string;
  departureDate: string;
  country: string;
  direction: string;
  status: string;
  assignedCourier: { fullName: string } | null;
  _count: { parcels: number };
}

interface TripReport {
  trip: TripData;
  parcels: {
    id: string;
    internalNumber: string; journeyNumber?: number | null;
    status: ParcelStatusType;
    totalWeight: number | null;
  }[];
  totalWeight: number;
  statusBreakdown: Record<string, number>;
}

interface FinancialReport {
  range: { from: string; to: string };
  totals: {
    parcelsTotal: number;
    parcelsPaid: number;
    parcelsUnpaid: number;
    revenue: number;
    pending: number;
    totalBilled: number;
  };
  byDirection: Array<{ direction: string; count: number; revenue: number; totalWeight: number }>;
  byCountry: Array<{ country: string; count: number; revenue: number }>;
  cashByMethod: Array<{ currency: string; paymentMethod: string; amount: number; count: number }>;
  cashByType: Array<{ currency: string; paymentType: string; amount: number; count: number }>;
  dailySeries: Array<{ day: string; count: number; revenue: number }>;
}

const DIRECTION_LABELS: Record<string, string> = {
  eu_to_ua: 'ЄС → Україна',
  ua_to_eu: 'Україна → ЄС',
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Готівка',
  card: 'Картка',
  bank_transfer: 'Переказ',
  crypto: 'Крипто',
};

const PAYMENT_TYPE_LABELS: Record<string, string> = {
  income: 'Дохід',
  expense: 'Витрата',
  refund: 'Повернення',
};

function todayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function firstOfMonthYmd(): string {
  return todayYmd().slice(0, 8) + '01';
}

export default function ReportsPage() {
  const [activeTab, setActiveTab] = useState('warehouse');

  // Warehouse tab
  const [warehouseParcels, setWarehouseParcels] = useState<WarehouseParcel[]>([]);
  const [warehouseLoading, setWarehouseLoading] = useState(false);

  // Courier tab
  const [courierReports, setCourierReports] = useState<CourierReport[]>([]);
  const [courierLoading, setCourierLoading] = useState(false);

  // Trip tab
  const [tripReports, setTripReports] = useState<TripReport[]>([]);
  const [tripLoading, setTripLoading] = useState(false);

  // Finance tab
  const [finFrom, setFinFrom] = useState(firstOfMonthYmd());
  const [finTo, setFinTo] = useState(todayYmd());
  const [finReport, setFinReport] = useState<FinancialReport | null>(null);
  const [finLoading, setFinLoading] = useState(false);

  useEffect(() => {
    if (activeTab === 'warehouse') fetchWarehouse();
    else if (activeTab === 'courier') fetchCouriers();
    else if (activeTab === 'trip') fetchTrips();
    else if (activeTab === 'finance' && !finReport) fetchFinance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  async function fetchFinance() {
    setFinLoading(true);
    const res = await fetch(`/api/reports/financial?from=${finFrom}&to=${finTo}`);
    if (res.ok) {
      const data = await res.json();
      setFinReport(data);
    }
    setFinLoading(false);
  }

  function exportFinanceExcel() {
    window.location.href = `/api/reports/financial?from=${finFrom}&to=${finTo}&format=xlsx`;
  }

  async function fetchWarehouse() {
    setWarehouseLoading(true);
    const res = await fetch('/api/parcels?status=at_lviv_warehouse&limit=100');
    if (res.ok) {
      const data = await res.json();
      setWarehouseParcels(data.parcels || []);
    }
    setWarehouseLoading(false);
  }

  async function fetchCouriers() {
    setCourierLoading(true);
    const usersRes = await fetch('/api/users');
    if (!usersRes.ok) { setCourierLoading(false); return; }
    const users: CourierUser[] = await usersRes.json();
    const couriers = users.filter((u: CourierUser) => u.role === 'driver_courier');

    const reports: CourierReport[] = [];
    for (const courier of couriers) {
      const parcelsRes = await fetch(`/api/parcels?courierId=${courier.id}&limit=100`);
      if (parcelsRes.ok) {
        const data = await parcelsRes.json();
        const parcels = data.parcels || [];
        const totalWeight = parcels.reduce((s: number, p: { totalWeight: number | null }) => s + (Number(p.totalWeight) || 0), 0);
        const totalCost = parcels.reduce((s: number, p: { calculatedCost: number | null }) => s + (Number(p.calculatedCost) || 0), 0);
        reports.push({
          courier,
          parcelCount: parcels.length,
          totalWeight,
          totalCost,
        });
      }
    }
    setCourierReports(reports);
    setCourierLoading(false);
  }

  async function fetchTrips() {
    setTripLoading(true);
    const tripsRes = await fetch('/api/trips');
    if (!tripsRes.ok) { setTripLoading(false); return; }
    const trips: TripData[] = await tripsRes.json();

    const reports: TripReport[] = [];
    // ТЗ docx 23.12.26 (п.2): список рейсів тепер містить усі майбутні — для звіту беремо 20
    // найближчих до сьогодні (а не 20 найдальших у майбутньому).
    const now = Date.now();
    const nearestTrips = [...trips]
      .sort((a, b) => Math.abs(new Date(a.departureDate).getTime() - now) - Math.abs(new Date(b.departureDate).getTime() - now))
      .slice(0, 20)
      .sort((a, b) => new Date(b.departureDate).getTime() - new Date(a.departureDate).getTime());
    for (const trip of nearestTrips) {
      const parcelsRes = await fetch(`/api/parcels?tripId=${trip.id}&limit=100`);
      if (parcelsRes.ok) {
        const data = await parcelsRes.json();
        const parcels = data.parcels || [];
        const totalWeight = parcels.reduce((s: number, p: { totalWeight: number | null }) => s + (Number(p.totalWeight) || 0), 0);
        const statusBreakdown: Record<string, number> = {};
        parcels.forEach((p: { status: string }) => {
          statusBreakdown[p.status] = (statusBreakdown[p.status] || 0) + 1;
        });
        reports.push({ trip, parcels, totalWeight, statusBreakdown });
      }
    }
    setTripReports(reports);
    setTripLoading(false);
  }

  const warehouseTotalWeight = warehouseParcels.reduce((s, p) => s + (Number(p.totalWeight) || 0), 0);

  return (
    <div>
      <h1 className="text-2xl font-bold mb-4">Звіти</h1>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as string)}>
        <TabsList className="mb-4">
          <TabsTrigger value="warehouse">По складу</TabsTrigger>
          <TabsTrigger value="courier">По кур&apos;єру</TabsTrigger>
          <TabsTrigger value="trip">По рейсу</TabsTrigger>
          <TabsTrigger value="finance">Фінанси</TabsTrigger>
        </TabsList>

        {/* Warehouse tab */}
        <TabsContent value="warehouse">
          {warehouseLoading ? (
            <div className="text-center py-12 text-gray-500">Завантаження...</div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-4 mb-4">
                <Card>
                  <CardContent className="p-4">
                    <div className="text-2xl font-bold">{warehouseParcels.length}</div>
                    <div className="text-sm text-gray-500">Посилок на складі</div>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <div className="text-2xl font-bold">{formatWeight(warehouseTotalWeight)}</div>
                    <div className="text-sm text-gray-500">Загальна вага</div>
                  </CardContent>
                </Card>
              </div>

              <div className="bg-white rounded-lg border divide-y">
                {warehouseParcels.map(p => {
                  const pt = parcelParties(p);
                  return (
                  <div key={p.id} className="p-3 flex items-center justify-between">
                    <div>
                      <span className="font-mono text-sm font-medium">{parcelNumberWithJourney(p.internalNumber, p.journeyNumber)}</span>
                      <span className="text-sm text-gray-500 ml-2">
                        {pt.receiver.lastName} {pt.receiver.firstName}
                      </span>
                      {pt.receiver.address && (
                        <span className="text-xs text-gray-400 ml-2">{pt.receiver.address.city}</span>
                      )}
                    </div>
                    <div className="text-sm text-gray-600">
                      {p.totalWeight ? formatWeight(Number(p.totalWeight)) : '—'} | {p.totalPlacesCount} м.
                    </div>
                  </div>
                  );
                })}
                {warehouseParcels.length === 0 && (
                  <div className="text-center py-8 text-gray-500">Немає посилок на складі</div>
                )}
              </div>
            </>
          )}
        </TabsContent>

        {/* Courier tab */}
        <TabsContent value="courier">
          {courierLoading ? (
            <div className="text-center py-12 text-gray-500">Завантаження...</div>
          ) : (
            <div className="space-y-4">
              {courierReports.map(r => (
                <Card key={r.courier.id}>
                  <CardHeader className="py-3 px-4">
                    <CardTitle className="text-base">{r.courier.fullName}</CardTitle>
                  </CardHeader>
                  <CardContent className="px-4 pb-4 pt-0">
                    <div className="grid grid-cols-3 gap-4 text-center">
                      <div>
                        <div className="text-xl font-bold">{r.parcelCount}</div>
                        <div className="text-xs text-gray-500">Посилок</div>
                      </div>
                      <div>
                        <div className="text-xl font-bold">{r.totalWeight.toFixed(1)}</div>
                        <div className="text-xs text-gray-500">Вага (кг)</div>
                      </div>
                      <div>
                        <div className="text-xl font-bold">{formatAmount(r.totalCost)}</div>
                        <div className="text-xs text-gray-500">Вартість (EUR)</div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
              {courierReports.length === 0 && (
                <div className="text-center py-8 text-gray-500">Немає даних</div>
              )}
            </div>
          )}
        </TabsContent>

        {/* Trip tab */}
        <TabsContent value="trip">
          {tripLoading ? (
            <div className="text-center py-12 text-gray-500">Завантаження...</div>
          ) : (
            <div className="space-y-4">
              {tripReports.map(r => (
                <Card key={r.trip.id}>
                  <CardHeader className="py-3 px-4">
                    <div className="flex items-center justify-between">
                      <CardTitle className="text-base">
                        {r.trip.country} | {new Date(r.trip.departureDate).toLocaleDateString('uk-UA')}
                      </CardTitle>
                      {/* ТЗ docx 27.11.26: статус рейсу — українською (раніше — код «in_progress»). */}
                      <Badge className="text-xs">{TRIP_STATUS_LABELS[r.trip.status as keyof typeof TRIP_STATUS_LABELS] ?? r.trip.status}</Badge>
                    </div>
                    {r.trip.assignedCourier && (
                      <div className="text-xs text-gray-500">{r.trip.assignedCourier.fullName}</div>
                    )}
                  </CardHeader>
                  <CardContent className="px-4 pb-4 pt-0">
                    <div className="grid grid-cols-2 gap-4 text-center mb-3">
                      <div>
                        <div className="text-xl font-bold">{r.parcels.length}</div>
                        <div className="text-xs text-gray-500">Посилок</div>
                      </div>
                      <div>
                        <div className="text-xl font-bold">{r.totalWeight.toFixed(1)}</div>
                        <div className="text-xs text-gray-500">Вага (кг)</div>
                      </div>
                    </div>
                    {Object.keys(r.statusBreakdown).length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {Object.entries(r.statusBreakdown).map(([status, count]) => (
                          <Badge
                            key={status}
                            className={`text-xs ${STATUS_COLORS[status as ParcelStatusType] || 'bg-gray-100 text-gray-700'}`}
                          >
                            {STATUS_LABELS[status as ParcelStatusType] || status}: {count}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))}
              {tripReports.length === 0 && (
                <div className="text-center py-8 text-gray-500">Немає рейсів</div>
              )}
            </div>
          )}
        </TabsContent>

        {/* Finance tab */}
        <TabsContent value="finance">
          <Card className="mb-4">
            <CardContent className="p-4">
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto_auto] gap-3 items-end">
                <div>
                  <Label htmlFor="fin-from" className="text-xs">Від</Label>
                  <Input id="fin-from" type="date" value={finFrom} onChange={(e) => setFinFrom(e.target.value)} />
                </div>
                <div>
                  <Label htmlFor="fin-to" className="text-xs">До</Label>
                  <Input id="fin-to" type="date" value={finTo} onChange={(e) => setFinTo(e.target.value)} />
                </div>
                <Button onClick={fetchFinance} disabled={finLoading}>
                  {finLoading ? 'Завантаження...' : 'Оновити'}
                </Button>
                <Button variant="outline" onClick={exportFinanceExcel} disabled={!finReport}>
                  Експорт Excel
                </Button>
              </div>
            </CardContent>
          </Card>

          {finLoading && !finReport ? (
            <div className="text-center py-12 text-gray-500">Завантаження...</div>
          ) : !finReport ? (
            <div className="text-center py-12 text-gray-500">Оберіть період і натисніть «Оновити»</div>
          ) : (
            <div className="space-y-4">
              {/* Totals */}
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                <Card>
                  <CardContent className="p-4">
                    <div className="text-2xl font-bold">{finReport.totals.parcelsTotal}</div>
                    <div className="text-xs text-gray-500">Всього посилок</div>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <div className="text-2xl font-bold">{finReport.totals.parcelsPaid}</div>
                    <div className="text-xs text-gray-500">Оплачено</div>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <div className="text-2xl font-bold">{finReport.totals.parcelsUnpaid}</div>
                    <div className="text-xs text-gray-500">Не оплачено</div>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <div className="text-2xl font-bold text-green-600">{formatCurrency(finReport.totals.revenue)}</div>
                    <div className="text-xs text-gray-500">Надходження</div>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <div className={`text-2xl font-bold ${finReport.totals.pending > 0 ? 'text-red-600' : 'text-gray-400'}`}>
                      {formatCurrency(finReport.totals.pending)}
                    </div>
                    <div className="text-xs text-gray-500">В очікуванні</div>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-4">
                    <div className="text-2xl font-bold">{formatCurrency(finReport.totals.totalBilled)}</div>
                    <div className="text-xs text-gray-500">Виставлено всього</div>
                  </CardContent>
                </Card>
              </div>

              {/* By direction */}
              <Card>
                <CardHeader className="py-3 px-4">
                  <CardTitle className="text-base">По напрямках</CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 pt-0">
                  {finReport.byDirection.length === 0 ? (
                    <div className="text-sm text-gray-500">Немає даних</div>
                  ) : (
                    <div className="divide-y">
                      {finReport.byDirection.map((d) => (
                        <div key={d.direction} className="py-2 flex items-center justify-between text-sm">
                          <span>{DIRECTION_LABELS[d.direction] || d.direction}</span>
                          <span className="text-gray-600">
                            {d.count} шт · {formatWeight(d.totalWeight)} · <span className="font-medium text-gray-900">{formatCurrency(d.revenue)}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* By country */}
              <Card>
                <CardHeader className="py-3 px-4">
                  <CardTitle className="text-base">По країнах</CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 pt-0">
                  {finReport.byCountry.length === 0 ? (
                    <div className="text-sm text-gray-500">Немає даних</div>
                  ) : (
                    <div className="divide-y">
                      {finReport.byCountry.map((c) => (
                        <div key={c.country} className="py-2 flex items-center justify-between text-sm">
                          <span>{c.country}</span>
                          <span className="text-gray-600">
                            {c.count} шт · <span className="font-medium text-gray-900">{formatCurrency(c.revenue)}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Cash by method */}
              <Card>
                <CardHeader className="py-3 px-4">
                  <CardTitle className="text-base">Каса — за методом оплати</CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 pt-0">
                  {finReport.cashByMethod.length === 0 ? (
                    <div className="text-sm text-gray-500">Немає даних</div>
                  ) : (
                    <div className="divide-y">
                      {finReport.cashByMethod.map((c, i) => (
                        <div key={i} className="py-2 flex items-center justify-between text-sm">
                          <span>
                            {PAYMENT_METHOD_LABELS[c.paymentMethod] || c.paymentMethod}
                            <span className="text-xs text-gray-400 ml-1">({c.count})</span>
                          </span>
                          <span className="font-medium">{formatCurrency(c.amount, c.currency)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Cash by type */}
              <Card>
                <CardHeader className="py-3 px-4">
                  <CardTitle className="text-base">Каса — за типом</CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 pt-0">
                  {finReport.cashByType.length === 0 ? (
                    <div className="text-sm text-gray-500">Немає даних</div>
                  ) : (
                    <div className="divide-y">
                      {finReport.cashByType.map((c, i) => (
                        <div key={i} className="py-2 flex items-center justify-between text-sm">
                          <span>
                            {PAYMENT_TYPE_LABELS[c.paymentType] || c.paymentType}
                            <span className="text-xs text-gray-400 ml-1">({c.count})</span>
                          </span>
                          <span className="font-medium">{formatCurrency(c.amount, c.currency)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Daily series */}
              <Card>
                <CardHeader className="py-3 px-4">
                  <CardTitle className="text-base">По днях</CardTitle>
                </CardHeader>
                <CardContent className="px-4 pb-4 pt-0">
                  {finReport.dailySeries.length === 0 ? (
                    <div className="text-sm text-gray-500">Немає даних</div>
                  ) : (
                    <div className="divide-y max-h-96 overflow-y-auto">
                      {finReport.dailySeries.map((d) => (
                        <div key={d.day} className="py-2 flex items-center justify-between text-sm">
                          <span className="font-mono text-xs text-gray-600">{d.day}</span>
                          <span className="text-gray-600">
                            {d.count} шт · <span className="font-medium text-gray-900">{formatCurrency(d.revenue)}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
