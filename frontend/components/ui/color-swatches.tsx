'use client';

import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/** Pick one colour of a palette. */
export function ColorSwatches({ palette, value, onChange }: {
  palette: readonly string[];
  value: string;
  onChange: (color: string) => void;
}) {
  const t = useTranslations('ui');
  return (
    <div className="flex flex-wrap gap-1.5">
      {palette.map((color) => (
        <button
          key={color}
          type="button"
          aria-label={t('colorAria', { color })}
          aria-pressed={value === color}
          onClick={() => onChange(color)}
          className={cn('focus-ring size-7 cursor-pointer rounded-full border-2 transition-transform', value === color ? 'border-foreground scale-110' : 'border-transparent')}
          style={{ background: color }}
        />
      ))}
    </div>
  );
}
