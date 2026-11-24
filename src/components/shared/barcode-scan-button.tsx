'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Camera, X } from 'lucide-react';
import { extractNpTtn, decodeImageFile, decodeVideoFrame, createLiveTtnOcr, type LiveTtnOcr } from '@/lib/utils/barcode-decode';

export { extractNpTtn };

/**
 * ТЗ docx 08.10.26 (Створення посилки Працівником, Україна→Європа): номер ТТН з
 * паперової декларації НП вводиться без ручного набору — камерою телефону.
 *
 * ТЗ docx 09.10.26 (п.3): розпізнавання — lib/utils/barcode-decode (камера у високій
 * роздільності, вбудований у браузер BarcodeDetector, ZXing з TRY_HARDER).
 *
 * ТЗ docx 26.10.26: якщо штрихкод не читається — розпізнаються надруковані цифри номера (OCR).
 *
 * ТЗ docx 18.11.26: «Це повинно відбуватися автоматично при натисканні на кнопку „Сканувати“
 * і послідуючим наведенням камери на номер. Без фотографування і прийняття кадру. Номер
 * повинен бути розпізнаним і відображеним у відповідному місці». Тому «Сканувати» на будь-якому
 * пристрої (і на iPhone/iPad — раніше там відкривалась системна камера для знімка, ТЗ 03.11.26)
 * вмикає камеру наживо: штрихкод шукається кожні ¼ с, а надруковані цифри номера — раз на
 * кілька секунд; щойно номер знайдено, вікно закривається саме. Кнопки «Зняти кадр» більше
 * немає. Знімок накладної лишився лише запасним шляхом, коли браузер не дав камеру.
 *
 * Кадр, на якому знайдено номер, віддається батькові (`onResult(ttn, frame)`) — з нього форма
 * читає блок «ВІДПРАВНИК» наклейки (ПІБ і телефон, яких Нова пошта для накладних з кабінету
 * ФОП не віддає, див. lib/utils/np-waybill-ocr).
 *
 * Про дозвіл на камеру (ТЗ 03.11.26): Safari на iPhone питає його при першому скануванні на
 * сторінці; щоб не питав узагалі — у Safari «аА» → «Параметри вебсайту» → «Камера» → «Дозволити».
 */
