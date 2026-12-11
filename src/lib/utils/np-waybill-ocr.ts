/**
 * ТЗ docx 18.11.26 («Щодо даних Відправника»): «При скануванні номера ТТН мають бути
 * відображені дані Відправника (номер телефону, Прізвище, Ім'я, місто), прив'язані саме до
 * цього номера ТТН. Зараз при скануванні будь якого номера ТТН відображаються одні і ті ж
 * стандартні дані».
 *
 * Чому так було: накладні, які приходять на склад, оформлені з кабінету ФОП (у відповіді
 * Нової пошти контрагент-відправник — «Приватна особа» ФОП). Трекінг НП для таких накладних
 * віддає ПІБ і телефон самого ФОП, а справжнього Відправника (контактну особу) — ні. Місто,
 * відділення й оголошену цінність НП віддає правильно.
 *
 * Тому ПІБ і телефон Відправника читаємо з самої наклейки — з кадру камери, на якому
 * розпізнано ТТН: блок «ВІДПРАВНИК» між «ВІДПРАВНИК» і «ОДЕРЖУВАЧ» (тип особи, ПІБ,
 * «М.МИКОЛАЇВ, ВІДДІЛЕННЯ № 31», телефон). Розпізнавання — tesseract.js з українською
 * моделлю (завантажується з CDN при першому скануванні, далі — з кешу браузера).
 */

export interface NpSenderFromLabel {
  phone: string | null;
  lastName: string | null;
  firstName: string | null;
  middleName: string | null;
  city: string | null;
  warehouseNumber: string | null;
}

const HEADER_RE = /В[ІI1]ДПРАВН/i;
const RECEIVER_RE = /(ОД[ЕЄ]РЖУВ|ОТРИМУВ|ОДЕРЖ)/i;
/** Рядок «тип особи» — не ПІБ. */
const PARTY_TYPE_RE = /(ПРИВАТНА|ФІЗИЧНА|ОСОБА|ПІДПРИЄМ|ТОВ\b|ФОП\b|ПП\b)/i;
const PLACE_RE = /(^|\s|\.)(М|С|СМТ)\.\s*\S|В[ІI]ДД[ІI]Л|ПОШТОМАТ|ПУНКТ/i;
const LETTERS_RE = /[А-ЯҐЄІЇа-яґєії]/;

function titleCase(word: string): string {
  return word
    .toLowerCase()
    .split('-')
    .map((p) => (p ? p.charAt(0).toUpperCase() + p.slice(1) : p))
    .join('-');
}

/** «0671234567», «067 123 45 67)», «+380671234567» → «+380671234567». */
function phoneFromLine(line: string): string | null {
  const digits = line.replace(/\D/g, '');
  const m = digits.match(/(?:380|80)?(0\d{9})/);
  if (!m) return null;
  return `+38${m[1]}`;
}

