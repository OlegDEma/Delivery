'use client';

import { useEffect, useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { ReceiverFromSheet } from '@/lib/utils/receiver-sheet-ocr';

/**
 * ТЗ docx 26.11.26 + відповідь клієнта 03.12.26: кнопка «Сканувати листок» — праворуч від
 * заголовка «Отримувач» у формі створення Отримувача. Фото листка (камера телефону — повна
 * роздільність, а не кадр відео: дрібний друк читається краще) → розпізнавання друкованих літер
 * (lib/utils/receiver-sheet-ocr) → поля форми заповнюються самі; Працівник перевіряє і зберігає.
 */
export function ReceiverSheetScanButton({
  side,
  onResult,
}: {
  side: 'UA' | 'EU' | null;
  onResult: (data: ReceiverFromSheet) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Форму закрили, поки читався листок, — результат нікуди не передаємо.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const { recognizeReceiverSheet } = await import('@/lib/utils/receiver-sheet-ocr');
      const { data } = await recognizeReceiverSheet(file, side);
      if (!mountedRef.current) return;
      if (data) onResult(data);
      else setError('Не вдалось прочитати листок. Сфотографуйте його рівно, при доброму світлі, щоб текст займав увесь кадр. Рукописні літери програма читає погано.');
    } catch {
      if (mountedRef.current) setError('Не вдалось обробити фото. Спробуйте ще раз.');
    } finally {
      if (mountedRef.current) setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  return (
    <span className="inline-flex flex-col items-start">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => handleFile(e.target.files?.[0])}
        data-testid="receiver-sheet-input"
      />
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => inputRef.current?.click()}>
        <Camera className="w-4 h-4 mr-1" />
        {busy ? 'Читаю листок…' : 'Сканувати листок'}
      </Button>
      {busy && <span className="text-[11px] font-normal text-blue-700 mt-0.5">Уперше — до півхвилини</span>}
      {error && <span className="text-[11px] font-normal text-red-600 mt-0.5 max-w-xs">{error}</span>}
    </span>
  );
}
