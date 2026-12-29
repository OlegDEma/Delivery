'use client';

import { useLayoutEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { NoteText } from '@/components/shared/note-text';

/**
 * Друкований список посилок рейсу.
 *
 * ТЗ docx 27.12.26 (п.2): «список максимально компактний, без зайвого порожнього рядка» —
 * запис із двох рядків; третій з'являється, лише коли є нотатка або опис місць. Зліва завжди
 * сторона в країні ЄС, справа — в Україні (хто з них Отримувач — байдуже):
 *
 *   Номер    | Місто ЄС + індекс   | Вулиця, № будинку                 | Об'ємна вага  | Місто UA + індекс
 *   посилки  | Телефон ЄС          | Прізвище ім'я (ЄС)       Вартість | Фактична вага | Телефон UA
 *            | Нотатка (30 знаків — один рядок) | Опис місця (місць)
 *
 *  - номер — локальний номер посилки в рейсі («106», «106/3»);
 *  - місто ЄС — в оригіналі; телефон — на 12 цифр (австрійський); телефон платника — жирний;
 *  - вартість — до оплати в євро (оплачена — «оплачено»);
 *  - опис місць — з «Опису місця» кожного місця; не вміщується — третій рядок вищий;
 *  - ваги — загальні по посилці, цілими числами (ТЗ 27.11.26);
 *  - після посилок — решта сторінки порожніми записами («пустографками», ТЗ 19.11.26);
 *  - шрифт 12 кегля (довге в однорядковій клітинці — до 11, не менше — ТЗ 19.11.26).
 *
 * Висоти рядків фіксовані (у пунктах), тож скільки записів уміщується на аркуш, рахується
 * заздалегідь: так останній аркуш доповнюється порожніми записами рівно до кінця сторінки.
 * Маршрутний лист друкується як і раніше (components/shared/print-list-sheets).
 */

export interface TripListRecord {
  kind: 'record';
  key: string;
  /** Локальний номер у рейсі («106», «106/3»). */
  num: string;
  /** Для попередження «не вмістилось»: «№106». */
  label: string;
  /** Сторона в країні ЄС: місто, індекс, адреса, телефон, ПІБ. */
  euCity: string;
  euPostal: string;
  street: string;
  building: string;
  euPhone: string;
  euName: string;
  /** Вартість до оплати («125,50 €» / «оплачено» / ''). */
  cost: string;
  /** Нотатки посилки (кожна — з «!»-виділенням). */
  notes: string[];
  /** Опис місць одним рядком («1) синя сумка; 2) білий пакет»). */
  placesText: string;
  /** Об'ємна / фактична вага: «12,5» і «10». */
  volWeight: string;
  factWeight: string;
  /** Сторона в Україні: місто, індекс, телефон. */
  uaCity: string;
  uaPostal: string;
  uaPhone: string;
  /** Чий телефон жирним — платника. */
  payerSide: 'eu' | 'ua';
}
export interface TripListGhost {
  kind: 'ghost';
  key: string;
  num: string;
  text: string;
}
export type TripListRow = TripListRecord | TripListGhost;

// ── Геометрія (пункти) ────────────────────────────────────────────────────────
const FONT_PT = 12;
const LINE_PT = 13.8; // 12 pt × 1,15
const PAD_PT = 4; // відступи клітинки зверху+знизу
const ROW1_PT = LINE_PT + PAD_PT; // однорядковий рядок
const TITLE_PT = 26;
/** Робоча висота А4: 297 − 25 − 10 мм = 262 мм ≈ 742,7 pt; запас на округлення. */
const PAGE_PT = 742.7 - 8;
/**
 * Лінії рамок поверх висот рядків — з невеликим запасом.
 */
const BORDER_PT = 2.8;

// ── Ширини граф (см): разом 19 см = 21 − 2 × 1 см поля ─────────────────────
const W_NUM = 1.6; // «106/3», «1001/10»
const W_C2 = 4.3; // місто ЄС / телефон (12 цифр)
const W_C4 = 1.5;
const W_C5 = 3.9;
const W_C3 = 19 - W_NUM - W_C2 - W_C4 - W_C5; // вулиця / ПІБ
// Третій рядок ділиться інакше: нотатка на 30 знаків 12 кеглем — близько 6,5 см (жирна ширша).
const W_NOTE = 7.8;
const W_C3A = W_NOTE - W_C2; // частина графи «вулиця / ПІБ» під нотаткою
const W_DESC = 19 - W_NUM - W_NOTE;
const CELL_PAD_PX = 8; // 3pt × 2 з кожного боку + запас

const cmToPx = (cm: number) => (cm / 2.54) * 96;

/** ТЗ docx 27.11.26: «Rotterdam 3011 XZ», «Boompjes 320» — друге значення справа через пробіл. */
function joinInline(main: string | undefined, extra: string | undefined): string {
  return [main, extra].map((v) => (v || '').trim()).filter(Boolean).join(' ');
}

let measureCtx: CanvasRenderingContext2D | null = null;
function textWidthPx(text: string, bold = false): number {
  if (typeof document === 'undefined') return text.length * 8;
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * 8;
  measureCtx.font = `${bold ? 'bold ' : ''}${(FONT_PT * 96) / 72}px Arial, Helvetica, sans-serif`;
  return measureCtx.measureText(text).width;
}

/** Розбити текст на рядки заданої ширини (за словами); слово, довше за рядок, — по літерах. */
function wrapLines(text: string, widthPx: number, bold = false): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (textWidthPx(next, bold) <= widthPx) { cur = next; continue; }
    if (cur) lines.push(cur);
    if (textWidthPx(w, bold) <= widthPx) { cur = w; continue; }
    // Дуже довге слово — ріжемо.
    let piece = '';
    for (const ch of w) {
      if (textWidthPx(piece + ch, bold) > widthPx && piece) { lines.push(piece); piece = ch; } else piece += ch;
    }
    cur = piece;
  }
  if (cur) lines.push(cur);
  return lines;
}

