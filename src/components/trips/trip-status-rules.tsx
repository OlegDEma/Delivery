import { Badge } from '@/components/ui/badge';
import {
  TIMETABLE, JOURNEY_STATUS_LABELS, TRIP_STATUS_LABELS, TRIP_STATUS_COLORS,
  type ScheduleEvent,
} from '@/lib/trips/schedule';

/**
 * ТЗ docx 27.11.26: «Додати розділ “Статуси поїздок” та “Статуси рейсів”, де повинні бути
 * прописані можливі статуси, правила та послідовність їх змін». Розклад береться з того
 * самого джерела, що й автоматичні статуси (lib/trips/schedule) — текст і логіка не
 * розійдуться.
 */
const COUNTRY_NAMES: Record<string, { route: string; country: string; countryTo: string; countryFrom: string }> = {
  NL: { route: 'Україна-Нідерланди-Україна', country: 'Нідерланди', countryTo: 'Україна-Нідерланди', countryFrom: 'Нідерланди-Україна' },
  AT: { route: 'Україна-Австрія-Україна', country: 'Австрія', countryTo: 'Україна-Австрія', countryFrom: 'Австрія-Україна' },
};

function ev(e: ScheduleEvent): string {
  return `${e.day} ${e.timeLabel ?? e.time} — ${e.place}`;
}

function StatusBadge({ s, journey }: { s: 'planned' | 'in_progress' | 'completed'; journey?: boolean }) {
  return (
    <Badge className={`text-xs ${TRIP_STATUS_COLORS[s]}`}>
      {journey ? JOURNEY_STATUS_LABELS[s] : TRIP_STATUS_LABELS[s]}
    </Badge>
  );
}

export function TripStatusRules() {
  return (
    <div className="space-y-4 text-sm">
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Статуси поїздок</h2>
        <p className="text-gray-600">
          Статуси змінюються <b>автоматично</b> за часовими рамками поїздки — вручну їх ніхто не ставить.
          Послідовність: <StatusBadge s="planned" journey /> → <StatusBadge s="in_progress" journey /> → <StatusBadge s="completed" journey />
        </p>
        <ul className="list-disc pl-5 space-y-1 text-gray-700">
          <li><StatusBadge s="planned" journey /> — до початку поїздки.</li>
          <li><StatusBadge s="in_progress" journey /> — від початку до закінчення поїздки.</li>
          <li>
            <StatusBadge s="completed" journey /> — після закінчення. Усі дані поїздки (посилки, оплати, пасажири,
            водії, транспорт) блокуються — змінювати їх може лише Суперадмін.
          </li>
        </ul>
        <p className="text-gray-700">
          <b>Основне правило:</b> Працівник працює з усіма посилками поїздки та її рейсів від моменту
          планування поїздки до її завершення — незалежно від статусів рейсів.
        </p>
        <div className="space-y-1">
          {Object.entries(TIMETABLE).map(([code, tt]) => (
            <div key={code} className="rounded border bg-white px-3 py-2">
              <div className="font-medium">{COUNTRY_NAMES[code]?.route ?? code}</div>
              <div className="text-gray-600">Початок: {ev(tt.outStart)}</div>
              <div className="text-gray-600">Закінчення: {ev(tt.backEnd)}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold">Статуси рейсів</h2>
        <p className="text-gray-600">
          Статуси змінюються <b>автоматично</b> за часовими рамками рейсу.
          Послідовність: <StatusBadge s="planned" /> → <StatusBadge s="in_progress" /> → <StatusBadge s="completed" />
        </p>
        <ul className="list-disc pl-5 space-y-1 text-gray-700">
          <li>
            <StatusBadge s="planned" /> — до початку рейсу. Посилки, створені Клієнтами, автоматично
            прив&apos;язуються лише до такого рейсу (за вибраним напрямком). Самостійне бронювання місць
            Пасажирами — лише на такий рейс.
          </li>
          <li>
            <StatusBadge s="in_progress" /> — від початку до закінчення рейсу. У момент переходу всі прийняті до
            перевезення посилки рейсу автоматично отримують статус «В дорозі» (його бачать і Клієнти).
            Посилка Клієнта, створена в цей час, прив&apos;язується до наступного запланованого рейсу.
            Працівник може прив&apos;язати посилку і до рейсу «В дорозі».
          </li>
          <li>
            <StatusBadge s="completed" /> — після закінчення рейсу. Посилка Клієнта прив&apos;язується до
            наступного запланованого рейсу. Для рейсу до України посилки отримують статус «На складі у Львові».
          </li>
        </ul>
        <div className="space-y-1">
          {Object.entries(TIMETABLE).map(([code, tt]) => (
            <div key={code} className="rounded border bg-white px-3 py-2 space-y-1">
              <div>
                <div className="font-medium">Рейс «{COUNTRY_NAMES[code]?.countryTo ?? code}»</div>
                <div className="text-gray-600">Початок: {ev(tt.outStart)}</div>
                <div className="text-gray-600">Закінчення: {ev(tt.outEnd)}</div>
              </div>
              <div className="border-t pt-1">
                <div className="font-medium">Рейс «{COUNTRY_NAMES[code]?.countryFrom ?? code}»</div>
                <div className="text-gray-600">Початок: {ev(tt.backStart)}</div>
                <div className="text-gray-600">Закінчення: {ev(tt.backEnd)}</div>
              </div>
            </div>
          ))}
        </div>
        <p className="text-xs text-gray-500">
          Дати поїздок і рейсів задаються при створенні поїздки; години й місця — за цим розкладом.
          Час — місцевий для місця події. Поїздка/рейс з приїздом «01:00–03:00» вважаються завершеними о 03:00.
        </p>
      </section>
    </div>
  );
}
