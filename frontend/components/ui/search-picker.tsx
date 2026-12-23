'use client';

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Plus, Search, X } from '@/components/icons';
import { Drawer as DrawerPrimitive } from '@base-ui/react/drawer';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useIsDesktop } from '@/components/use-is-desktop';
import { cn } from '@/lib/utils';

export interface PickerOption {
  id: string;
  label: string;
  /** What else a search finds it by, and its second line in the results: a
   *  category's path, an account's currency. */
  detail?: string;
  /** Show `detail` also when nothing is searched for. */
  showDetail?: boolean;
  leading?: ReactNode;
  badge?: ReactNode;
  /** How deep it sits in a tree. */
  depth?: number;
  /** The heading it stands under. Options of one group must be next to each other. */
  group?: string;
}

interface SearchPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** The search box's name and placeholder. */
  searchLabel: string;
  options: readonly PickerOption[];
  /** The picked one, or all of them when several can be. */
  selected: string | null | readonly string[];
  onPick: (id: string) => void;
  /** Offer to add what was typed when no option has that name. */
  create?: { label: (name: string) => string; onCreate: (name: string) => void };
  /** What the search box starts with. */
  initialQuery?: string;
  /** What it says when there are no options at all. */
  emptyText?: string;
}

const CREATE = ' create';
/** More rows than anyone scrolls through; typing finds the rest. */
const MOST = 200;

/**
 * Pick from a list that can be searched: accounts, categories, merchants, tags.
 * Type to narrow it, arrows and Enter to pick, or click. With `selected` as a list
 * it stays open and each pick is a toggle.
 */
export function SearchPicker({ open, onOpenChange, title, ...body }: SearchPickerProps) {
  const isDesktop = useIsDesktop();
  const close = () => onOpenChange(false);
  if (isDesktop) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        {/* One height, so the box doesn't jump as the search narrows. */}
        <DialogContent aria-describedby={undefined} className="flex h-[min(34rem,80dvh)] flex-col gap-0 overflow-hidden p-0 md:max-w-md">
          <DialogTitle className="px-4 pt-4 pr-12 pb-3 text-base">{title}</DialogTitle>
          {open && <PickerBody {...body} close={close} />}
        </DialogContent>
      </Dialog>
    );
  }
  // A phone gets a drawer from the bottom, as on iOS: it keeps the page in
  // view, swipes away, and leaves the list the room to scroll.
  return (
    <DrawerPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DrawerPrimitive.Portal>
        <DrawerPrimitive.Backdrop className="bg-black/40 fixed inset-0 z-50 md:hidden" />
        <DrawerPrimitive.Viewport className="fixed inset-0 z-50 flex items-end justify-center md:hidden">
          <DrawerPrimitive.Popup className="bg-background flex max-h-[85dvh] w-full flex-col rounded-t-2xl border border-b-0 shadow-lg outline-none">
            <div aria-hidden className="bg-border mx-auto mt-2 h-1 w-10 shrink-0 rounded-full" />
            <DrawerPrimitive.Title className="px-4 pt-3 pr-12 pb-3 text-base">{title}</DrawerPrimitive.Title>
            <button
              type="button"
              aria-label="Close"
              onClick={close}
              className="text-muted-foreground hover:text-foreground absolute top-3 right-3 rounded-md p-2"
            >
              <X size={18} />
            </button>
            {open && <PickerBody {...body} close={close} />}
          </DrawerPrimitive.Popup>
        </DrawerPrimitive.Viewport>
      </DrawerPrimitive.Portal>
    </DrawerPrimitive.Root>
  );
}