/** Розбір тексту наклейки (OCR) — лише блок Відправника. */
export function parseNpSenderBlock(text: string): NpSenderFromLabel | null {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const start = lines.findIndex((l) => HEADER_RE.test(l));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && RECEIVER_RE.test(l));
  if (end < 0) end = Math.min(lines.length, start + 6);
  const block = lines.slice(start + 1, end);

  const out: NpSenderFromLabel = { phone: null, lastName: null, firstName: null, middleName: null, city: null, warehouseNumber: null };
  for (const line of block) {
    const letters = line.replace(/[^А-ЯҐЄІЇа-яґєії]/g, '').length;
    const digits = line.replace(/\D/g, '').length;
    if (!out.phone && digits >= 10 && digits > letters) {
      out.phone = phoneFromLine(line);
      continue;
    }
    if (PLACE_RE.test(line) && (!out.city || !out.warehouseNumber)) {
      // «М.МИКОЛАЇВ, ВІДДІЛЕННЯ № 31» / «С. ЗАЛУЖЖЯ ПОШТОМАТ 1234».
      const cityM = line.match(/(?:^|\s|,)(?:М|С|СМТ)\.\s*([А-ЯҐЄІЇа-яґєії'’\- ]+?)(?=,|\s+В[ІI]ДД|\s+ПОШТ|\s+ПУНКТ|$)/i);
      if (cityM && !out.city) out.city = cityM[1].trim().split(/\s+/).map(titleCase).join(' ');
      // ТЗ docx 05.12.26: розпізнавання (українська мова) читає цифри номера як схожі літери
      // («№ З» замість «№ 3», «О» замість «0») — після «№» / «відділення» це цифри.
      // Знак номера теж читається по-різному («№», «No», «Ne», «N°») — спершу прибираємо його.
      const afterKw = line.match(/(?:В[ІI]ДД[ІI]ЛЕННЯ|ПОШТОМАТ|ПУНКТ)(.*)$/i)?.[1] ?? '';
      const tail = afterKw.replace(/№|N\s*[oо°º0eе]\.?/gi, ' ');
      const whM = tail.match(/(?:^|[^А-Яа-яЇїІіЄєҐґA-Za-z\d])([\dЗзОоOo]{1,5})(?![А-Яа-яЇїІіЄєҐґA-Za-z\d])/);
      const whNum = whM?.[1].replace(/[Зз]/g, '3').replace(/[ОоOo]/g, '0');
      // Номер відділення — від 1 (окремий «О» / «0» — це не номер).
      if (whNum && /^[1-9]\d*$/.test(whNum) && !out.warehouseNumber) out.warehouseNumber = whNum;
      continue;
    }
    if (PARTY_TYPE_RE.test(line)) continue;
    if (!out.lastName && LETTERS_RE.test(line)) {
      const words = line
        .replace(/[^А-ЯҐЄІЇа-яґєії'’\- ]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.replace(/[^А-ЯҐЄІЇа-яґєії]/g, '').length >= 2);
      if (words.length >= 2) {
        out.lastName = titleCase(words[0]);
        out.firstName = titleCase(words[1]);
        out.middleName = words[2] ? titleCase(words[2]) : null;
      }
    }
  }
  if (!out.phone && !out.lastName) return null;
  return out;
}

type Tess = typeof import('tesseract.js');
let tessPromise: Promise<Tess> | null = null;

/** Кадр для OCR: довша сторона ~2200 px, відтінки сірого (текст наклейки дрібний). */
function frameForOcr(bmp: ImageBitmap): HTMLCanvasElement {
  const k = Math.min(2, 2200 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
    d[i] = d[i + 1] = d[i + 2] = y;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/**
 * Прочитати дані Відправника з фото/кадру наклейки НП. null — блоку «ВІДПРАВНИК» не видно
 * (камера дивилась лише на штрихкод) або текст не читається.
 */
export async function recognizeNpSender(image: Blob): Promise<NpSenderFromLabel | null> {
  const T = await (tessPromise ??= import('tesseract.js'));
  const bmp = await createImageBitmap(image);
  const worker = await T.createWorker('ukr', T.OEM.LSTM_ONLY);
  try {
    const { data } = await worker.recognize(frameForOcr(bmp));
    return parseNpSenderBlock(data.text);
  } finally {
    bmp.close?.();
    await worker.terminate().catch(() => {});
  }
}

/**
 * ТЗ docx 05.12.26 («Можливо треба розділити ці завдання на два — сканування номера ТТН і
 * сканування даних? Але зчитувати треба зразу все»): у тому ж вікні сканера після номера ТТН —
 * другий крок: камера наживо дивиться на блок «ВІДПРАВНИК», і його текст читається з кадрів
 * доти, доки не знайдено телефон або ПІБ. Раніше блок читався лише з одного кадру, на якому
 * знайшовся штрихкод, — а камеру тоді тримають близько до штрихкоду, і блоку на кадрі не було.
 * Рушій створюється один раз на сеанс (українська модель, ~кілька секунд уперше).
 */
export interface LiveSenderOcr {
  recognize: (video: HTMLVideoElement) => Promise<NpSenderFromLabel | null>;
  terminate: () => void;
}

export async function createLiveSenderOcr(): Promise<LiveSenderOcr> {
  const T = await (tessPromise ??= import('tesseract.js'));
  const worker = await T.createWorker('ukr', T.OEM.LSTM_ONLY);
  return {
    async recognize(video) {
      if (!video.videoWidth) return null;
      const bmp = await createImageBitmap(video);
      try {
        const { data } = await worker.recognize(frameForOcr(bmp));
        return parseNpSenderBlock(data.text);
      } finally {
        bmp.close?.();
      }
    },
    terminate() { worker.terminate().catch(() => {}); },
  };
}
