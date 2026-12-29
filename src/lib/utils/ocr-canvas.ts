/** Спільне для всіх розпізнавань тексту (OCR) у браузері — ТЗ docx 27.12.26 (п.4). */

type Tess = typeof import('tesseract.js');
let tessPromise: Promise<Tess> | null = null;

/** Рушій OCR — завантажується лише при першому розпізнаванні. */
export function loadTesseract(): Promise<Tess> {
  tessPromise ??= import('tesseract.js');
  return tessPromise;
}

/** Переводить полотно у відтінки сірого (на місці). */
export function toGray(c: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
    d[i] = d[i + 1] = d[i + 2] = y;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Фото для OCR: довша сторона ~`side` px (збільшуємо не більш як у `maxScale`), сіре. */
export function imageForOcr(bmp: ImageBitmap, side: number, maxScale: number): HTMLCanvasElement {
  const k = Math.min(maxScale, side / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  return toGray(c);
}
