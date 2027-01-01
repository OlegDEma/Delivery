'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils';

interface BreadcrumbItem {
  label: string;
  href?: string;
}

interface BreadcrumbsProps {
  items: BreadcrumbItem[];
  /** ТЗ docx 30.12.26 (п.6): замість останнього пункту шляху — свій вміст (ІТН і ТТН посилки). */
  children?: ReactNode;
  className?: string;
}

export function Breadcrumbs({ items, children, className }: BreadcrumbsProps) {
  return (
    <nav className={cn('flex flex-wrap items-center gap-1.5 text-sm text-gray-400 mb-3', className)}>
      {items.map((item, i) => (
        <span key={i} className="flex items-center gap-1.5">
          {i > 0 && <span>/</span>}
          {item.href ? (
            <Link href={item.href} className="hover:text-blue-600 transition-colors">
              {item.label}
            </Link>
          ) : (
            <span className="text-gray-700">{item.label}</span>
          )}
        </span>
      ))}
      {children && <><span>/</span>{children}</>}
    </nav>
  );
}
