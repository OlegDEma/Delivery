'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Camera, X } from 'lucide-react';
import { extractNpTtn, decodeImageFile, decodeVideoFrame, createLiveTtnOcr, type LiveTtnOcr } from '@/lib/utils/barcode-decode';
import type { NpSenderFromLabel, LiveSenderOcr } from '@/lib/utils/np-waybill-ocr';

/**
 * ТЗ docx 05.12.26: «Раніше сам номер ТТН сканувався швидко і чітко» — розпізнавання цифр (OCR)
 * забирало процесор телефону в пошуку штрихкоду. Тепер цифри розпізнаються лише якщо штрихкод
 * не прочитався за OCR_FALLBACK_AFTER_MS.
 */
const OCR_FALLBACK_AFTER_MS = 3000;
/** Коли починати вантажити рушій OCR цифр (раніше за OCR_FALLBACK_AFTER_MS, щоб встиг). */
const OCR_WARMUP_DELAY_MS = 1500;

/**
 * ТЗ docx 05.12.26: другий крок у тому ж вікні — дані Відправника з наклейки. `needSender` —
 * батько після номера ТТН перевіряє посилку й дані Нової пошти і каже, чи потрібен блок
 * «ВІДПРАВНИК» з наклейки (НП не віддала ПІБ/телефон); `onSender` — прочитані дані.
 */
export interface SenderStep {
  needSender: (ttn: string) => Promise<boolean>;
  onSender: (data: NpSenderFromLabel) => void;
  /** Вікно сканера закрилось (з будь-якої причини) — батько знову може показувати свої форми. */
  onFinish?: () => void;
}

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
 *
 * ТЗ docx 26.11.26 («Знову при скануванні ТТН просить доступ до камери»): дозвіл, наданий у
 * вікні запиту, Safari (налаштування сайту «Запитувати») пам'ятає лише поки камера працює і ще
 * ~1 хв після її вимкнення — наступна посилка вже за кілька хвилин, і запит з'являвся знову.
 * Сайт зберегти цей дозвіл не може. Тому: 1) після сканування камера лишається ввімкненою ще
 * CAMERA_KEEP_WARM_MS (потік без відео на екрані) — наступне сканування бере її без нового
 * запиту; 2) якщо браузер повідомляє, що постійного дозволу немає, у вікні сканера —
 * підказка, як дозволити камеру сайту назавжди (тоді Safari не питає взагалі).
 */
const CAMERA_KEEP_WARM_MS = 5 * 60_000;
let warmStream: MediaStream | null = null;
let warmTimer: ReturnType<typeof setTimeout> | undefined;

function stopWarmCamera() {
  if (warmTimer) clearTimeout(warmTimer);
  warmTimer = undefined;
  warmStream?.getTracks().forEach((t) => t.stop());
  warmStream = null;
}

function isStreamUsable(stream: MediaStream | null): boolean {
  const track = stream?.getVideoTracks()[0];
  return !!track && track.readyState === 'live' && !track.muted;
}

/** Камера: «теплий» потік від попереднього сканування або новий запит до браузера. */
async function acquireCamera(): Promise<MediaStream> {
  if (warmTimer) clearTimeout(warmTimer);
  warmTimer = undefined;
  if (warmStream && isStreamUsable(warmStream)) {
    const s = warmStream;
    warmStream = null;
    return s;
  }
  stopWarmCamera();
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    },
  });
}

/** Вікно сканера закрито — камеру не вимикаємо одразу, а тримаємо для наступної посилки. */
function releaseCamera(stream: MediaStream) {
  if (!isStreamUsable(stream)) {
    stream.getTracks().forEach((t) => t.stop());
    return;
  }
  if (warmStream && warmStream !== stream) stopWarmCamera();
  warmStream = stream;
  if (warmTimer) clearTimeout(warmTimer);
  warmTimer = setTimeout(stopWarmCamera, CAMERA_KEEP_WARM_MS);
}

