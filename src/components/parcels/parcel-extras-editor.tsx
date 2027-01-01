'use client';

import { useCallback, useState } from 'react';
import { Camera, X } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { FieldHint } from '@/components/shared/field-hint';
import { NOTE_MAX, limitNoteInput } from '@/lib/constants/note';
import { compressImageForUpload, PHOTO_TOO_LARGE_MESSAGE } from '@/lib/utils/image-compress';

/**
 * ТЗ docx 19.11.26: «при редагуванні створеної раніше посилки мають бути доступні абсолютно
 * усі функції та вікна що і при створенні. Зокрема має бути можливим додати примітку
 * (відредагувати її) та додати фото».
 *
 * Один блок «Примітка і фото» для обох форм Працівника (створення і «Редагувати»):
 *  - наявні нотатки посилки (нотатка Клієнта з замовлення і «Додати нотатку») — можна
 *    виправити текст (порожній текст — нотатку прибрано);
 *  - нова примітка;
 *  - фото: наявні і нові (стискаються перед відправкою — ліміт хостингу 4,5 МБ, ТЗ 30.10.26).
 * Зміни застосовуються разом із «Створити» / «Зберегти» (commit після збереження посилки).
 */

export interface ExistingNote {
  /** id запису-нотатки; 'client' — нотатка Клієнта з форми замовлення. */
  id: string;
  text: string;
  /** Підпис: хто і коли (або «Нотатка Клієнта»). */
  meta: string;
}

