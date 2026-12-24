'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Calendar, Chart, Clock, Cog, Doc, Eye, List, Plus, Search, Swap, Tag, Target, Wallet, type LucideIcon } from '@/components/icons';
import { CATEGORY_ICON } from '@/components/category-glyph';
import { SETTINGS_PAGES } from '@/components/settings-pages';
import { useHydrated } from '@/components/use-hydrated';
import { useMoney } from '@/components/use-money';

// r.icon is a string short-name (defined inline above and in the
// transaction results). Resolve to the typed lucide component so the
// palette row can stay declarative.
const ICON_FOR: Record<string, typeof Wallet> = {
  wallet: Wallet,
  doc: Doc,
  list: List,
  target: Target,
  chart: Chart,
  calendar: Calendar,
  plus: Plus,
  cog: Cog,
  clock: Clock,
  swap: Swap,
  tag: Tag,
  eye: Eye,
};
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { MOBILE_INSTANT_CLOSE } from '@/components/ui/motion';
import { effectiveCategory } from '@/lib/category-style';
import { useFinanceStore } from '@/lib/store';
import { useLedger } from '@/components/ledger-provider';
import { useTransactionDialog } from '@/components/transaction-dialog';
import { useAddFromHere } from '@/components/add-expense-dialog';
import { usePrivacy } from '@/lib/use-privacy';

// The set of pages we expose to the palette. `labelKey` is looked up under
// `nav.*` for visible text; `keywords` are matching aliases — kept English
// because they're internal search aliases, not user-facing copy.
// `action: 'add-expense'` opens the add-expense sheet instead of navigating.
// One entry per destination: the same href twice listed "Scheduled" twice
// under one key (React warned about the duplicate). `id` is the result key.
const PAGES: { id: string; labelKey: string; href?: string; action?: 'add-expense' | 'toggle-privacy'; icon: string | LucideIcon; keywords: string[] }[] = [
  { id: 'accounts', labelKey: 'accounts', href: '/accounts', icon: 'wallet', keywords: ['balance', 'net worth'] },
  { id: 'activity', labelKey: 'activity', href: '/activity', icon: 'list', keywords: ['activity', 'feed', 'history'] },
  { id: 'budgets', labelKey: 'budgets', href: '/budgets', icon: 'target', keywords: ['spending', 'limit', 'goals', 'save', 'income'] },
  { id: 'insights', labelKey: 'insights', href: '/insights', icon: 'chart', keywords: ['analytics', 'reports'] },
  { id: 'scheduled', labelKey: 'scheduled', href: '/scheduled', icon: 'calendar', keywords: ['bills', 'upcoming', 'subscriptions', 'templates'] },
  { id: 'add-expense', labelKey: 'add', action: 'add-expense', icon: 'plus', keywords: ['new', 'expense', 'transaction'] },
  { id: 'privacy', labelKey: 'privacy', action: 'toggle-privacy', icon: 'eye', keywords: ['privacy', 'blur', 'hide', 'amounts', 'mask'] },
  { id: 'settings', labelKey: 'settings', href: '/settings', icon: 'cog', keywords: ['preferences'] },
  { id: 'pending', labelKey: 'pending', href: '/pending', icon: 'clock', keywords: ['confirm'] },
  { id: 'transfers', labelKey: 'transfers', href: '/transfers', icon: 'swap', keywords: ['move'] },
  // "settings" finds them all.
  ...SETTINGS_PAGES.map((page) => ({ ...page, labelKey: page.id, keywords: ['settings', ...page.keywords] })),
];

interface CommandPaletteValue {
  open: () => void;
  close: () => void;
}
const Ctx = createContext<CommandPaletteValue | null>(null);

export function useCommandPalette(): CommandPaletteValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useCommandPalette must be used inside CommandPaletteProvider');
  return v;
}

/** Button that opens the palette. Replaces the placeholder search affordance in headers. */
export function SearchButton({ className }: { className?: string }) {
  const { open } = useCommandPalette();
  const tShell = useTranslations('shell');
  // 44px touch target on mobile (WCAG 2.5.5); 36px on desktop top bar where
  // the cursor handles precision and chrome density matters more.
  return (
    <Button
      variant="outline"
      size="icon"
      className={cn('size-11 rounded-full md:size-9', className)}
      aria-label={tShell('search')}
      onClick={open}
    >
      <Search size={16} />
    </Button>
  );
}

interface Result {
  key: string;
  group: string;
  label: string;
  hint?: string;
  /** A short-name (ICON_FOR, or a category's icon), or the icon itself. */
  icon: string | LucideIcon;
  /** Hex `#rrggbb` to tint the icon chip. Omitted = neutral chip. */
  iconColor?: string;
  run: () => void;
}

