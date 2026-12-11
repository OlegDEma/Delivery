/**
 * ТЗ docx 26.11.26 + відповідь клієнта 03.12.26 («Поки що зупинимося на скануванні (читанні/
 * розпізнаванні) друкованих літер. Додавай кнопку … у формі створення Отримувача — зразу справа
 * біля надпису “Отримувач”»): листок з даними Отримувача, який Клієнт кладе в посилку, —
 * фото → безкоштовне розпізнавання (tesseract.js, українська + латиниця) → поля форми.
 *
 * Листок може бути з підписами рядків («Отримувач:», «Телефон:», «Країна, місто, індекс:»,
 * «Вулиця, будинок:» — так радили клієнту) або без них: тоді телефон, індекс, країна й вулиця
 * впізнаються за виглядом, а ПІБ — перший рядок із 2–3 слів без цифр. Порядок рядків неважливий.
 * Рукописні літери безкоштовне розпізнавання читає погано — це очікувано (див. відповідь у ТЗ).
 */

export interface ReceiverFromSheet {
  phone: string | null;
  lastName: string | null;
  firstName: string | null;
  middleName: string | null;
  country: 'UA' | 'NL' | 'AT' | 'DE' | null;
  city: string | null;
  postalCode: string | null;
  street: string | null;
  building: string | null;
  /** Номер відділення / поштомата Нової пошти («Нова пошта, відділення № 25»). */
  npWarehouseNum: string | null;
}

const COUNTRY_WORDS: [ReceiverFromSheet['country'] & string, RegExp][] = [
  ['UA', /(україн|ukrain)/i],
  ['NL', /(нідерланд|голланд|netherland|nederland|holland)/i],
  ['AT', /(австр|austria|[öo]sterreich)/i],
  ['DE', /(німеччин|german|deutschland)/i],
];

/** Літери для імен і міст: українські + латиниця з умлаутами (Müller, Straße, Österreich). */
const LETTERS = 'A-Za-zА-ЯҐЄІЇа-яґєіїÀ-ÖØ-öø-ÿ';
// Апостроф буває трьох видів: ' ’ ʼ («Демʼяненко», «Марʼяна»).
const NON_NAME_RE = new RegExp(`[^${LETTERS}'’ʼ\\- ]`, 'g');
const NON_LETTER_RE = new RegExp(`[^${LETTERS}]`, 'g');

/** «м. Львів», «м Київ», «с. Залужжя» → без позначки населеного пункту. */
function cleanCity(s: string): string {
  return s.replace(/^(м|с|смт|місто)\.?\s+/i, '').replace(/^(м|с|смт)\./i, '').replace(/[,;]+$/, '').trim();
}

const LABELS: Record<string, RegExp> = {
  // \b у JS не працює з кирилицею — межу слова задаємо явно (?=…): інакше «БУДНИК», «ТЕЛЬНЮК»,
  // «ВУЛИК», «Landstraßer …» читались би як підписи «буд», «тел», «вул», «land».
  name: /^(отримувач|одержувач|піб|п\.\s*і\.\s*б\.?|прізвище\s*(?:,|та|і)?\s*ім.?я|name|naam|empfänger|ontvanger)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
  middleName: /^(по\s*-?\s*батькові)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
  lastName: /^(прізвище|surname)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
  firstName: /^(ім.?я|first\s*name)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
  phone: /^(телефон|тел\.?|моб\.?|phone|telefoon|telefon|tel\.?)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
  countryCityPostal: /^(країна\s*,\s*місто(?:\s*,\s*індекс)?|адреса)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
  country: /^(країна|country|land)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
  city: /^(місто|населений\s+пункт|нас\.?\s*пункт|city|stadt|ort|woonplaats|plaats)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
  postal: /^(індекс|поштовий\s+код|index|postcode|zip|plz)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
  streetBuilding: /^(вулиця\s*,\s*будинок|вул\.?\s*,\s*буд\.?)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
  street: /^(вулиця|вул\.?|street|straße|strasse|straat|adres|adresse|address)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
  building: /^(будинок|буд\.?|номер\s+будинку|house|huis(?:nummer)?)(?=[\s:.\-–]|$)\s*[:.\-–]?\s*/i,
};

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .split(/(\s+|-)/)
    .map((p) => (/^\s+$|^-$/.test(p) || !p ? p : p.charAt(0).toUpperCase() + p.slice(1)))
    .join('')
    .trim();
}