/** Підказка «як дозволити камеру назавжди» — під браузер пристрою. */
function permanentCameraHint(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isIos = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (isIos) {
    return 'Щоб телефон більше не питав дозволу на камеру: у Safari натисніть «аА» (або «⋯») в адресному рядку → «Параметри вебсайту» → «Камера» → «Дозволити». Це робиться один раз.';
  }
  if (/Android/.test(ua)) {
    return 'Щоб телефон більше не питав дозволу на камеру: натисніть значок ліворуч від адреси сайту → «Дозволи» → «Камера» → «Дозволити». Це робиться один раз.';
  }
  return 'Щоб браузер більше не питав дозволу на камеру: натисніть значок ліворуч від адреси сайту і дозвольте камеру назавжди.';
}
export function BarcodeScanButton({ onResult, label = 'Сканувати ТТН', senderStep }: { onResult: (ttn: string, frame?: Blob | null) => void; label?: string; senderStep?: SenderStep }) {
  // 'live' — сканування камерою наживо; 'photo' — запасний шлях: знімок накладної.
  const [mode, setMode] = useState<null | 'live' | 'photo'>(null);
  const open = mode !== null;
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  // ТЗ docx 26.10.26: розпізнавання цифр (OCR) триває довше за штрихкод — показуємо етап.
  const [stage, setStage] = useState<'barcode' | 'ocr'>('barcode');
  // ТЗ docx 26.11.26: підказка про постійний дозвіл на камеру (коли його немає).
  const [permHint, setPermHint] = useState('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  // ТЗ docx 05.12.26: етапи — номер ТТН → перевірка в НП → блок «ВІДПРАВНИК» з наклейки.
  const [phase, setPhase] = useState<'ttn' | 'checking' | 'sender'>('ttn');
  const [foundTtn, setFoundTtn] = useState('');
  // Номер сеансу сканування: відповідь перевірки, що прийшла після закриття вікна (або вже в
  // наступному сеансі), ігноруємо — інакше вона «оживила» б закрите вікно чи закрила нове.
  const sessionRef = useRef(0);

  function close() {
    sessionRef.current++;
    setMode(null);
    setPhase('ttn');
    setFoundTtn('');
    senderStep?.onFinish?.();
  }

  function accept(text: string, frame?: Blob | null): boolean {
    const ttn = extractNpTtn(text);
    if (!ttn) {
      setError(`Розпізнано «${text.slice(0, 40)}», але це не номер ТТН (14 цифр). Спробуйте ще раз.`);
      return false;
    }
    if (senderStep && mode === 'live') {
      // Вікно не закриваємо: батько перевіряє посилку й Нову пошту; якщо ПІБ/телефону там
      // немає — у цьому ж вікні читаємо блок «ВІДПРАВНИК» з наклейки.
      setFoundTtn(ttn);
      setPhase('checking');
      const session = sessionRef.current;
      senderStep.needSender(ttn)
        .then((need) => {
          if (session !== sessionRef.current) return;
          if (need) setPhase('sender'); else close();
        })
        .catch(() => { if (session === sessionRef.current) close(); });
      return true;
    }
    onResult(ttn, frame ?? null);
    close();
    return true;
  }

  // ТЗ docx 05.12.26: другий крок — блок «ВІДПРАВНИК» з кадрів камери (поки не знайдено
  // телефон або ПІБ). Камера та сама — потік уже відкритий.
  useEffect(() => {
    if (phase !== 'sender' || !senderStep || mode !== 'live') return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ocr: LiveSenderOcr | null = null;
    // Лише прізвище (без телефону) приймаємо, коли воно однакове на двох кадрах поспіль —
    // один «шумний» кадр не має закрити вікно з вигаданим прізвищем.
    let prevLastName = '';
    (async () => {
      try {
        const m = await import('@/lib/utils/np-waybill-ocr');
        ocr = await m.createLiveSenderOcr();
        if (stopped) { ocr.terminate(); return; }
        const tick = async () => {
          if (stopped) return;
          const video = videoRef.current;
          const res = video && video.readyState >= 2 ? await ocr!.recognize(video).catch(() => null) : null;
          if (stopped) return;
          const lastName = (res?.lastName ?? '').toLowerCase();
          if (res && (res.phone || (lastName && lastName === prevLastName))) {
            senderStep.onSender(res);
            close();
            return;
          }
          prevLastName = lastName;
          timer = setTimeout(tick, 800);
        };
        tick();
      } catch { /* рушій не завантажився — лишається «Пропустити» */ }
    })();
    return () => { stopped = true; if (timer) clearTimeout(timer); ocr?.terminate(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, mode]);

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
    let ocrTimer: ReturnType<typeof setTimeout> | undefined;

    async function finish(text: string, video: HTMLVideoElement) {
      if (done || stopped) return;
      done = true;
      // ТЗ docx 05.12.26: рушій цифр більше не потрібен — звільняємо пам'ять телефону до
      // другого кроку (блок «ВІДПРАВНИК» читає окремий рушій).
      const o = ocr;
      ocr = null;
      o?.terminate();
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
        // ТЗ docx 05.12.26: перший раз — лише через OCR_FALLBACK_AFTER_MS без штрихкоду.
        if (Date.now() - lastOcrAt > 2500) runOcr(video);
      }
      timer = setTimeout(loop, 250);
    }

    // ТЗ docx 26.11.26: браузер каже, що камеру сайту не дозволено назавжди («prompt»), —
    // показуємо, як це зробити. Запит паралельний: камеру відкриваємо, не чекаючи на нього.
    try {
      navigator.permissions?.query({ name: 'camera' as PermissionName })
        .then((s) => { if (!stopped) setPermHint(s.state === 'granted' ? '' : permanentCameraHint()); })
        .catch(() => {});
    } catch { /* старий браузер без запиту дозволу на камеру — підказки не буде */ }

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('no-media');
        stream = await acquireCamera();
        if (stopped) { releaseCamera(stream); return; }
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
        // Рушій OCR вантажиться у фоні — штрихкод шукаємо одразу, не чекаючи на нього.
        // ТЗ docx 05.12.26: і не одразу, а через OCR_WARMUP_DELAY_MS — завантаження рушія забирає
        // процесор телефону якраз тоді, коли штрихкод зазвичай і читається; прочитався — рушій
        // не вантажимо зовсім.
        ocrTimer = setTimeout(() => {
          if (stopped || done) return;
          createLiveTtnOcr()
            .then((o) => { if (stopped || done) o.terminate(); else ocr = o; })
            .catch(() => {});
        }, OCR_WARMUP_DELAY_MS);
        lastOcrAt = Date.now() + OCR_FALLBACK_AFTER_MS - 2500;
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
      if (ocrTimer) clearTimeout(ocrTimer);
      // ТЗ docx 26.11.26: не вимикаємо камеру — лишаємо «теплою» для наступного сканування.
      if (stream) releaseCamera(stream);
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
          setError(''); setHint(''); setPermHint('');
          // Новий сеанс — з першого кроку (номер ТТН).
          sessionRef.current++;
          setPhase('ttn');
          setFoundTtn('');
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
              <div className="font-medium text-sm">
                {phase === 'ttn' ? 'Наведіть камеру на накладну Нової пошти'
                  : `ТТН ${foundTtn} зчитано ✓`}
              </div>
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
            {phase === 'ttn' && (
              <p className="text-xs text-gray-500">
                Номер ТТН розпізнається сам — тримайте штрихкод або номер (14 цифр) у рамці, 15–20 см від камери.
              </p>
            )}
            {phase === 'checking' && (
              <p className="text-xs text-blue-700">Перевіряю посилку і дані Нової пошти…</p>
            )}
            {/* ТЗ docx 05.12.26: другий крок — блок «ВІДПРАВНИК» з наклейки. */}
            {phase === 'sender' && (
              <div className="space-y-1.5">
                <p className="text-sm font-medium text-blue-800 bg-blue-50 rounded px-2 py-1.5">
                  Нова пошта не віддала ПІБ і телефон Відправника. Наведіть камеру на блок «ВІДПРАВНИК»
                  на наклейці (ім&apos;я і телефон — у рамці, рівно, без відблисків).
                </p>
                <p className="text-xs text-gray-500">Читаю текст… Уперше — до півхвилини.</p>
                <Button type="button" size="sm" variant="outline" onClick={close}>Пропустити — впишу вручну</Button>
              </div>
            )}
            {permHint && <p className="text-xs text-blue-800 bg-blue-50 rounded px-2 py-1.5" data-testid="camera-permanent-hint">{permHint}</p>}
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
