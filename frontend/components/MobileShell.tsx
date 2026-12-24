// frontend/components/MobileShell.tsx — the phone's bottom chrome.
// Two fixed pieces of the single-render PageShell: the tab bar (five equal tabs,
// safe-area aware) and the round + floating above it that opens the add dialog.
// Both are `md:hidden`, so the shell never switches trees by JS viewport and page
// children keep their state across the 768px breakpoint.

'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Calendar, Chart, Cog, Plus, Target, Wallet } from '@/components/icons';
import { useAddFromHere } from '@/components/add-expense-dialog';
import { useHydrated } from '@/components/use-hydrated';
import { cn } from '@/lib/utils';
import { MOBILE_FAB_GAP_PX, MOBILE_FAB_SIZE_PX } from './shell-metrics';
import type { ShellChromeProps } from './shell-types';

// Tab.icon is a string short-name; only the icons of PHONE_TABS (nav-tabs.ts)
// are listed.
const TAB_ICON: Record<string, typeof Wallet> = {
  wallet: Wallet,
  target: Target,
  calendar: Calendar,
  chart: Chart,
  cog: Cog,
};

export function MobileTabBar({ mobileTabs = [], activeTab }: ShellChromeProps) {
  const tShell = useTranslations('shell');
  if (mobileTabs.length === 0) return null;

  return (
    <nav
      aria-label={tShell('primaryNav')}
      className="border-border bg-card/95 fixed inset-x-0 bottom-0 z-40 flex h-(--finch-mobile-tab-bar-height) border-t px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
    >
      {mobileTabs.map((tab) => {
        const Icon = TAB_ICON[tab.icon] ?? Wallet;
        const active = tab.id === activeTab;
        return (
          <Link
            key={tab.id}
            href={tab.path ?? `/${tab.id}`}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'focus-visible:ring-ring/60 flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-inset',
              active ? 'text-primary' : 'text-muted-foreground',
            )}
          >
            <Icon size={22} strokeWidth={active ? 2.2 : 1.8} aria-hidden />
            <span className={cn('max-w-full truncate text-[11px] leading-none', active ? 'font-semibold' : 'font-medium')}>
              {tab.label}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * The floating +. It steps aside for a page's own bottom bar: any element with
 * `data-covers-fab` on the page hides it (Activity's bulk-action bar). Off until there is
 * a ledger to add to.
 */
export function AddTransactionButton() {
  const add = useAddFromHere();
  const hydrated = useHydrated();
  const tShell = useTranslations('shell');
  return (
    <button
      type="button"
      onClick={add}
      disabled={!hydrated}
      aria-label={tShell('addExpense')}
      style={{
        width: MOBILE_FAB_SIZE_PX,
        height: MOBILE_FAB_SIZE_PX,
        bottom: `calc(var(--finch-mobile-tab-bar-height) + ${MOBILE_FAB_GAP_PX}px)`,
      }}
      className="bg-primary text-primary-foreground focus-visible:ring-ring/60 fixed right-4 z-40 flex cursor-pointer items-center justify-center rounded-full shadow-lg shadow-black/20 outline-none focus-visible:ring-4 active:scale-95 disabled:pointer-events-none disabled:opacity-50 md:hidden [body:has([data-covers-fab])_&]:hidden"
    >
      <Plus size={26} strokeWidth={2.4} aria-hidden />
    </button>
  );
}
