// frontend/components/DesktopShell.tsx — the desktop sidebar + top bar.
// The two desktop-only chrome pieces of the single-render PageShell: the
// sidebar (220px open / 60px collapsed) and the top bar (with breadcrumb or
// headerTitle). Both are hidden below the md (768px) breakpoint by CSS; the
// shell no longer switches trees by JS viewport, so page children keep their
// state across the breakpoint.

'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Fragment } from 'react';
import { useTranslations } from 'next-intl';

import { ArrowR, Calendar, Chart, Chev, ChevU, Cog, Doc, Grid, List, Menu, Plus, Sparkle, Store, Tag, Target, Wallet } from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAddFromHere } from '@/components/add-expense-dialog';
import { useHydrated } from '@/components/use-hydrated';
import { SearchButton } from '@/components/command-palette';
import { SETTINGS_PAGES } from '@/components/settings-pages';
import { MOCK } from '@/lib/data';
import { useFinanceStore } from '@/lib/store';
import { cn } from '@/lib/utils';
import type { ShellChromeProps, Tab } from './shell-types';

// Detail routes (`/<section>/<id>`) that show a breadcrumb in the desktop
// header. The label is looked up from `nav.<section>`; `name` resolves the
// detail row's display string (live store row when available).
const BREADCRUMB_SECTIONS: Record<string, { navKey: string; name: (id: string) => string }> = {
  // The live store row is tried first (below).
  accounts: { navKey: 'accounts', name: (id) => MOCK.accounts.find((a) => a.id === id)?.name || id },
  budgets: { navKey: 'budgets', name: (id) => id },
  transfers: { navKey: 'transfers', name: (id) => id },
  scheduled: { navKey: 'scheduled', name: (id) => id },
  categories: { navKey: 'categories', name: () => '' },
  tags: { navKey: 'tags', name: () => '' },
  merchants: { navKey: 'merchants', name: () => '' },
};

// Pages with a title in the top bar but no row in the sidebar (nav.<id>).
const UNLISTED_PAGES = new Set(['settings', 'transfers']);

// Tab.icon is a string short-name; only the icons of the sidebar tabs
// (nav-tabs.ts) are listed.
const TAB_ICON: Record<string, typeof Wallet> = {
  wallet: Wallet,
  target: Target,
  calendar: Calendar,
  chart: Chart,
  list: List,
  doc: Doc,
  store: Store,
  grid: Grid,
  tag: Tag,
  sparkle: Sparkle,
};

/** True when `path` is the active nav route (accounts also covers `/`, its home alias). */
function isActivePath(pathname: string, path?: string) {
  if (!path) return false;
  if (path === '/accounts' && pathname === '/') return true;
  return pathname === path || pathname.startsWith(`${path}/`);
}