export function useParcelExtrasDraft() {
  const [notes, setNotes] = useState<(ExistingNote & { draft: string })[]>([]);
  const [newNote, setNewNote] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [newPhotos, setNewPhotos] = useState<{ file: File; url: string }[]>([]);

  const load = useCallback((existing: ExistingNote[], existingPhotos: string[]) => {
    setNotes(existing.map((n) => ({ ...n, draft: n.text })));
    setPhotos(existingPhotos);
  }, []);

  function addFiles(files: FileList | null) {
    if (!files?.length) return;
    const next = Array.from(files).map((file) => ({ file, url: URL.createObjectURL(file) }));
    setNewPhotos((prev) => [...prev, ...next]);
  }
  function removeNewPhoto(i: number) {
    setNewPhotos((prev) => {
      const p = prev[i];
      if (p) URL.revokeObjectURL(p.url);
      return prev.filter((_, idx) => idx !== i);
    });
  }

  /**
   * Застосувати зміни до збереженої посилки. includeNewNote=false — нову примітку вже
   * передано в самому запиті створення (POST /api/parcels, поле note).
   * Повертає тексти помилок (порожньо — усе збережено).
   */
  async function commit(parcelId: string, opts: { includeNewNote?: boolean } = {}): Promise<string[]> {
    const errors: string[] = [];
    const json = (method: string, body: unknown) => fetch(`/api/parcels/${parcelId}/notes`, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    for (const n of notes) {
      const text = n.draft.replace(/\s+/g, ' ').trim();
      if (text === n.text.replace(/\s+/g, ' ').trim()) continue;
      const res = await json('PATCH', { entryId: n.id, text }).catch(() => null);
      if (!res?.ok) {
        const d = await res?.json().catch(() => null);
        errors.push(d?.error || 'Не вдалося змінити примітку');
      }
    }
    if (opts.includeNewNote !== false && newNote.trim()) {
      const res = await json('POST', { text: newNote }).catch(() => null);
      if (!res?.ok) {
        const d = await res?.json().catch(() => null);
        errors.push(d?.error || 'Не вдалося додати примітку');
      }
    }
    for (const p of newPhotos) {
      try {
        const formData = new FormData();
        formData.append('file', await compressImageForUpload(p.file));
        const res = await fetch(`/api/parcels/${parcelId}/photos`, { method: 'POST', body: formData });
        if (!res.ok) {
          const d = await res.json().catch(() => null);
          errors.push(res.status === 413 ? PHOTO_TOO_LARGE_MESSAGE : d?.error || 'Не вдалося завантажити фото');
        }
      } catch {
        errors.push('Не вдалося завантажити фото — немає звʼязку з сервером');
      }
    }
    return errors;
  }

  return { notes, setNotes, newNote, setNewNote, photos, newPhotos, load, addFiles, removeNewPhoto, commit };
}

export type ParcelExtrasDraft = ReturnType<typeof useParcelExtrasDraft>;

/** ТЗ docx 30.12.26 (п.10): скільки з 40 знаків нотатки використано. */
function NoteCounter({ text }: { text: string }) {
  const over = text.length > NOTE_MAX;
  return <div className={`text-[11px] text-right mt-0.5 ${over ? 'text-amber-700' : 'text-gray-400'}`}>{text.length}/{NOTE_MAX}</div>;
}

export function ParcelExtrasEditor({ draft }: { draft: ParcelExtrasDraft }) {
  const { notes, setNotes } = draft;
  return (
    <div className="space-y-3">
      {notes.map((n, i) => (
        <div key={n.id}>
          <Label className="text-xs text-gray-500">{n.meta}</Label>
          <Textarea
            value={n.draft}
            onChange={(e) => {
              const v = limitNoteInput(e.target.value, n.draft);
              setNotes((prev) => prev.map((x, idx) => (idx === i ? { ...x, draft: v } : x)));
            }}
            rows={1}
            className="text-base"
            data-field={`note-${i}`}
          />
          <NoteCounter text={n.draft} />
          {!n.draft.trim() && n.text.trim() && (
            <div className="text-[11px] text-amber-700 mt-0.5">Порожній текст — примітку буде прибрано.</div>
          )}
        </div>
      ))}
      <div>
        <Label className="text-sm">
          {notes.length ? 'Нова примітка' : 'Примітка'}{' '}
          <FieldHint text="Друкується у списку посилок рейсу (графа «Примітка»). Текст до знаку «!» виділяється жирним — напр. «Крихке! дзвонити після 18». До 40 знаків — щоб уміщалась в один рядок." />
        </Label>
        <Textarea
          value={draft.newNote}
          onChange={(e) => draft.setNewNote(limitNoteInput(e.target.value))}
          placeholder="Напр. Крихке! дзвонити після 18"
          rows={1}
          className="text-base"
          data-field="new-note"
        />
        <NoteCounter text={draft.newNote} />
      </div>
      <div className="space-y-2">
        <Label className="text-sm">Фото</Label>
        <div className="flex gap-2 flex-wrap items-center">
          {draft.photos.map((url, i) => (
            <a key={url} href={url} target="_blank" rel="noopener noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt={`Фото ${i + 1}`} className="w-16 h-16 object-cover rounded-lg border hover:opacity-80" />
            </a>
          ))}
          {draft.newPhotos.map((p, i) => (
            <div key={p.url} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt={`Нове фото ${i + 1}`} className="w-16 h-16 object-cover rounded-lg border border-blue-300" />
              <button
                type="button"
                onClick={() => draft.removeNewPhoto(i)}
                className="absolute -top-1.5 -right-1.5 bg-white border rounded-full p-0.5 text-gray-500 hover:text-red-600"
                aria-label="Прибрати фото"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm border rounded-md bg-white cursor-pointer hover:bg-gray-50 transition-colors">
            <Camera className="w-4 h-4 text-gray-500" />
            Додати фото
            <input
              type="file"
              accept="image/*"
              capture="environment"
              multiple
              className="hidden"
              onChange={(e) => { draft.addFiles(e.target.files); e.target.value = ''; }}
              data-testid="extras-photo-input"
            />
          </label>
        </div>
        {draft.newPhotos.length > 0 && (
          <div className="text-xs text-gray-500">Нові фото збережуться разом із посилкою.</div>
        )}
      </div>
    </div>
  );
}