function countryOf(text: string): ReceiverFromSheet['country'] {
  for (const [code, re] of COUNTRY_WORDS) if (re.test(text)) return code;
  return null;
}

/** «+31 6 12 34 56 78», «0043 664 …», «067 123 45 67» → «+316…», «+43664…», «+38067…». */
export function phoneFromText(text: string, side: 'UA' | 'EU' | null): string | null {
  // ТЗ docx 05.12.26: розпізнавання часто читає «0» як літеру O/О («+38O 67…») — поруч із
  // цифрами це нуль.
  for (let k = 0; k < 6; k++) {
    const next = text.replace(/([+\d])[OoОо]|[OoОо](?=[\d\s]*\d)/g, (m) => m.replace(/[OoОо]/, '0'));
    if (next === text) break;
    text = next;
  }
  // «+31 (0)6 1234 5678» — «(0)» після коду країни в міжнародному номері не набирається.
  text = text.replace(/\(\s*0\s*\)/g, ' ');
  const m = text.match(/\+?\d[\d\s().\-]{7,}\d/);
  if (!m) return null;
  const plus = m[0].trim().startsWith('+');
  let digits = m[0].replace(/\D/g, '');
  if (digits.length < 9) return null;
  if (digits.startsWith('00')) digits = digits.slice(2);
  // Довжина номера за кодом країни — щоб індекс у тому ж рядку («+316… 3011 XZ») не
  // дописався до номера.
  const maxLen = digits.startsWith('380') ? 12 : digits.startsWith('31') ? 11 : 13;
  if ((plus || m[0].trim().startsWith('00') || /^(380|31|43|49)\d{8,}/.test(digits)) && digits.length > maxLen) {
    digits = digits.slice(0, maxLen);
  }
  if (plus || m[0].trim().startsWith('00')) return `+${digits}`;
  if (/^(380|31|43|49)\d{8,}/.test(digits)) return `+${digits}`;
  if (digits.startsWith('0') && digits.length === 10 && side !== 'EU') {
    digits = digits.slice(1);
    return `+380${digits}`;
  }
  return digits;
}

function postalFrom(text: string, country: ReceiverFromSheet['country']): string | null {
  const nl = text.match(/\b(\d{4})\s?([A-Za-z]{2})\b/);
  if (nl && (country === 'NL' || !country)) return `${nl[1]} ${nl[2].toUpperCase()}`;
  if (country === 'AT') return text.match(/\b\d{4}\b/)?.[0] ?? null;
  return text.match(/\b\d{5}\b/)?.[0] ?? (country ? null : text.match(/\b\d{4}\b/)?.[0] ?? null);
}

/** ТЗ docx 05.12.26: листок пишуть ДРУКОВАНИМИ — «ЗЕЛЕНА» → «Зелена» (змішаний регістр не чіпаємо). */
function capsToTitle(s: string): string {
  return /[a-zа-яґєіїßäöü]/.test(s) ? s : titleCase(s);
}

