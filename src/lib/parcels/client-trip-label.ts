import { tripRouteLabel } from '@/lib/constants/countries';
import { formatDate } from '@/lib/utils/format';

/**
 * ТЗ docx 10.12.26: рейс посилки для Клієнта — «NL → UA · 12.12.2026» (як на скріншоті ТЗ):
 * у підсумковому повідомленні після створення і в списку «Мої замовлення».
 * Без prisma — імпортується і в клієнтські компоненти.
 */
export function clientTripLabel(trip: { country: string; direction: string; departureDate: string | Date }): string {
  return `${tripRouteLabel(trip.country, trip.direction, { mode: 'code' })} · ${formatDate(trip.departureDate)}`;
}
