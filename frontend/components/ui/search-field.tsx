'use client';

import { Search } from '@/components/icons';
import { cn } from '@/lib/utils';

/** The search box at the top of a list. `label` is its accessible name. */
export function SearchField({
  value,
  onChange,
  label,
  placeholder,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  className?: string;
}) {
  return (
    <label
      className={cn(
        'bg-secondary focus-within:ring-ring/60 flex h-11 min-w-0 items-center gap-2.5 rounded-xl px-3.5 focus-within:ring-2 md:h-10',
        className,
      )}
    >
      <Search size={16} aria-hidden className="text-muted-foreground shrink-0" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        placeholder={placeholder ?? label}
        // 16px on a phone: iOS Safari zooms the page into anything smaller.
        className="placeholder:text-muted-foreground w-full min-w-0 bg-transparent text-base outline-none md:text-sm"
      />
    </label>
  );
}