function PickerBody({
  searchLabel, options, selected, onPick, create, initialQuery = '', emptyText, close,
}: Omit<SearchPickerProps, 'open' | 'onOpenChange' | 'title'> & { close: () => void }) {
  const t = useTranslations('picker');
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(initialQuery);
  const many = Array.isArray(selected);
  const isPicked = (id: string) => (many ? selected.includes(id) : selected === id);

  const q = query.trim().toLowerCase();
  const matches = useMemo(
    () => (q ? options.filter((o) => `${o.label}\n${o.detail ?? ''}`.toLowerCase().includes(q)) : options),
    [options, q],
  );
  const found = matches.slice(0, MOST);
  const canCreate = !!create && q !== '' && !options.some((o) => o.label.trim().toLowerCase() === q);
  const ids = [...found.map((o) => o.id), ...(canCreate ? [CREATE] : [])];

  // The highlighted row: what the arrows last reached, else the picked option, else
  // the first. Nothing is worked out in an effect, so it is right at once.
  const [reached, setReached] = useState<string | null>(null);
  const active = reached !== null && ids.includes(reached)
    ? reached
    : (!q && !many && ids.find(isPicked)) || ids[0];

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, q]);

  const run = (id: string | undefined) => {
    if (id === undefined) return;
    if (id === CREATE) create!.onCreate(query.trim());
    else onPick(id);
    if (many) {
      setQuery('');
      setReached(id === CREATE ? null : id);
    } else close();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // A name being composed (pinyin) uses these keys itself.
    if (e.nativeEvent.isComposing) return;
    const at = ids.indexOf(active!);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: ids.length - 1 }[e.key];
    if (e.key === 'Enter') {
      e.preventDefault();
      run(active);
    } else if (to !== undefined && ids.length > 0) {
      e.preventDefault();
      setReached(ids[Math.min(ids.length - 1, Math.max(0, to))]);
    }
  };

  const row = (id: string) => ({
    id: `${listId}-${ids.indexOf(id)}`,
    role: 'option',
    'aria-selected': id !== CREATE && isPicked(id),
    'data-active': id === active,
    onMouseMove: () => setReached(id),
    onClick: () => run(id),
  });
  const rowClass = 'data-[active=true]:bg-muted flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5';

  return (
    <>
      <label className="bg-secondary focus-within:ring-ring/60 mx-4 flex h-11 shrink-0 items-center gap-2.5 rounded-xl px-3.5 focus-within:ring-2 md:h-10">
        <Search size={16} aria-hidden className="text-muted-foreground shrink-0" />
        <input
          value={query}
          onChange={(e) => { setQuery(e.target.value); setReached(null); }}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-label={searchLabel}
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={active === undefined ? undefined : `${listId}-${ids.indexOf(active)}`}
          aria-autocomplete="list"
          placeholder={searchLabel}
          className="placeholder:text-muted-foreground w-full min-w-0 bg-transparent text-base outline-none md:text-sm"
        />
      </label>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={searchLabel}
        aria-multiselectable={many || undefined}
        className="mt-2 min-h-0 flex-1 overflow-y-auto px-2 pb-2"
      >
        {found.map((o, i) => (
          <div key={o.id} role="presentation">
            {o.group !== undefined && o.group !== found[i - 1]?.group && (
              <div role="presentation" className="text-muted-foreground px-2 pt-3 pb-1 text-[13px] font-semibold">{o.group}</div>
            )}
            <div {...row(o.id)} className={rowClass} style={!q && o.depth ? { paddingLeft: `${0.5 + o.depth * 1.25}rem` } : undefined}>
              {o.leading}
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1.5 text-[15px]">
                  <span className="truncate">{o.label}</span>
                  {o.badge}
                </span>
                {o.detail && (q || o.showDetail) && <span className="text-muted-foreground block truncate text-[12px] leading-4">{o.detail}</span>}
              </span>
              {isPicked(o.id) && <Check size={16} aria-hidden className="text-primary shrink-0" strokeWidth={2.4} />}
            </div>
          </div>
        ))}
        {canCreate && (
          <div {...row(CREATE)} className={cn(rowClass, 'text-primary text-[15px]')}>
            <span aria-hidden className="flex w-6 shrink-0 justify-center"><Plus size={18} /></span>
            <span className="min-w-0 truncate">{create!.label(query.trim())}</span>
          </div>
        )}
        {matches.length > MOST && <div className="text-muted-foreground px-4 py-3 text-center text-[13px]">{t('more', { count: matches.length - MOST })}</div>}
        {ids.length === 0 && (
          <div className="text-muted-foreground px-4 py-8 text-center text-sm">{q ? t('noMatches', { query: query.trim() }) : emptyText ?? t('empty')}</div>
        )}
      </div>
    </>
  );
}
