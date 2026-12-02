'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';

/**
 * ТЗ docx 27.11.26 (Створення посилки Клієнтом): «Перше що має побачити Клієнт під словами
 * “Нове замовлення” — це фраза-посилання “Ознайомтесь як правильно запакувати Вашу посилку”…
 * після прочитання наданої там інформації він повинен мати можливість повернутись назад у форму
 * створення посилки якимось простим способом — наприклад натиснувши кнопку “вернутись”».
 *
 * Сторінка відкривається у вікні поверх форми (не переходом): угорі завжди видно велику кнопку
 * «Повернутись до замовлення», а все, що Клієнт уже ввів у форму, лишається на місці.
 * Якщо сайт у вікні не відкриється — є «Відкрити в новій вкладці».
 */
export const PACKING_GUIDE_URL = 'https://posylka.com.ua/novyny/yak-pravylno-pakuvaty-posylky-75/';

export function PackingGuideLink() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <a
        href={PACKING_GUIDE_URL}
        onClick={(e) => { e.preventDefault(); setOpen(true); }}
        className="inline-flex items-center gap-1.5 mb-4 px-3 py-2 rounded-lg border-2 border-orange-300 bg-orange-50 text-orange-800 font-semibold text-sm uppercase tracking-wide hover:bg-orange-100"
      >
        📦 Ознайомтесь як правильно запакувати Вашу посилку
      </a>
      {open && (
        <div className="fixed inset-0 z-[100] bg-white flex flex-col" role="dialog" aria-label="Як правильно запакувати посилку">
          <div className="flex items-center gap-2 p-2 border-b bg-gray-50 shrink-0">
            <Button onClick={() => setOpen(false)} className="h-11 text-base px-4">
              ← Повернутись до замовлення
            </Button>
            <a
              href={PACKING_GUIDE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto text-xs text-blue-600 underline px-2"
            >
              Відкрити в новій вкладці
            </a>
          </div>
          <iframe
            src={PACKING_GUIDE_URL}
            title="Як правильно запакувати посилку"
            className="flex-1 w-full border-0"
          />
          <div className="p-2 border-t bg-gray-50 shrink-0">
            <Button onClick={() => setOpen(false)} variant="outline" className="w-full h-11 text-base">
              ← Повернутись до замовлення
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
