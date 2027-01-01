import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireRole } from '@/lib/auth/guards';
import { LOGISTICS_ROLES, ROLES } from "@/lib/constants/roles";

/**
 * ТЗ docx 08.08.26 (v12): RouteTask = «адреса на маршруті» поїздки. Може бути:
 *  • привʼязана до посилки (parcelId) — з посилки поїздки;
 *  • ручна (manual*) — довільна адреса, додана Водієм вручну (copy/paste).
 * taskDate = у якому листі адреса. NULL = ще в ЗАГАЛЬНОМУ списку (не в листі).
 */

// GET /api/route-tasks?journeyId=xxx — усі задачі рейсів поїздки (для дато-листів + ручні).
export async function GET(request: NextRequest) {
  const guard = await requireRole(LOGISTICS_ROLES);
  if (!guard.ok) return guard.response;

  const journeyId = new URL(request.url).searchParams.get('journeyId');
  if (!journeyId) return NextResponse.json({ error: 'journeyId обовʼязковий' }, { status: 400 });

  const trips = await prisma.trip.findMany({ where: { journeyId }, select: { id: true } });
  const tripIds = trips.map((t) => t.id);
  if (tripIds.length === 0) return NextResponse.json([]);

  const tasks = await prisma.routeTask.findMany({
    where: { tripId: { in: tripIds } },
    orderBy: [{ taskDate: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true, tripId: true, parcelId: true, taskDate: true, taskType: true,
      status: true, failureReason: true, sortOrder: true, createdAt: true,
      addressText: true, postalCode: true,
      manualName: true, manualPhone: true, manualDirection: true, manualCity: true,
      manualStreet: true, manualBuilding: true, manualFirstName: true, manualLastName: true,
      manualClientStatus: true,
      routeSheetId: true,
      // ТЗ docx 11.09.26: номер посилки, створеної з цієї ручної адреси.
      createdParcelId: true,
      createdParcel: { select: { id: true, internalNumber: true, journeyNumber: true, isPaid: true, paymentInUkraine: true } },
    },
  });
  return NextResponse.json(tasks);
}

export async function POST(request: NextRequest) {
  const guard = await requireRole(LOGISTICS_ROLES);
  if (!guard.ok) return guard.response;

  let body;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: 'Очікується JSON body' }, { status: 400 }); }

  // ── Режим 1: ручна адреса (без посилки) → у ЗАГАЛЬНИЙ список (taskDate=null). ──
  if (body.manual) {
    const journeyId = body.journeyId;
    if (!journeyId) return NextResponse.json({ error: 'journeyId обовʼязковий' }, { status: 400 });
    const trip = await prisma.trip.findFirst({ where: { journeyId }, orderBy: { direction: 'asc' }, select: { id: true } });
    if (!trip) return NextResponse.json({ error: 'Рейси поїздки не знайдено' }, { status: 404 });
    // ТЗ docx 30.08.26: адреса приходить окремими полями (вулиця + номер будинку),
    // ПІБ — окремо прізвище та імʼя. Зводимо їх у legacy-поля addressText/manualName,
    // щоб старі записи й вигляди списку працювали без змін.
    const street = String(body.manualStreet ?? '').trim();
    const building = String(body.manualBuilding ?? '').trim();
    const lastName = String(body.manualLastName ?? '').trim();
    const firstName = String(body.manualFirstName ?? '').trim();
    const composedAddress = [street, building].filter(Boolean).join(' ');
    const composedName = [lastName, firstName].filter(Boolean).join(' ');
    const city = String(body.manualCity ?? "").trim();
    const postal = String(body.postalCode ?? "").trim();
    const addressText = String(body.addressText ?? composedAddress).trim();
    // ТЗ docx 02.09.26: вулиця НЕ обовʼязкова — клієнт заповнював лише індекс і місто,
    // а кнопка «Додати» була заблокована і адреса не створювалась. Достатньо, щоб
    // була бодай одна складова адреси.
    if (!addressText && !city && !postal) {
      return NextResponse.json({ error: "Вкажіть хоча б місто, індекс або вулицю" }, { status: 400 });
    }
    // ТЗ docx 11.09.26 (п.1): статус клієнта — ОБОВʼЯЗКОВО.
    const clientStatus = String(body.clientStatus ?? "").trim();
    if (!["sender", "receiver", "passenger"].includes(clientStatus)) {
      return NextResponse.json({ error: "Оберіть статус клієнта (Відправник, Отримувач або Пасажир)" }, { status: 400 });
    }
    await prisma.routeTask.create({
      data: {
        tripId: trip.id, taskType: 'delivery', taskDate: null,
        addressText: addressText || null,
        postalCode: body.postalCode ? String(body.postalCode).trim() : null,
        manualCity: body.manualCity ? String(body.manualCity).trim() : null,
        manualName: (body.manualName ? String(body.manualName).trim() : composedName) || null,
        manualPhone: body.manualPhone ? String(body.manualPhone).trim() : null,
        manualDirection: body.manualDirection ? String(body.manualDirection).trim() : null,
        manualStreet: street || null,
        manualBuilding: building || null,
        manualLastName: lastName || null,
        manualFirstName: firstName || null,
        // ТЗ docx 03.09.26: статус клієнта показуємо у другому рядку запису.
        manualClientStatus: clientStatus,
      },
    });
    return NextResponse.json({ created: 1 }, { status: 201 });
  }

  // ── Режим 2: покласти обрані адреси у Маршрутний лист. ──
  // ТЗ docx 02.09.26: адреса лягає у КОНКРЕТНИЙ лист (routeSheetId), бо на одну дату
  // може бути кілька листів різних водіїв. Класти можна лише у СВІЙ лист.
  const parcelIds: string[] = Array.isArray(body.parcelIds) ? body.parcelIds : [];
  const taskIds: string[] = Array.isArray(body.taskIds) ? body.taskIds : [];
  const routeSheetId: string | null = body.routeSheetId ?? null;
  if (!routeSheetId) {
    return NextResponse.json({ error: "Оберіть Маршрутний лист" }, { status: 400 });
  }
  const sheet = await prisma.routeSheet.findUnique({
    where: { id: routeSheetId },
    select: { id: true, sheetDate: true, createdById: true, journeyId: true },
  });
  if (!sheet) return NextResponse.json({ error: "Маршрутний лист не знайдено" }, { status: 404 });
  if (guard.user.role !== ROLES.SUPER_ADMIN && sheet.createdById !== guard.user.userId) {
    return NextResponse.json({ error: "Це Маршрутний лист іншого водія" }, { status: 403 });
  }
  const taskDate = sheet.sheetDate;
  if (parcelIds.length === 0 && taskIds.length === 0) {
    return NextResponse.json({ error: 'Оберіть хоча б одну адресу' }, { status: 400 });
  }

  // Аудит 04.10.26: і посилки, і ручні адреси беремо ЛИШЕ з поїздки цього листа.
  // Раніше id приймались як є, тож запитом можна було затягнути в свій лист
  // адресу з чужої поїздки або з чужого Маршрутного листа.
  const journeyTripIds = (
    await prisma.trip.findMany({ where: { journeyId: sheet.journeyId }, select: { id: true } })
  ).map((t) => t.id);

  let created = 0;
  if (parcelIds.length) {
    const parcels = await prisma.parcel.findMany({
      where: { id: { in: parcelIds }, tripId: { in: journeyTripIds } },
      select: { id: true, tripId: true, direction: true, receiverAddressId: true, senderAddressId: true },
    });
    // ТЗ docx 27.12.26 (п.4): що вже є в листі — одним запитом, а не окремим на кожну посилку.
    const inSheet = new Set(
      (await prisma.routeTask.findMany({
        where: { routeSheetId, parcelId: { in: parcels.map((p) => p.id) } },
        select: { tripId: true, parcelId: true },
      })).map((t) => `${t.tripId}:${t.parcelId}`),
    );
    for (const p of parcels) {
      if (!p.tripId || inSheet.has(`${p.tripId}:${p.id}`)) continue;
      const taskType = p.direction === 'eu_to_ua' ? 'pickup' : 'delivery';
      const addressId = p.direction === 'eu_to_ua' ? p.senderAddressId : p.receiverAddressId;
      await prisma.routeTask.create({
        data: { tripId: p.tripId, parcelId: p.id, taskDate, routeSheetId, taskType, addressId: addressId ?? null },
      });
      created++;
    }
  }
  // Наявні ручні адреси (taskDate=null) → переміщуємо в лист (проставляємо дату).
  // ТЗ docx 03.09.26: після перенесення адреса за замовчуванням знову «Очікує».
  if (taskIds.length) {
    const r = await prisma.routeTask.updateMany({
      where: {
        id: { in: taskIds },
        tripId: { in: journeyTripIds },
        // Беремо лише адреси загального списку або зі СВОГО листа.
        ...(guard.user.role === ROLES.SUPER_ADMIN
          ? {}
          : { OR: [{ routeSheetId: null }, { routeSheet: { createdById: guard.user.userId } }] }),
      },
      data: { taskDate, routeSheetId, status: 'pending' },
    });
    created += r.count;
  }
  return NextResponse.json({ created }, { status: 201 });
}
