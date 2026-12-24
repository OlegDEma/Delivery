import { ExternalLink } from 'lucide-react';
import { isValidNpTtn } from '@/lib/parcels/ttn-reminder';

/**
 * ТЗ docx 23.12.26 (п.5): «Далі Клієнт відслідковує свою посилку по сторінці Нової пошти» —
 * посилання одразу на цю ТТН. Для номерів не Нової пошти (не 14 цифр) не показуємо.
 */
export function NpTrackingLink({ ttn, className = '' }: { ttn: string | null | undefined; className?: string }) {
  if (!isValidNpTtn(ttn)) return null;
  const number = (ttn ?? '').replace(/\s/g, '');
  return (
    <a
      href={`https://novaposhta.ua/tracking/?cargo_number=${number}`}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-1 text-blue-600 hover:underline ${className}`}
    >
      Відстежити на сайті Нової пошти <ExternalLink className="w-3 h-3" aria-hidden />
    </a>
  );
}
