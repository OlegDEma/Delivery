'use client';

interface AddressLinkProps {
  address: string;
  className?: string;
  /** Текст для пошуку на карті, якщо він повніший за видимий (ТЗ 30.12.26: країну не показуємо). */
  mapQuery?: string;
}

export function AddressLink({ address, className, mapQuery }: AddressLinkProps) {
  if (!address) return null;

  const query = encodeURIComponent(mapQuery || address);

  return (
    <a
      href={`https://www.google.com/maps/search/?api=1&query=${query}`}
      target="_blank"
      rel="noopener noreferrer"
      className={`hover:text-blue-600 hover:underline inline ${className || ''}`}
      onClick={(e) => e.stopPropagation()}
      title="Відкрити в Google Maps"
    >
      {address}
    </a>
  );
}
