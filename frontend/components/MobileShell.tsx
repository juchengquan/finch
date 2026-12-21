// frontend/components/MobileShell.tsx — the mobile bottom tab bar.
// The mobile-only chrome piece of the single-render PageShell: the fixed-height
// bottom bar (safe-area-inset-aware padding) with a pinned circular add
// button that opens the add-expense dialog instead of navigating. It is
// `md:hidden`, so the shell no longer switches trees by JS viewport and page
// children keep their state across the 768px breakpoint.

'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Calendar, Chart, Clock, Plus, Target, Wallet } from '@/components/icons';
import { useAddExpense } from '@/components/add-expense-dialog';
import { cn } from '@/lib/utils';
import { MOBILE_TAB_BAR_HEIGHT_PX } from './shell-metrics';
import type { ShellChromeProps, Tab } from './shell-types';

// Tab.icon is a string short-name; resolve it to the typed lucide component
// so the renderTab helper can stay declarative. The fallback (Plus) mirrors
// the old shim's behaviour for pages that omit the icon in a pinned tab land
// on the add glyph. Only the icons actually reachable in the mobile bar (per
// the catalog in mobile-tabs.ts + the pinned "add" tab) are listed; unknown
// ids fall through to Plus.
const TAB_ICON: Record<string, typeof Plus> = {
  wallet: Wallet,
  target: Target,
  calendar: Calendar,
  chart: Chart,
  clock: Clock,
  plus: Plus,
};

export function MobileTabBar({ tabs = [], mobileTabs, activeTab }: ShellChromeProps) {
  const { openAddExpense } = useAddExpense();
  const tabBarTabs = mobileTabs ?? tabs;
  const tShell = useTranslations('shell');

  if (tabBarTabs.length === 0) return null;

  return (
    <nav
      aria-label={tShell('primaryNav')}
      style={{ height: MOBILE_TAB_BAR_HEIGHT_PX }}
      className="border-border bg-background fixed inset-x-0 bottom-0 z-50 flex items-start justify-around border-t px-2 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:hidden"
    >
      {tabBarTabs.map((tab: Tab) => {
        const tabClass = cn(
          'flex min-w-[56px] flex-col items-center gap-1',
          tab.id === activeTab ? 'text-foreground' : 'text-muted-foreground',
        );
        // The pinned (+) tab opens the add-expense dialog instead of navigating.
        if (tab.pinned) {
          const PinnedIcon = TAB_ICON[tab.icon ?? 'plus'] ?? Plus;
          return (
            <button key={tab.id} type="button" aria-label={tab.label} onClick={openAddExpense} className={tabClass}>
              <span className="bg-primary text-primary-foreground flex size-11 items-center justify-center rounded-full shadow-lg">
                <PinnedIcon size={22} strokeWidth={2.5} />
              </span>
            </button>
          );
        }
        const TabBarIcon = TAB_ICON[tab.icon] ?? Plus;
        return (
          <Link key={tab.id} href={tab.path ?? `/${tab.id}`} aria-label={tab.label} className={tabClass}>
            <TabBarIcon size={22} />
            <span className={cn('text-[10px]', tab.id === activeTab && 'font-semibold')}>
              {tab.label}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
