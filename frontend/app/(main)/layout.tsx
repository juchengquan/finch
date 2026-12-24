'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { PageShell } from '@/components/PageShell';
import { LedgerSwitcher } from '@/components/ledger-switcher';
import { PHONE_TABS, SIDEBAR_LEDGER_TABS, SIDEBAR_TABS, phoneTabFor, useNavTabs } from '@/components/nav-tabs';
import { useLedger } from '@/components/ledger-provider';
import { useHydrated } from '@/components/use-hydrated';
import { useSidebarOpen } from '@/components/use-sidebar-open';
import { useFinanceStore } from '@/lib/store';

export default function MainLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [sidebarOpen, toggleSidebar] = useSidebarOpen();
  const sidebarTabs = useNavTabs(SIDEBAR_TABS);
  const ledgerTabs = useNavTabs(SIDEBAR_LEDGER_TABS);
  const phoneTabs = useNavTabs(PHONE_TABS);
  const { activeId } = useLedger();
  const tNav = useTranslations('nav');
  const tShell = useTranslations('shell');
  const hydrated = useHydrated();
  const hasPending = useFinanceStore((s) =>
    s.transactions.some((t) => t.pending && (t.ledgerId ?? 'personal') === activeId),
  );
  const activeTab = phoneTabFor(pathname);

  return (
    <PageShell
      brand={{ glyph: 'F', label: tShell('brand'), toggleable: true }}
      tabs={sidebarTabs}
      navGroups={[
        {
          label: tNav('ledgerGroup'),
          tabs: ledgerTabs.map((tab) => (tab.id === 'pending' ? { ...tab, warnDot: hydrated && hasPending } : tab)),
        },
      ]}
      mobileTabs={phoneTabs}
      activeTab={activeTab}
      // As on iOS: nothing under Settings adds a transaction, and its pages have
      // a + of their own.
      mobileAdd={activeTab !== 'settings'}
      user={{ name: 'Alex Morgan', label: tShell('userLabel') }}
      sidebarOpen={sidebarOpen}
      onSidebarToggle={toggleSidebar}
      showAdd
      sidebarFooter={<LedgerSwitcher />}
    >
      {children}
    </PageShell>
  );
}