export function BarcodeScanButton({ onResult, label = 'Сканувати ТТН' }: { onResult: (ttn: string, frame?: Blob | null) => void; label?: string }) {
  // 'live' — сканування камерою наживо; 'photo' — запасний шлях: знімок накладної.
  const [mode, setMode] = useState<null | 'live' | 'photo'>(null);
  const open = mode !== null;
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  // ТЗ docx 26.10.26: розпізнавання цифр (OCR) триває довше за штрихкод — показуємо етап.
  const [stage, setStage] = useState<'barcode' | 'ocr'>('barcode');
  const videoRef = useRef<HTMLVideoElement | null>(null);

  function close() {
    setMode(null);
  }

  function accept(text: string, frame?: Blob | null): boolean {
    const ttn = extractNpTtn(text);
    if (!ttn) {
      setError(`Розпізнано «${text.slice(0, 40)}», але це не номер ТТН (14 цифр). Спробуйте ще раз.`);
      return false;
    }
    onResult(ttn, frame ?? null);
    close();
    return true;
  }

  // Повний кадр відео (для читання блоку «Відправник» з наклейки).
  function grabFrame(video: HTMLVideoElement): Promise<Blob | null> {
    if (!video.videoWidth) return Promise.resolve(null);
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d')!.drawImage(video, 0, 0);
    return new Promise((resolve) => c.toBlob((b) => resolve(b), 'image/jpeg', 0.92));
  }

  // Живе сканування: власний потік камери + цикл розпізнавання кадрів.
  useEffect(() => {
    if (mode !== 'live') return;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let done = false;
    let frame = 0;
    // ТЗ docx 18.11.26: цифри номера — окремим рушієм OCR, паралельно зі штрихкодом.
    let ocr: LiveTtnOcr | null = null;
    let ocrBusy = false;
    let lastOcrAt = 0;

    async function finish(text: string, video: HTMLVideoElement) {
      if (done || stopped) return;
      done = true;
      const shot = await grabFrame(video).catch(() => null);
      if (!stopped) accept(text, shot);
    }

    function runOcr(video: HTMLVideoElement) {
      if (!ocr || ocrBusy || done) return;
      ocrBusy = true;
      lastOcrAt = Date.now();
      ocr.recognize(video, video.videoWidth, video.videoHeight)
        .then((ttn) => { if (ttn && !stopped) finish(ttn, video); })
        .catch(() => {})
        .finally(() => { ocrBusy = false; });
    }

    async function loop() {
      if (stopped || done) return;
      const video = videoRef.current;
      if (video && video.readyState >= 2) {
        // Чергуємо звичайний і повернутий на 90° кадр — накладну могли тримати боком.
        const text = await decodeVideoFrame(video, frame % 3 === 2).catch(() => null);
        frame++;
        if (stopped || done) return;
        if (text && extractNpTtn(text)) { await finish(text, video); return; }
        if (text) setHint(`Бачу код «${text.slice(0, 30)}», але це не ТТН — наведіть на штрихкод або номер накладної.`);
        // Раз на ~2,5 с — розпізнавання надрукованих цифр (у фоні, штрихкод шукаємо далі).
        if (Date.now() - lastOcrAt > 2500) runOcr(video);
      }
      timer = setTimeout(loop, 250);
    }

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('no-media');
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
        });
        if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
        // Безперервний автофокус, якщо камера вміє (Android Chrome).
        const track = stream.getVideoTracks()[0];
        const caps = (track.getCapabilities?.() ?? {}) as { focusMode?: string[] };
        if (caps.focusMode?.includes('continuous')) {
          await track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {});
        }
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }
        // Рушій OCR вантажиться паралельно — штрихкод шукаємо одразу, не чекаючи на нього.
        createLiveTtnOcr()
          .then((o) => { if (stopped) o.terminate(); else ocr = o; })
          .catch(() => {});
        lastOcrAt = Date.now();
        loop();
      } catch {
        if (!stopped) {
          setMode('photo');
          setError('Не вдалось відкрити камеру. Дозвольте браузеру доступ до камери (на iPhone: Safari «аА» → «Параметри вебсайту» → «Камера» → «Дозволити») або сфотографуйте накладну.');
        }
      }
    })();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      ocr?.terminate();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  async function onPhoto(file: Blob | null | undefined) {
    if (!file) return;
    setError('');
    setHint('');
    setBusy(true);
    try {
      const decoded = await decodeImageFile(file, setStage);
      if (decoded) accept(decoded, file);
      else setError('На фото не вдалось розпізнати номер ТТН. Сфотографуйте номер накладної (14 цифр) або її штрихкод ближче — рівно, без відблисків — або введіть номер вручну.');
    } catch {
      setError('Не вдалось обробити фото. Перевірте інтернет і спробуйте ще раз або введіть номер вручну.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        type="button" size="sm" variant="outline"
        onClick={() => {
          setError(''); setHint('');
          // ТЗ docx 18.11.26: на будь-якому пристрої — камера наживо, номер читається сам.
          setMode('live');
        }}
      >
        <Camera className="w-4 h-4 mr-1" /> {label}
      </Button>
      {open && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" role="dialog" aria-label="Сканування ТТН">
          <div className="bg-white rounded-lg p-3 w-full max-w-md space-y-2">
            <div className="flex items-center justify-between">
              <div className="font-medium text-sm">Наведіть камеру на накладну Нової пошти</div>
              <button type="button" onClick={close} aria-label="Закрити" className="p-1 text-gray-500 hover:text-gray-800">
                <X className="w-4 h-4" />
              </button>
            </div>
            {mode === 'live' ? (<>
            <div className="relative w-full bg-black rounded overflow-hidden" style={{ aspectRatio: '4 / 3' }}>
              <video ref={videoRef} className="absolute inset-0 w-full h-full object-cover" playsInline muted autoPlay />
              {/* Приціл: штрихкод / номер — усередині рамки. */}
              <div className="absolute left-[5%] right-[5%] top-[20%] bottom-[20%] border-2 border-white/80 rounded pointer-events-none" />
            </div>
            <p className="text-xs text-gray-500">
              Номер ТТН розпізнається сам — тримайте штрихкод або номер (14 цифр) у рамці, 15–20 см від
              камери. Щоб одразу заповнились і дані Відправника, у кадрі має бути й блок «ВІДПРАВНИК».
            </p>
            </>) : (
              <p className="text-xs text-gray-500">
                Знімок накладної: шукаємо штрихкод, а якщо він не читається — цифри номера (14 цифр).
              </p>
            )}
            {busy && (
              <p className="text-xs text-blue-700">
                {stage === 'ocr' ? 'Розпізнаю цифри номера… (уперше — до півхвилини)' : 'Шукаю штрихкод на фото…'}
              </p>
            )}
            {hint && !error && !busy && <p className="text-xs text-amber-700">{hint}</p>}
            {error && <p className="text-xs text-red-600">{error}</p>}
            {/* Запасний шлях — знімок накладної (коли камера наживо недоступна). */}
            {mode === 'photo' && (
              <label className={`inline-flex items-center gap-1.5 text-sm text-blue-700 ${busy ? 'opacity-50' : 'cursor-pointer'}`}>
                <Camera className="w-4 h-4" /> Сфотографувати накладну
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  disabled={busy}
                  onChange={(e) => { onPhoto(e.target.files?.[0]); e.target.value = ''; }}
                  data-testid="ttn-photo-input"
                />
              </label>
            )}
          </div>
        </div>
      )}
    </>
  );
}
