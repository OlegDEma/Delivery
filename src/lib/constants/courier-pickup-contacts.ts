/**
 * ТЗ docx 10.12.26 (Створення посилки Клієнтом): при напрямку «Європа → Україна» і способі
 * «Виклик кур'єра» Відправнику показуємо: «Обов'язково надішліть на номер кур'єра …… вашу
 * адресу з поштовим кодом до 09:00 у день збору у Вашому місті» + посилання «Ознайомитись з
 * розкладом збору посилок». Номер і сторінка розкладу — за країною Відправника.
 * Для Німеччини номера в ТЗ немає — повідомлення не показуємо, доки клієнт його не дасть.
 */
export interface CourierPickupContact {
  /** Номер кур'єра так, як його написано в ТЗ (Viber, WhatsApp). */
  phone: string;
  /** Сторінка з розкладом збору посилок у країні. */
  scheduleUrl: string;
}

export const COURIER_PICKUP_CONTACTS: Partial<Record<string, CourierPickupContact>> = {
  NL: {
    phone: '+31 615 600 072',
    scheduleUrl: 'https://posylka.com.ua/niderlandy/posylochka-v-niderlandah-osnovni-pravyla/',
  },
  AT: {
    phone: '+43 68 110 668804',
    scheduleUrl: 'https://posylka.com.ua/avstriya/pro-posylky-z-avstri---osnovni-pravyla/',
  },
};
