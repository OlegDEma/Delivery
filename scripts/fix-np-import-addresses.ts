import { prisma } from '../src/lib/prisma';
import { waybillAddress } from '../src/lib/nova-poshta/cabinet-clients';
import { IMPORT_SOURCE_NOVA_POSHTA } from '../src/lib/constants/import-source';

/**
 * ТЗ docx 27.12.26 (п.3): перша версія перенесення записала адреси кур'єрської доставки одним
 * рядком («Тестова вул. 15 кв. 7» — усе в полі «Вулиця»). Розкладаємо на вулицю, будинок і квартиру.
 * Чіпаємо лише адреси перенесених клієнтів, які після перенесення ніхто не змінював.
 * Без --apply — тільки показує кількість (без імен і телефонів).
 */
const APPLY = process.argv.includes('--apply');

async function main() {
  const rows = await prisma.clientAddress.findMany({
    where: { client: { importSource: IMPORT_SOURCE_NOVA_POSHTA }, street: { not: null }, building: null },
    include: { client: { select: { importedAt: true } } },
  });
  let fixed = 0, edited = 0, unresolved = 0;
  for (const a of rows) {
    if (!a.client.importedAt || a.updatedAt.getTime() - a.client.importedAt.getTime() > 60_000) { edited++; continue; }
    const r = waybillAddress(a.city, a.street);
    if (!r || (!r.building && !r.npWarehouseNum)) { unresolved++; continue; }
    fixed++;
    if (!APPLY) continue;
    await prisma.clientAddress.update({
      where: { id: a.id },
      data: {
        street: r.street, building: r.building, apartment: r.apartment, npWarehouseNum: r.npWarehouseNum, landmark: r.landmark,
        deliveryMethod: r.npWarehouseNum ? 'np_warehouse' : 'address',
      },
    });
  }
  const total = await prisma.client.count({ where: { importSource: IMPORT_SOURCE_NOVA_POSHTA } });
  const cityOnly = await prisma.clientAddress.count({ where: { client: { importSource: IMPORT_SOURCE_NOVA_POSHTA }, street: null, npWarehouseNum: null } });
  console.log({ режим: APPLY ? 'ЗАПИС' : 'пробний прогін', перенесено: total, адресБезБудинку: rows.length, розкладеться: fixed, змінюваліВручну: edited, нерозпізнано: unresolved, лишеМісто: cityOnly });
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
