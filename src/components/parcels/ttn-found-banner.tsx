'use client';

import { useSearchParams } from 'next/navigation';

/**
 * ТЗ docx 27.11.26 (Створення посилки працівником, Україна → Європа): відсканували ТТН, а
 * посилка з таким номером уже є (напр. її створив Клієнт) — «повинно бути виведене
 * повідомлення: “Посилка з таким номером ТТН створена” і повинна відкритися … ця посилка для
 * можливості перевірити всі дані та підтвердити прийняття її до перевезення».
 * Форма «Нова посилка» переходить сюди з ?ttnFound=1.
 */
export function TtnFoundBanner({ isDraft }: { isDraft: boolean }) {
  const params = useSearchParams();
  if (params.get('ttnFound') !== '1') return null;
  return (
    <div className="rounded-lg border-2 border-blue-300 bg-blue-50 px-3 py-2 text-sm text-blue-900">
      <div className="font-semibold">Посилка з таким номером ТТН створена</div>
      <div>
        {isDraft
          ? 'Перевірте всі дані (за потреби — «Редагувати») і підтвердіть прийняття до перевезення.'
          : 'Її вже прийнято до перевезення — перевірте дані.'}
      </div>
    </div>
  );
}
