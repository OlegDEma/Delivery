import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { getNbuEurRate } from '@/lib/utils/nbu-rate';
import type { InvoiceRateSource } from '@/lib/constants/rate-source';

/**
 * Курс для рахунку в гривнях — на момент виставлення рахунку.
 *
 * ТЗ docx 30.12.26 (п.7), порядок джерел:
 *   1) готівковий курс ПРОДАЖУ євро у Львові — minfin.com.ua/ua/currency/lvov/eur/;
 *   2) недоступний → верхній курс (ПРОДАЖ) міжбанку — minfin.com.ua/ua/currency/mb/eur/;
 *   3) недоступний → курс НБУ.
 * Якщо недоступне все — резервний курс із «Реквізитів для рахунку» (uahPerEur) → 42.
 * (Раніше, ТЗ 04.11.26 п.7, першим був готівковий курс ПриватБанку.)
 *
 * Відкритого API для цих сторінок немає, тож читаємо число зі сторінки. Кеш — лише хвилина:
 * щоб вікно рахунку, відкрите двічі поспіль, не смикало сайт, а курс лишався «на момент».
 */
const CACHE_TTL_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 4000;

const PAGES = {
  cash: 'https://minfin.com.ua/ua/currency/lvov/eur/',
  interbank: 'https://minfin.com.ua/ua/currency/mb/eur/',
} as const;

/**
 * Курс продажу зі сторінки Мінфіну. Без тегів таблиця виглядає як
 * «…|Купівля|Продаж|EUR|48,45|-0.05|48,80|-0.00|…» (курси — з комою, зміни за день — з крапкою):
 * перше число — купівля, друге — продаж. null — сторінка інша, ніж очікуємо.
 */
export function parseMinfinSale(html: string): number | null {
  const text = html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '|')
    .replace(/&nbsp;/g, ' ')
    .replace(/[\s|]*\|[\s|]*/g, '|');
  const row = /Купівля\|Продаж\|EUR\|(.{0,250})/.exec(text)?.[1];
  if (!row) return null;
  const [buy, sale] = [...row.matchAll(/(?<![\d.,])\d{2,3},\d{2,4}(?![\d.,])/g)].map((m) => Number(m[0].replace(',', '.')));
  if (!buy || !sale) return null;
  // Захист від випадкового числа: продаж не нижчий за купівлю і не відірваний від неї.
  if (sale < buy || sale > buy * 1.2) return null;
  return sale;
}

const cache = new Map<keyof typeof PAGES, { rate: number | null; at: number }>();

async function fetchMinfinSale(kind: keyof typeof PAGES): Promise<number | null> {
  const hit = cache.get(kind);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.rate;
  let rate: number | null = null;
  try {
    const res = await fetch(PAGES[kind], {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), cache: 'no-store',
    });
    if (res.ok) rate = parseMinfinSale(await res.text());
    if (!rate) logger.warn('invoice_rate.source_unavailable', { kind, status: res.status });
  } catch (e) {
    logger.warn('invoice_rate.source_unavailable', { kind, error: e instanceof Error ? e.message : String(e) });
  }
  cache.set(kind, { rate, at: Date.now() });
  return rate;
}

/** Курс для рахунку в гривнях (грн за 1 EUR) і звідки він узятий. */
export async function invoiceUahPerEur(): Promise<{ rate: number; source: InvoiceRateSource }> {
  const cash = await fetchMinfinSale('cash');
  if (cash) return { rate: cash, source: 'cash' };
  const interbank = await fetchMinfinSale('interbank');
  if (interbank) return { rate: interbank, source: 'interbank' };
  const nbu = await getNbuEurRate();
  if (nbu && Number.isFinite(nbu) && nbu > 0) return { rate: nbu, source: 'nbu' };
  const settings = await prisma.invoiceSettings.findFirst({ where: { isSingleton: true }, select: { uahPerEur: true } });
  const reserve = settings?.uahPerEur ? Number(settings.uahPerEur) : 42;
  return { rate: reserve > 0 ? reserve : 42, source: 'reserve' };
}
