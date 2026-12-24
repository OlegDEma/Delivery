import { formatJourneyNumber } from '@/lib/utils/journey-number';

/**
 * ТЗ docx 04.10.26: «Забрати дату створення посилки» з шапки (і, за рішенням
 * від 05.10.26, зі списків посилок). Номер у БД («13 Rosmalen 1, 03.10.2026»)
 * НЕ змінюємо — він на етикетках і в пошуку; прибираємо дату лише на екрані.
 *
 * ТЗ docx 12.10.26 «Стосовно нумерації посилок»: «Як наскрізну нумерацію лишаємо
 * лише індивідуальні транспортні номери (ІТН). Старі порядкові номери видаляємо.
 * Замість старих порядкових номерів мають стояти внутрішні локальні (однієї
 * поїздки) номери». Тож старий річний порядковий номер («13 …») на екрані не
 * показуємо; якщо посилка вже має номер у поїздці — він стає на його місце
 * («001 Rosmalen 1»).
 */
export function displayParcelNumber(internalNumber: string, journeyNumber?: number | null): string {
  const label = totalPlacesSuffix(withoutOrdinal(internalNumber).replace(/,\s*\d{2}\.\d{2}\.\d{4}\s*$/, ''));
  return journeyNumber != null ? `${formatJourneyNumber(journeyNumber)} ${label}` : label;
}

/**
 * ТЗ docx 23.12.26 (п.4): номер ВСІЄЇ посилки закінчується «3/3» (три місця з трьох), а для
 * одного місця — «1/1». У БД суфікс — «1/3» або «1» (номер першого місця, див.
 * generateInternalNumber): він на старих етикетках і в пошуку, тож змінюємо лише показ.
 * Місто може саме закінчуватись числом («Wien 10 1» → «Wien 10 1/1»).
 */
function totalPlacesSuffix(label: string): string {
  return label.replace(/\s+\d+(?:\/(\d+))?(?=\s*(?:,\s*\d{2}\.\d{2}\.\d{4}\s*)?$)/, (_, total?: string) => {
    const n = total ?? '1';
    return ` ${n}/${n}`;
  });
}

/** Скільки місць у посилці за її номером («502 Львів 1/3, …» → 3). */
export function placesInNumber(internalNumber: string): number {
  const m = /\s\d+\/(\d+)(?:,|\s*$)/.exec(internalNumber);
  return m ? Number(m[1]) : 1;
}

/** ТЗ docx 23.12.26 (п.4): напис фломастером на конкретному місці — «502 Львів 1/3». */
export function placeMarkingLabel(internalNumber: string, journeyNumber: number | null | undefined, placeNumber: number, totalPlaces: number): string {
  const label = `${parcelCityLabel(internalNumber)} ${placeNumber}/${totalPlaces}`;
  return journeyNumber != null ? `${formatJourneyNumber(journeyNumber)} ${label}` : label;
}

/** ТЗ docx 23.12.26 (п.4): текст біля кожного місця у формі Клієнта — дослівно з ТЗ. */
export const PLACE_MARKING_TEXT =
  'Нанесіть даний порядковий номер місця на відповідний пакунок, а також номер посилки та місто отримання.';

/**
 * ТЗ docx 03.11.26 (Посилка, п.4): у шапці посилки з «Wien 1, Рейс: 05.11.2026(AT)»
 * прибрано «1» (суфікс місць внутрішнього номера) і «, Рейс:». Кількість місць тепер
 * показує локальний номер («106/3»), тож тут лишається саме місто: «Wien», «Wien 10».
 */
export function parcelCityLabel(internalNumber: string): string {
  return displayParcelNumber(internalNumber).replace(/\s+\d+(?:\/\d+)?$/, '');
}

/**
 * ТЗ docx 12.10.26: старий порядковий номер на початку («13 Rosmalen 1, 03.10.2026» →
 * «Rosmalen 1, 03.10.2026»). Дату лишаємо — там, де її показували й раніше.
 */
export function withoutOrdinal(internalNumber: string): string {
  return internalNumber.replace(/^\d+\s+/, '');
}

/**
 * Підпис посилки в підтвердженні/повідомленні (ТЗ docx 17.08.26 — без суфікса місць:
 * «135 Amstetten 1/2, 17.08.2026» → «Amstetten, 17.08.2026»). ТЗ docx 12.10.26: замість
 * старого порядкового номера — номер у поїздці («001 Amstetten, 17.08.2026»).
 */
export function messageParcelLabel(internalNumber: string, journeyNumber?: number | null): string {
  const label = withoutOrdinal(internalNumber).replace(/\s\d+(?:\/\d+)?,/, ',');
  return journeyNumber != null ? `${formatJourneyNumber(journeyNumber)} ${label}` : label;
}

/**
 * ТЗ docx 12.10.26: повний номер для екранів, де дату показували й раніше (склад,
 * пошук, звіти, етикетка): без старого порядкового номера, з номером у поїздці
 * попереду, якщо він є («001 Rosmalen 1, 03.10.2026»).
 */
export function parcelNumberWithJourney(internalNumber: string, journeyNumber?: number | null): string {
  const label = totalPlacesSuffix(withoutOrdinal(internalNumber));
  return journeyNumber != null ? `${formatJourneyNumber(journeyNumber)} ${label}` : label;
}

/**
 * ТЗ docx 27.11.26: «У списку посилок з України до Європи після нашого локального номера
 * повинні через пробіл відображатися номери ТТН» — «028 59000123456789».
 * Для Європа → Україна (і без ТТН) — номер як є.
 */
export function withNpTtn(localLabel: string, direction: string | null | undefined, npTtn: string | null | undefined): string {
  return direction === 'ua_to_eu' && npTtn ? `${localLabel} ${npTtn}`.trim() : localLabel;
}