const lc = (s: string) => s.toLowerCase();
function matches(query: string, haystack: string): boolean {
  if (!query) return true;
  return lc(haystack).includes(lc(query));
}

export function CommandPaletteProvider({ children }: { children: React.ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);
  const value = useMemo(() => ({ open, close }), [open, close]);

  // Global Cmd+K / Ctrl+K hotkey. Listening on `window` so the shortcut works
  // regardless of focused element (input, button, scroll container, etc.).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isHotkey = (e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K');
      if (!isHotkey) return;
      e.preventDefault();
      setIsOpen((o) => !o);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <Ctx.Provider value={value}>
      {children}
      <CommandPaletteDialog open={isOpen} onOpenChange={setIsOpen} />
    </Ctx.Provider>
  );
}

function CommandPaletteDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const tPalette = useTranslations('palette');
  // Body lives in a child component that mounts fresh each time `open` flips on,
  // so query/highlight reset to their initial values without a state-in-effect.
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className={cn('top-[15%] max-w-[calc(100%-2rem)] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl', MOBILE_INSTANT_CLOSE)}
      >
        <DialogTitle className="sr-only">{tPalette('title')}</DialogTitle>
        <DialogDescription className="sr-only">{tPalette('description')}</DialogDescription>
        {open && <PaletteBody close={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function PaletteBody({ close }: { close: () => void }) {
  const { fmt } = useMoney();
  const router = useRouter();
  const { activeId } = useLedger();
  const { openTransaction, leaveTransaction } = useTransactionDialog();
  const add = useAddFromHere();
  const { toggle: togglePrivacy } = usePrivacy();
  // Until there is a ledger it finds pages only: the store holds the demo seed.
  const hydrated = useHydrated();
  const transactions = useFinanceStore((s) => s.transactions);
  const counterparties = useFinanceStore((s) => s.counterparties);
  const categories = useFinanceStore((s) => s.categories);
  const accounts = useFinanceStore((s) => s.accounts);
  const tags = useFinanceStore((s) => s.tags);
  const tNav = useTranslations('nav');
  const tGroups = useTranslations('palette.groups');
  const tPalette = useTranslations('palette');
  // An open transaction closes first, or asks about its unsaved changes.
  const go = useCallback((href: string) => leaveTransaction(() => router.push(href)), [leaveTransaction, router]);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo<Result[]>(() => {
    const q = query.trim();
    const out: Result[] = [];

    // Pages (filtered when there's a query). The visible label flows through
    // the active translation; the user's query is matched against both the
    // localised label and the keyword aliases so "balance" still finds
    // Accounts regardless of UI language.
    const pageMatches = PAGES.filter((p) => {
      if (p.action === 'add-expense' && !hydrated) return false;
      const label = tNav(p.labelKey);
      return matches(q, label) || p.keywords.some((k) => matches(q, k));
    });
    for (const p of pageMatches) {
      out.push({
        key: `page:${p.id}`,
        group: tGroups('pages'),
        label: tNav(p.labelKey),
        icon: p.icon,
        run: () => {
          if (p.action === 'add-expense') add();
          else if (p.action === 'toggle-privacy') togglePrivacy();
          else if (p.href) go(p.href);
          close();
        },
      });
    }

    if (q && hydrated) {
      // Transactions: match merchant or note. Scope to active ledger.
      const txMatches = transactions
        .filter((t) => (t.ledgerId ?? 'personal') === activeId)
        .filter((t) => matches(q, t.merchant) || (t.note ? matches(q, t.note) : false))
        .slice(0, 8);
      for (const t of txMatches) {
        out.push({
          key: `tx:${t.id}`,
          group: tGroups('transactions'),
          label: t.merchant,
          hint: `${t.date} · ${fmt(t.amount, { signed: true })}`,
          icon: 'doc',
          run: () => {
            openTransaction(t.id);
            close();
          },
        });
      }

      // Merchants (counterparties) — global, not ledger-scoped.
      const cpMatches = counterparties
        .filter((c) => matches(q, c.name))
        .slice(0, 5);
      for (const c of cpMatches) {
        out.push({
          key: `cp:${c.id}`,
          group: tGroups('merchants'),
          label: c.name,
          icon: 'tag',
          run: () => {
            go(`/merchants/${c.id}`);
            close();
          },
        });
      }

      // Categories — their transactions.
      const catById = new Map(categories.map((c) => [c.id, c]));
      const catMatches = categories
        .filter((c) => c.ledgerId === activeId)
        .filter((c) => matches(q, c.name))
        .slice(0, 5);
      for (const c of catMatches) {
        const style = effectiveCategory(c, catById);
        out.push({
          key: `cat:${c.id}`,
          group: tGroups('categories'),
          label: c.name,
          icon: style.icon ?? 'tag',
          iconColor: style.color,
          run: () => {
            go(`/categories/${c.id}`);
            close();
          },
        });
      }

      // Accounts.
      const acctMatches = accounts
        .filter((a) => a.ledgerId === activeId && a.isActive !== false)
        .filter((a) => matches(q, a.name))
        .slice(0, 5);
      for (const a of acctMatches) {
        out.push({
          key: `acct:${a.id}`,
          group: tGroups('accounts'),
          label: a.name,
          icon: 'wallet',
          run: () => {
            go(`/accounts/${a.id}`);
            close();
          },
        });
      }

      // Tags.
      const tagMatches = tags
        .filter((t) => t.ledgerId === activeId)
        .filter((t) => matches(q, t.name))
        .slice(0, 5);
      for (const t of tagMatches) {
        out.push({
          key: `tag:${t.id}`,
          group: tGroups('tags'),
          label: t.name,
          icon: 'tag',
          run: () => {
            go(`/tags/${t.id}`);
            close();
          },
        });
      }
    }

    return out;
  }, [query, transactions, counterparties, categories, accounts, tags, activeId, go, openTransaction, add, togglePrivacy, hydrated, close, tNav, tGroups, fmt]);

  // Group results in source order so the headings appear in the natural order
  // each kind was appended above. A Map preserves insertion order.
  const grouped = useMemo(() => {
    const m = new Map<string, Result[]>();
    for (const r of results) {
      const arr = m.get(r.group) ?? [];
      arr.push(r);
      m.set(r.group, arr);
    }
    return [...m.entries()];
  }, [results]);

  // Clamp the highlight to the visible range without an effect — `highlight`
  // can drift past `results.length` as the user types; we just bound it at
  // render time and use this derived value everywhere.
  const safeHighlight = Math.min(highlight, Math.max(0, results.length - 1));

  const activate = useCallback(
    (idx: number) => {
      const r = results[idx];
      if (r) r.run();
    },
    [results],
  );

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight(Math.min(results.length - 1, safeHighlight + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight(Math.max(0, safeHighlight - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      activate(safeHighlight);
    }
  };

  // Scroll the highlighted row into view as the user navigates with arrows.
  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLButtonElement>(`[data-idx="${safeHighlight}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [safeHighlight]);

  return (
    <>
      <div className="flex items-center gap-3 border-b border-border px-4 py-3">
        <Search size={16} className="text-muted-foreground" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKey}
          placeholder={tPalette('placeholder')}
          aria-label={tPalette('ariaLabel')}
          autoFocus
          className="placeholder:text-muted-foreground w-full bg-transparent text-base outline-none md:text-sm"
        />
        <kbd className="text-muted-foreground hidden text-xs sm:inline">
          esc
        </kbd>
      </div>
      <div ref={listRef} className="max-h-[60vh] overflow-y-auto py-1">
        {results.length === 0 ? (
          <div className="text-muted-foreground px-4 py-6 text-center text-sm">{tPalette('noResults')}</div>
        ) : (
          grouped.map(([group, items]) => (
            <div key={group} className="mb-1">
              <div className="text-muted-foreground px-3 pt-2 pb-1 text-xs font-semibold">
                {group}
              </div>
              {items.map((r) => {
                const idx = results.indexOf(r);
                const active = idx === safeHighlight;
                const RowIcon = (typeof r.icon !== 'string' ? r.icon : r.iconColor ? CATEGORY_ICON[r.icon] : ICON_FOR[r.icon]) ?? Doc;
                return (
                  <button
                    key={r.key}
                    type="button"
                    data-idx={idx}
                    onMouseEnter={() => setHighlight(idx)}
                    onClick={() => activate(idx)}
                    className={cn(
                      'flex w-full items-center gap-3 px-3 py-2 text-left text-sm',
                      active ? 'bg-secondary text-foreground' : 'text-foreground',
                    )}
                  >
                    <span
                      className="flex size-7 items-center justify-center rounded-md"
                      style={
                        r.iconColor
                          ? { background: r.iconColor, color: 'white' }
                          : { background: 'var(--secondary)' }
                      }
                    >
                      <RowIcon size={14} />
                    </span>
                    <span className="flex-1 truncate">{r.label}</span>
                    {r.hint && <span className="text-muted-foreground shrink-0 text-[11px]">{r.hint}</span>}
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>
      <div className="bg-muted/30 text-muted-foreground border-border flex items-center justify-between border-t px-4 py-2 text-[10px]">
        <span>{tPalette('shortcutsHint')}</span>
        <span>⌘K</span>
      </div>
    </>
  );
}
