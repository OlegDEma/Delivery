import { splitNoteEmphasis } from '@/lib/parcels/note-emphasis';

/**
 * ТЗ docx 19.11.26: нотатка посилки — текст до «!» жирним (див. splitNoteEmphasis).
 */
export function NoteText({ text, className }: { text: string | null | undefined; className?: string }) {
  const { bold, rest } = splitNoteEmphasis(text);
  return (
    <span className={className}>
      {bold && <b className="font-bold">{bold}</b>}
      {rest}
    </span>
  );
}