/** «Boompjes 320», «вул. Шевченка, 12а» → вулиця + будинок. */
function splitStreet(text: string): { street: string | null; building: string | null } {
  // «Шевченка 12, кв. 5» — квартиру лишаємо разом із будинком («12, кв. 5»).
  const apt = text.match(/[,\s]+((?:кв|квартира|apt|app|appartement|wohnung|whg)\.?\s*№?\s*\d+[A-Za-zА-Яа-я]?)\s*$/i);
  const base = apt ? text.slice(0, apt.index) : text;
  const clean = capsToTitle(base.replace(/^(вул\.?|вулиця)\s*/i, '').trim());
  const m = clean.match(/^(.*?[A-Za-zА-ЯҐЄІЇа-яґєіїßäöüÄÖÜ'’.\-]{2,}.*?)[,\s]+(?:буд\.?\s*)?(\d+[A-Za-zА-Яа-я]?(?:[-/]\d+[A-Za-zА-Яа-я]?)?)\s*$/);
  const aptText = apt ? capsToTitle(apt[1]).replace(/^кв\.?\s*/i, 'кв. ') : '';
  if (m) return { street: m[1].replace(/[,\s]+$/, '').trim(), building: aptText ? `${m[2]}, ${aptText}` : m[2] };
  return { street: clean || null, building: null };
}

/** «Нова пошта, відділення № 25», «НП 25», «Поштомат 1234» → номер відділення. */
function npWarehouseFrom(line: string): string | null {
  if (!/(нова\s*пошта|відділення|поштомат|(?:^|[\s,])нп(?=[\s,.№#]|\d|$))/i.test(line)) return null;
  return line.match(/(?:відділення|поштомат|пошта|нп)\D{0,6}?(\d{1,5})(?!\d)/i)?.[1] ?? null;
}

/** Розбір тексту листка (OCR). null — нічого схожого на дані Отримувача. */
export function parseReceiverSheet(text: string, side: 'UA' | 'EU' | null = null): ReceiverFromSheet | null {
  const lines = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length >= 2);
  const out: ReceiverFromSheet = {
    phone: null, lastName: null, firstName: null, middleName: null,
    country: null, city: null, postalCode: null, street: null, building: null, npWarehouseNum: null,
  };
  const used = new Set<number>();
  const setName = (raw: string) => {
    const words = raw.replace(NON_NAME_RE, ' ').split(/\s+/).filter((w) => w.replace(NON_LETTER_RE, '').length >= 2);
    if (words.length === 0) return;
    if (!out.lastName) out.lastName = titleCase(words[0]);
    if (!out.firstName && words[1]) out.firstName = titleCase(words[1]);
    if (!out.middleName && words[2]) out.middleName = titleCase(words[2]);
  };

  // 0) Відділення Нової пошти — окремо від вулиці («Нова пошта відділення 25» — не вулиця + будинок).
  lines.forEach((line, i) => {
    const wh = npWarehouseFrom(line);
    if (wh && !out.npWarehouseNum) {
      out.npWarehouseNum = wh;
      // «м. Київ, Нова пошта № 25» — місто в тому ж рядку.
      const cityPart = line.split(',').map((x) => x.trim()).find((x) => /^(м|с|смт)\.?\s+\S/i.test(x));
      if (cityPart) out.city ??= titleCase(cleanCity(cityPart));
      used.add(i);
    }
  });

  // 1) Рядки з підписами.
  lines.forEach((line, i) => {
    if (used.has(i)) return;
    const take = (re: RegExp) => { const m = line.match(re); return m ? line.slice(m[0].length).trim() : null; };
    let v: string | null;
    if ((v = take(LABELS.phone)) !== null) { out.phone ??= phoneFromText(v, side); used.add(i); return; }
    if ((v = take(LABELS.countryCityPostal)) !== null) {
      used.add(i);
      out.country ??= countryOf(v);
      out.postalCode ??= postalFrom(v, out.country);
      const cityPart = v.split(',').map((x) => x.trim()).find((x) => x && !countryOf(x) && !/\d/.test(x));
      if (cityPart) out.city ??= titleCase(cleanCity(cityPart));
      return;
    }
    if ((v = take(LABELS.streetBuilding)) !== null) {
      used.add(i);
      const s = splitStreet(v);
      out.street ??= s.street; out.building ??= s.building;
      return;
    }
    if ((v = take(LABELS.country)) !== null) { out.country ??= countryOf(v); used.add(i); return; }
    if ((v = take(LABELS.city)) !== null) { out.city ??= titleCase(cleanCity(v.replace(/[,\d].*$/, ''))) || null; used.add(i); return; }
    if ((v = take(LABELS.postal)) !== null) { out.postalCode ??= postalFrom(v, out.country) ?? (v.replace(/[^\dA-Za-z ]/g, '').trim() || null); used.add(i); return; }
    if ((v = take(LABELS.building)) !== null) { out.building ??= v.match(/\d+[A-Za-zА-Яа-я]?(?:[-/]\d+)?/)?.[0] ?? null; used.add(i); return; }
    if ((v = take(LABELS.street)) !== null) {
      used.add(i);
      const s = splitStreet(v);
      out.street ??= s.street; out.building ??= s.building;
      return;
    }
    if ((v = take(LABELS.middleName)) !== null) {
      const w = v.replace(NON_NAME_RE, ' ').trim().split(/\s+/)[0];
      if (w) out.middleName ??= titleCase(w);
      used.add(i);
      return;
    }
    if ((v = take(LABELS.name)) !== null) { if (v) setName(v); used.add(i); return; }
    if ((v = take(LABELS.lastName)) !== null) {
      const w = v.replace(NON_NAME_RE, ' ').trim().split(/\s+/)[0];
      if (w) out.lastName ??= titleCase(w);
      used.add(i);
      return;
    }
    if ((v = take(LABELS.firstName)) !== null) {
      const w = v.replace(NON_NAME_RE, ' ').trim().split(/\s+/)[0];
      if (w) out.firstName ??= titleCase(w);
      used.add(i);
    }
  });

  // 2) Без підписів — за виглядом.
  lines.forEach((line, i) => {
    if (used.has(i)) return;
    const digits = line.replace(/\D/g, '').length;
    const letters = line.replace(NON_LETTER_RE, '').length;
    if (!out.phone && digits >= 9 && digits >= letters) { out.phone = phoneFromText(line, side); used.add(i); return; }
    const c = countryOf(line);
    if (c && !out.country) {
      out.country = c;
      used.add(i);
      // «3011 XZ Rotterdam, Нідерланди» — індекс і місто в тому ж рядку.
      // Слово країни — цілком («Нідерланди», а не лише корінь «нідерланд»).
      const countryWord = new RegExp(`[^\\s,;]*${COUNTRY_WORDS.find(([k]) => k === c)![1].source}[^\\s,;]*`, 'i');
      const rest = line.replace(countryWord, '').replace(/[,;]+/g, ' ').trim();
      if (rest) {
        out.postalCode ??= postalFrom(rest, c);
        const city = rest.replace(/\b\d{4}\s?[A-Za-z]{2}\b|\b\d{4,5}\b/g, '').replace(/[^A-Za-zА-ЯҐЄІЇа-яґєіїßäöüÄÖÜ'’\- ]/g, ' ').trim();
        if (cleanCity(city) && !out.city) out.city = titleCase(cleanCity(city));
      }
      return;
    }
    const postal = postalFrom(line, out.country);
    // Рядок з індексом («3011 XZ Rotterdam», «1200 Wien») або лише індекс («01001»).
    if (postal && !out.postalCode && ((letters > 0 && digits <= 6) || /^\d{4,5}$/.test(line.replace(/\s/g, '')))) {
      out.postalCode = postal;
      const city = cleanCity(line.replace(new RegExp(postal.replace(' ', '\\s?'), 'i'), '').replace(NON_NAME_RE, ' ').replace(/\s+/g, ' ').trim());
      if (city && !out.city) out.city = titleCase(city);
      used.add(i);
      return;
    }
    if (!out.street && digits > 0 && digits <= 5 && letters >= 3) {
      const s = splitStreet(line);
      if (s.building) { out.street = s.street; out.building = s.building; used.add(i); return; }
    }
    if (!out.lastName && digits === 0 && letters >= 4) {
      const words = line.split(/\s+/).filter((w) => w.replace(NON_LETTER_RE, '').length >= 2);
      if (words.length >= 2 && words.length <= 3) { setName(line); used.add(i); return; }
    }
    if (!out.city && digits === 0 && letters >= 3 && /^м\.\s*\S/i.test(line)) {
      out.city = titleCase(cleanCity(line));
      used.add(i);
    }
  });

  // Країни на листку немає — за кодом телефону.
  if (!out.country && out.phone) {
    out.country = out.phone.startsWith('+380') ? 'UA' : out.phone.startsWith('+31') ? 'NL'
      : out.phone.startsWith('+43') ? 'AT' : out.phone.startsWith('+49') ? 'DE' : null;
  }

  const found = Object.values(out).filter(Boolean).length;
  return found >= 2 ? out : null;
}

type Tess = typeof import('tesseract.js');
let tessPromise: Promise<Tess> | null = null;

/** Фото для OCR: довша сторона ~2400 px, відтінки сірого. */
function imageForOcr(bmp: ImageBitmap): HTMLCanvasElement {
  const k = Math.min(1.5, 2400 / Math.max(bmp.width, bmp.height));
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

/** Фото листка → дані Отримувача (і сирий текст — для підказки, якщо не вдалось). */
export async function recognizeReceiverSheet(
  image: Blob,
  side: 'UA' | 'EU' | null,
): Promise<{ data: ReceiverFromSheet | null; text: string }> {
  const T = await (tessPromise ??= import('tesseract.js'));
  const bmp = await createImageBitmap(image);
  const worker = await T.createWorker(['ukr', 'eng'], T.OEM.LSTM_ONLY);
  try {
    const { data } = await worker.recognize(imageForOcr(bmp));
    return { data: parseReceiverSheet(data.text, side), text: data.text };
  } finally {
    bmp.close?.();
    await worker.terminate().catch(() => {});
  }
}