// The sidebar is `hidden md:flex` (class on the aside); below 768px the
// mobile bottom tab bar is the navigation instead.
export function DesktopSidebar({
  tabs = [],
  navGroups = [],
  brand,
  user,
  sidebarOpen = true,
  onSidebarToggle,
  sidebarFooter,
}: ShellChromeProps) {
  const pathname = usePathname();
  const tNav = useTranslations('nav');
  const tShell = useTranslations('shell');

  const renderTab = (tab: Tab) => {
    const TabIcon = TAB_ICON[tab.icon] ?? Wallet;
    const active = isActivePath(pathname, tab.path);
    return (
      <Link
        key={tab.id}
        href={tab.path ?? '/'}
        title={tab.label}
        aria-current={active ? 'page' : undefined}
        className={cn(
          // Fixed h-9 (not py): icon-only rows would otherwise be ~3.5px shorter
          // than text rows, so icons creep upward cumulatively when collapsing.
          'focus-visible:ring-ring/60 flex h-9 items-center gap-3 rounded-md px-2.5 text-sm transition-colors outline-none focus-visible:ring-2',
          active
            ? 'bg-sidebar-accent text-sidebar-accent-foreground font-medium'
            : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground',
        )}
      >
        <span className="relative flex h-4 shrink-0 items-center">
          <TabIcon size={16} className={cn(active && 'text-primary')} />
          {tab.warnDot && !active && (
            <span className="bg-warning absolute -top-0.5 -right-0.5 size-2 rounded-full" />
          )}
        </span>
        {/* Collapsed, the label stays for screen readers. */}
        <span className="sidebar-collapsed:sr-only whitespace-nowrap">{tab.label}</span>
      </Link>
    );
  };

  return (
    <aside
      aria-label={tShell('primaryNav')}
      // `relative` holds the collapsed labels, which are absolutely positioned.
      className="bg-sidebar text-sidebar-foreground border-sidebar-border sidebar-collapsed:w-[60px] relative hidden h-full w-[220px] shrink-0 flex-col gap-1 overflow-hidden border-r px-3 py-4 transition-[width] duration-200 md:flex"
    >
      <div className="border-sidebar-border mb-3 border-b pb-3">
        {brand?.toggleable ? (
          <button
            type="button"
            aria-label={sidebarOpen ? tShell('collapseSidebar') : tShell('expandSidebar')}
            aria-expanded={sidebarOpen}
            onClick={onSidebarToggle}
            className="text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground flex w-full items-center gap-3 rounded-md px-2.5 py-2 transition-colors"
          >
            <span className="flex h-7 shrink-0 items-center">
              <Menu size={16} className="sidebar-collapsed:hidden" />
              <ArrowR size={16} className="sidebar-collapsed:block hidden" />
            </span>
            <span className="sidebar-collapsed:hidden text-base font-semibold tracking-tight whitespace-nowrap">
              {brand?.label ?? tShell('brand')}
            </span>
          </button>
        ) : (
          <div className="flex items-center gap-2.5 px-2">
            <div className="bg-foreground text-background flex size-7 shrink-0 items-center justify-center rounded-full font-semibold">
              {brand?.glyph ?? brand?.label?.charAt(0) ?? 'F'}
            </div>
            <span className="sidebar-collapsed:hidden text-base font-semibold tracking-tight whitespace-nowrap">
              {brand?.label ?? tShell('brand')}
            </span>
          </div>
        )}
      </div>

      {/* overflow-x-hidden: overflow-y alone computes overflow-x to 'auto', which
          flashes a horizontal scrollbar while the width transition runs with the
          full-width (whitespace-nowrap) labels already rendered. */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto">
        {tabs.length > 0 && <nav className="flex flex-col gap-1">{tabs.map(renderTab)}</nav>}

        {navGroups.map((group) => (
          <nav key={group.label} className="flex flex-col gap-1">
            {/* Fixed-height in both states (label ↔ hairline) so the group's
                icons don't jump vertically when the label unmounts. */}
            <div className="text-muted-foreground flex h-[19px] items-center px-2.5 pb-1 text-xs font-medium">
              <span className="sidebar-collapsed:hidden">{group.label}</span>
              <span aria-hidden className="bg-sidebar-border sidebar-collapsed:block hidden h-px w-4" />
            </div>
            {group.tabs.map(renderTab)}
          </nav>
        ))}
      </div>

      {sidebarFooter && <div className="mt-1">{sidebarFooter}</div>}

      {user && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={tShell('accountMenu')}
              title={sidebarOpen ? undefined : user.name}
              // Left-anchored in both states (no justify-center): the aside's
              // right border makes the collapsed content box 35px, so centered
              // content lands at x=29.5 — off the icon column by half a pixel.
              className="border-sidebar-border hover:bg-sidebar-accent mt-1 flex w-full items-center gap-2.5 border-t px-2.5 py-2 text-left transition-colors"
            >
              {/* w-4 wrapper: centers the 28px avatar on the 16px icon column
                  (x=30) so it doesn't shift when the sidebar collapses. */}
              <span className="flex w-4 shrink-0 justify-center">
                <div className="bg-primary text-primary-foreground flex size-7 shrink-0 items-center justify-center rounded-full text-sm font-medium">
                  {user.name.charAt(0)}
                </div>
              </span>
              <div className="sidebar-collapsed:hidden min-w-0 flex-1 text-xs leading-tight">
                <div className="text-foreground truncate font-medium">{user.name}</div>
                <div className="text-muted-foreground text-[11px]">{user.label}</div>
              </div>
              <ChevU size={14} className="text-muted-foreground sidebar-collapsed:hidden shrink-0" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-[200px]">
            <DropdownMenuItem asChild>
              <Link href="/settings">
                <Cog size={16} />
                {tNav('settings')}
              </Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </aside>
  );
}

// The top bar is `hidden md:flex`; below 768px each page renders its own
// mobile ScreenHeader (fixed, `md:hidden`) instead.
export function DesktopTopBar({
  tabs = [],
  navGroups = [],
  showAdd = false,
}: ShellChromeProps) {
  const pathname = usePathname();
  const add = useAddFromHere();
  const hydrated = useHydrated();
  const accounts = useFinanceStore((s) => s.accounts);
  const budgets = useFinanceStore((s) => s.budgets);
  const scheduled = useFinanceStore((s) => s.scheduled);
  // What the page of one category, tag, merchant or ledger is called.
  const itemName = useFinanceStore((s) => {
    const [, section, a, b] = pathname.split('/');
    if (section === 'categories') return s.categories.find((c) => c.id === a)?.name ?? null;
    if (section === 'tags') return s.tags.find((tag) => tag.id === a)?.name ?? null;
    if (section === 'merchants') return s.counterparties.find((c) => c.id === a)?.name ?? null;
    if (section === 'settings' && a === 'ledgers') return s.ledgers.find((l) => l.id === b)?.name ?? null;
    return null;
  });
  // A transfer has no name; its date says more than its id.
  const transferDate = useFinanceStore((s) => {
    const [, section, id] = pathname.split('/');
    return section === 'transfers' && id
      ? s.transactions.find((t) => t.entryId === id)?.date.replace(/-/g, '/') ?? null
      : null;
  });
  const tNav = useTranslations('nav');
  const tShell = useTranslations('shell');

  const segments = pathname.split('/').filter(Boolean);
  const section = BREADCRUMB_SECTIONS[segments[0]];
  // Resolve the detail row's display name from the live store first (so a
  // renamed account / budget reflects immediately); fall back to the static
  // BREADCRUMB_SECTIONS.name() — used for routes whose detail page derives
  // its title some other way (transfers), or when the id doesn't
  // match a row (e.g. mid-route during deletion).
  const liveCurrent = (() => {
    // Until a ledger has arrived the store holds the sample's names.
    if (!segments[1] || !hydrated) return null;
    if (segments[0] === 'accounts') return accounts.find((a) => a.id === segments[1])?.name ?? null;
    if (segments[0] === 'budgets') return budgets.find((b) => b.id === segments[1])?.name ?? null;
    if (segments[0] === 'scheduled') return scheduled.find((t) => t.id === segments[1])?.name ?? null;
    if (segments[0] === 'transfers') return transferDate;
    return itemName;
  })();
  const settingsPage = SETTINGS_PAGES.find((page) => segments[0] === 'settings' && page.href === `/settings/${segments[1]}`);
  const crumb = settingsPage
    ? {
        parents: [
          { label: tNav('settings'), href: '/settings' },
          ...(segments[2] ? [{ label: tNav(settingsPage.id), href: settingsPage.href }] : []),
        ],
        current: !segments[2] ? tNav(settingsPage.id) : segments[1] === 'currencies' ? segments[2].toUpperCase() : liveCurrent ?? '',
      }
    : section && segments[1]
      ? {
          parents: [{ label: tNav(section.navKey), href: `/${segments[0]}` }],
          // Blank until there is a ledger to have the name from.
          current: liveCurrent || (hydrated ? section.name(segments[1]) : ''),
        }
      : null;

  // Title shown in the desktop header for top-level (non-detail) routes: the
  // matching nav item's label, or that of a page the sidebar doesn't list.
  const pageTitle =
    [...tabs, ...navGroups.flatMap((g) => g.tabs)].find((item) => isActivePath(pathname, item.path))?.label ??
    (UNLISTED_PAGES.has(segments[0]) ? tNav(segments[0]) : null);

  return (
    <div className="border-border hidden shrink-0 border-b md:block">
      {/* The same centred column as the page below it (PageShell + PageBody), or
          edge to edge over a ColumnFrame, as that is. */}
      <div className="mx-auto flex w-full max-w-6xl items-center [body:has([data-slot=column-frame])_&]:max-w-none justify-between gap-4 px-8 py-3.5">
        {crumb ? (
          // `min-w-0 flex-1` lets the flex container shrink past its content's
          // natural width; `shrink-0` on the parent label + chevron keeps
          // them whole; `truncate` on the current segment takes the spill.
          // Without this, a long account name pushed the right-side actions
          // onto a second row at 1024-1280px viewport widths.
          <nav aria-label={tShell('breadcrumb')} className="flex min-w-0 flex-1 items-center gap-2 text-sm">
            {crumb.parents.map(({ href, label }) => (
              <Fragment key={href}>
                <Link href={href} className="text-muted-foreground shrink-0 hover:text-foreground">
                  {label}
                </Link>
                <Chev size={11} aria-hidden className="text-muted-foreground shrink-0" />
              </Fragment>
            ))}
            <span aria-current="page" className="text-foreground min-w-0 truncate font-medium">{crumb.current}</span>
          </nav>
        ) : (
          <h1 className="min-w-0 flex-1 truncate text-xl font-semibold tracking-tight">{pageTitle}</h1>
        )}
        <div className="flex shrink-0 items-center gap-2">
          <SearchButton />
          {showAdd && (
            <Button
              onClick={add}
              disabled={!hydrated}
              size="icon"
              aria-label={tShell('addExpense')}
              title={tShell('addExpense')}
              className="rounded-full"
            >
              <Plus size={16} strokeWidth={2} />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