interface Layout {
  /** Рядків тексту в третьому рядку запису (нотатка / опис місць); 0 — рядка немає. */
  lowerLines: number;
  heightPt: number;
}

function layoutRecord(r: TripListRecord): Layout {
  const descW = cmToPx(W_DESC) * 0.96 - CELL_PAD_PX;
  const noteW = cmToPx(W_NOTE) * 0.96 - CELL_PAD_PX;
  const note = r.notes.join('; ');
  const descLines = r.placesText ? wrapLines(r.placesText, descW).length : 0;
  // Текст до «!» — жирний, а отже ширший: міряємо жирним увесь рядок.
  const noteLines = note ? wrapLines(note, noteW, note.includes('!')).length : 0;
  const lowerLines = Math.max(descLines, noteLines);
  const lowerPt = lowerLines ? lowerLines * LINE_PT + PAD_PT : 0;
  return { lowerLines, heightPt: 2 * ROW1_PT + lowerPt + BORDER_PT };
}

const BLANK_PT = 3 * ROW1_PT + 0.4;
const GHOST_PT = ROW1_PT + BORDER_PT;

export function TripParcelListSheets({ title, rows }: { title: string; rows: TripListRow[] }) {
  const sheetsRef = useRef<HTMLDivElement>(null);
  const clipWarnRef = useRef<HTMLSpanElement>(null);

  // Однорядкові клітинки: довге — кеглем до 11 (не менше — ТЗ 19.11.26), далі «…».
  useLayoutEffect(() => {
    const root = sheetsRef.current;
    if (!root) return;
    const clipped: string[] = [];
    root.querySelectorAll<HTMLElement>('[data-fit]').forEach((el) => {
      let size = FONT_PT;
      el.style.fontSize = `${size}pt`;
      const overflows = () => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().width > el.getBoundingClientRect().width - 1;
      };
      while (overflows() && size > 11) {
        size -= 0.5;
        el.style.fontSize = `${size}pt`;
      }
      if (overflows() && el.dataset.label) clipped.push(el.dataset.label);
    });
    if (clipWarnRef.current) {
      clipWarnRef.current.textContent = clipped.length
        ? `Не вмістилось повністю (на папері з «…»): ${clipped.join(', ')}.`
        : '';
    }
  }, [rows]);

  // Розкладка по аркушах: висоти записів відомі наперед (фіксовані рядки).
  const layouts = new Map<string, Layout>();
  for (const r of rows) if (r.kind === 'record') layouts.set(r.key, layoutRecord(r));
  const sheets: { rows: TripListRow[]; blanks: number }[] = [];
  let cur: TripListRow[] = [];
  let left = PAGE_PT - TITLE_PT;
  for (const r of rows) {
    const h = r.kind === 'record' ? layouts.get(r.key)!.heightPt : GHOST_PT;
    if (h > left && cur.length) {
      sheets.push({ rows: cur, blanks: 0 });
      cur = [];
      left = PAGE_PT;
    }
    cur.push(r);
    left -= h;
  }
  // ТЗ 19.11.26: «Після того як усі наявні посилки надруковані — заповнити решту сторінки
  // пустографками».
  sheets.push({ rows: cur, blanks: Math.max(0, Math.floor(left / BLANK_PT)) });

  const recordCount = rows.filter((r) => r.kind === 'record').length;

  return (
    <div className="trip-list">
      {/* @page — А4, поля 25 / 10 / 10 / 10 мм (ТЗ 12.10.26, коментар клієнта). */}
      <style>{`
        @page { size: A4; margin: 2.5cm 1cm 1cm 1cm; }
        .trip-list { font-family: Arial, Helvetica, sans-serif; font-size: ${FONT_PT}pt; color: #000; }
        .trip-list table { width: 19cm; border-collapse: collapse; table-layout: fixed; }
        .trip-list td {
          border: 1px solid #000; padding: 2pt 3pt; vertical-align: middle; line-height: ${LINE_PT}pt;
          overflow: hidden; text-align: left; box-sizing: border-box;
        }
        .trip-list td.r1 { height: ${ROW1_PT}pt; }
        .trip-list td.num { text-align: center; font-weight: bold; }
        .trip-list td.w { text-align: center; }
        .trip-list td.multi { vertical-align: top; }
        /* Записи: зовнішня рамка товща за внутрішні лінії (як у зразку і ТЗ 20.10.26). */
        .trip-list tbody.rec { border: 2px solid #000; break-inside: avoid; page-break-inside: avoid; }
        .trip-list .one { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .trip-list .split { display: flex; justify-content: space-between; gap: 6pt; white-space: nowrap; }
        .trip-list .split > .one { min-width: 0; flex: 1 1 auto; }
        .trip-list .split > .cost { flex: 0 0 auto; }
        .trip-list .clip { overflow: hidden; overflow-wrap: anywhere; }
        .trip-list .sheet-page + .sheet-page { break-before: page; page-break-before: always; }
        .trip-list h1 { font-size: 14pt; font-weight: bold; margin: 0; height: ${TITLE_PT}pt; line-height: ${TITLE_PT - 8}pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        @media screen {
          .trip-list .sheets { overflow-x: auto; }
          .trip-list .sheet-page { width: 21cm; box-sizing: border-box; background: #fff; padding: 2.5cm 1cm 1cm; margin: 0 auto 0.5cm; box-shadow: 0 1px 4px rgba(0,0,0,.15); }
        }
      `}</style>

      {/* ТЗ docx 12.10.26: «Друкувати» — звичайний друк браузера. */}
      <div className="print:hidden sticky top-14 md:top-0 z-20 bg-gray-50 py-2 mb-4 flex flex-wrap gap-2 items-center">
        <Button onClick={() => window.print()}>🖨 Друкувати</Button>
        <Button variant="outline" onClick={() => window.close()}>Закрити</Button>
        <span className="text-sm text-gray-500" style={{ fontFamily: 'inherit', fontSize: 13 }}>
          Посилок: {recordCount} · аркушів А4: {sheets.length}
        </span>
        <span ref={clipWarnRef} className="basis-full text-amber-700 empty:hidden" style={{ fontFamily: 'inherit', fontSize: 13 }} />
      </div>

      <div className="sheets" ref={sheetsRef}>
        {sheets.map((sheet, si) => (
          <div key={si} className="sheet-page">
            {si === 0 && <h1>{title}</h1>}
            <table>
              <colgroup>
                <col style={{ width: `${W_NUM}cm` }} />
                <col style={{ width: `${W_C2}cm` }} />
                <col style={{ width: `${W_C3A}cm` }} />
                <col style={{ width: `${W_C3 - W_C3A}cm` }} />
                <col style={{ width: `${W_C4}cm` }} />
                <col style={{ width: `${W_C5}cm` }} />
              </colgroup>
              {sheet.rows.map((row) => {
                if (row.kind === 'ghost') {
                  return (
                    <tbody key={row.key} className="rec">
                      <tr>
                        <td className="r1 num"><div className="one">{row.num}</div></td>
                        <td colSpan={5} className="r1"><div className="one">{row.text}</div></td>
                      </tr>
                    </tbody>
                  );
                }
                const lay = layouts.get(row.key)!;
                return (
                  <tbody key={row.key} className="rec">
                    <tr>
                      <td rowSpan={lay.lowerLines ? 3 : 2} className="num"><div className="one" data-fit="" data-label={`${row.label} — номер`}>{row.num}</div></td>
                      <td className="r1"><div className="one" data-fit="" data-label={`${row.label} — місто в ЄС`}>{joinInline(row.euCity, row.euPostal)}</div></td>
                      <td colSpan={2} className="r1"><div className="one" data-fit="" data-label={`${row.label} — вулиця`}>{joinInline(row.street, row.building)}</div></td>
                      <td className="r1 w">{row.volWeight}</td>
                      <td className="r1"><div className="one" data-fit="" data-label={`${row.label} — місто в Україні`}>{joinInline(row.uaCity, row.uaPostal)}</div></td>
                    </tr>
                    <tr>
                      <td className="r1">
                        <div className="one" data-fit="" data-label={`${row.label} — телефон у ЄС`}>
                          {row.payerSide === 'eu' ? <b>{row.euPhone}</b> : row.euPhone}
                        </div>
                      </td>
                      <td colSpan={2} className="r1">
                        <div className="split">
                          <span className="one" data-fit="" data-label={`${row.label} — ПІБ`}>{row.euName}</span>
                          <span className="cost">{row.cost}</span>
                        </div>
                      </td>
                      <td className="r1 w">{row.factWeight}</td>
                      <td className="r1">
                        <div className="one" data-fit="" data-label={`${row.label} — телефон в Україні`}>
                          {row.payerSide === 'ua' ? <b>{row.uaPhone}</b> : row.uaPhone}
                        </div>
                      </td>
                    </tr>
                    {lay.lowerLines > 0 && (
                      <tr>
                        <td colSpan={2} className="multi" style={{ height: `${lay.lowerLines * LINE_PT + PAD_PT}pt` }}>
                          <div className="clip" style={{ maxHeight: `${lay.lowerLines * LINE_PT}pt` }}>
                            {row.notes.map((n, i) => (
                              <span key={i}>{i > 0 && '; '}<NoteText text={n} /></span>
                            ))}
                          </div>
                        </td>
                        <td colSpan={3} className="multi">
                          <div className="clip" style={{ maxHeight: `${lay.lowerLines * LINE_PT}pt` }}>{row.placesText}</div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                );
              })}
              {/* ТЗ 19.11.26: решта сторінки — порожні записи для вписування від руки. */}
              {Array.from({ length: sheet.blanks }, (_, bi) => (
                <tbody key={`b-${si}-${bi}`} className="rec">
                  <tr><td rowSpan={3} className="num"></td><td className="r1"></td><td colSpan={2} className="r1"></td><td className="r1"></td><td className="r1"></td></tr>
                  <tr><td className="r1"></td><td colSpan={2} className="r1"></td><td className="r1"></td><td className="r1"></td></tr>
                  <tr><td colSpan={2} className="r1"></td><td colSpan={3} className="r1"></td></tr>
                </tbody>
              ))}
            </table>
          </div>
        ))}
      </div>
    </div>
  );
}
