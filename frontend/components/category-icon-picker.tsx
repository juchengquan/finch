'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CATEGORY_ICON, CategoryGlyph } from '@/components/category-glyph';
import { Check, ChevD, Tag } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { PickerFrame } from '@/components/ui/picker-frame';
import { SearchField } from '@/components/ui/search-field';
import { CATEGORY_ICON_GROUPS } from '@/lib/category-icons';
import type { CategoryStyle } from '@/lib/category-style';
import { cn } from '@/lib/utils';

/** The icon of a category in its form: the one it has, and every icon there is to pick
 *  from. `value` null means none of its own, which `noneLabel` says: it shows the
 *  `inherited` one. */
export function CategoryIconPicker({ value, onChange, color, inherited, noneLabel }: {
  value: string | null;
  onChange: (icon: string | null) => void;
  /** What the category is drawn in. */
  color: string;
  inherited: CategoryStyle;
  noneLabel: string;
}) {
  const t = useTranslations('categories');
  const [open, setOpen] = useState(false);
  const name = (icon: string) => (t.has(`icons.${icon}`) ? t(`icons.${icon}`) : icon);
  const said = value === null ? noneLabel : name(value);
  return (
    <>
      <Button
        variant="outline"
        aria-haspopup="dialog"
        aria-label={`${t('dialog.icon')}: ${said}`}
        onClick={() => setOpen(true)}
        className="w-full justify-start px-3 font-normal"
      >
        <CategoryGlyph icon={value ?? inherited.icon} color={color} size={18} />
        <span className="min-w-0 flex-1 truncate text-left">{said}</span>
        <ChevD aria-hidden className="text-muted-foreground opacity-50" />
      </Button>
      <PickerFrame open={open} onOpenChange={setOpen} title={t('dialog.icon')}>
        <IconGrid
          {...{ value, inherited, noneLabel, name }}
          onPick={(icon) => { onChange(icon); setOpen(false); }}
        />
      </PickerFrame>
    </>
  );
}

function IconGrid({ value, onPick, inherited, noneLabel, name }: {
  value: string | null;
  onPick: (icon: string | null) => void;
  inherited: CategoryStyle;
  noneLabel: string;
  name: (icon: string) => string;
}) {
  const t = useTranslations('categories');
  const tPicker = useTranslations('picker');
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  // A group's own name finds all of it, and the stored name finds an icon too, as on iOS.
  const groups = CATEGORY_ICON_GROUPS.map(({ id, icons }) => {
    const title = t(`iconGroups.${id}`);
    const all = !q || title.toLowerCase().includes(q);
    return { id, title, icons: icons.filter((icon) => all || icon.includes(q) || name(icon).toLowerCase().includes(q)) };
  }).filter((group) => group.icons.length > 0);
  return (
    <>
      <SearchField value={query} onChange={setQuery} label={t('dialog.iconSearch')} className="mx-4 shrink-0" />
      <div className="mt-2 min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {!q && (
          <button
            type="button"
            aria-pressed={value === null}
            onClick={() => onPick(null)}
            className="focus-ring hover:bg-muted flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg px-2 text-left text-[15px]"
          >
            <CategoryGlyph icon={inherited.icon} color={inherited.color} />
            <span className="min-w-0 flex-1">{noneLabel}</span>
            {value === null && <Check size={16} aria-hidden className="text-primary shrink-0" strokeWidth={2.4} />}
          </button>
        )}
        {groups.map(({ id, title, icons }) => (
          <section key={id} aria-label={title}>
            <h3 className="text-muted-foreground px-2 pt-3 pb-1 text-[13px] font-semibold">{title}</h3>
            {/* Six in a row on a 320px phone, each as large as a finger. */}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-1">
              {icons.map((icon) => {
                const Glyph = CATEGORY_ICON[icon] ?? Tag;
                return (
                  <button
                    key={icon}
                    type="button"
                    aria-label={name(icon)}
                    title={name(icon)}
                    aria-pressed={value === icon}
                    onClick={() => onPick(icon)}
                    className={cn(
                      'focus-ring flex h-11 cursor-pointer items-center justify-center rounded-lg transition-colors',
                      value === icon ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    <Glyph size={20} strokeWidth={1.9} />
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        {groups.length === 0 && (
          <div className="text-muted-foreground px-4 py-8 text-center text-sm">{tPicker('noMatches', { query: query.trim() })}</div>
        )}
      </div>
    </>
  );
}
