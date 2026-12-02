'use client';

import { Input } from '@/components/ui/input';
import { ComponentProps, useState } from 'react';
import { sanitizeUkrainianName, UKRAINIAN_NAME_HINT } from '@/lib/utils/ukrainian-name';

interface CapitalizeInputProps extends Omit<ComponentProps<typeof Input>, 'onChange'> {
  value: string;
  onChange: (value: string) => void;
  /**
   * ТЗ docx 27.11.26 (Створення посилки Клієнтом): прізвище та ім'я — «лише українською
   * мовою… зробити неможливим введення іншими мовами». Інші символи не потрапляють у поле,
   * під полем — підказка «Лише українськими літерами».
   */
  ukrainianOnly?: boolean;
}

export function CapitalizeInput({ value, onChange, ukrainianOnly, ...props }: CapitalizeInputProps) {
  const [rejected, setRejected] = useState(false);
  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    let val = e.target.value;
    if (ukrainianOnly) {
      const res = sanitizeUkrainianName(val);
      val = res.value;
      setRejected(res.stripped);
    }
    // Capitalize first letter of each word
    const capitalized = val.replace(/(^|\s|-)\S/g, (match) => match.toUpperCase());
    onChange(capitalized);
  }

  if (!ukrainianOnly) return <Input value={value} onChange={handleChange} {...props} />;
  return (
    <>
      <Input value={value} onChange={handleChange} lang="uk" {...props} />
      {rejected && <p className="text-[11px] text-red-600 mt-0.5">{UKRAINIAN_NAME_HINT}</p>}
    </>
  );
}
