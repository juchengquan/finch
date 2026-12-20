'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { PillGroup } from '@/components/ui/pill-group';

// Segmented switcher between the two settings surfaces. Each lives at its own
// route (/settings/account, /settings/ledger); /settings redirects to account.
const TAB_KEYS = [
  { href: '/settings/account', key: 'account' as const },
  { href: '/settings/ledger', key: 'ledger' as const },
];

export function SettingsTabs() {
  const pathname = usePathname();
  const t = useTranslations('settingsTabs');
  // No match (e.g. /settings before its redirect lands) → no active pill.
  const activeKey = TAB_KEYS.find(
    (tab) => pathname === tab.href || pathname.startsWith(`${tab.href}/`),
  )?.key;

  return (
    <PillGroup
      items={TAB_KEYS.map((tab) => ({ id: tab.key, label: t(tab.key), href: tab.href }))}
      value={activeKey}
      className="mb-5 p-1"
      itemClassName="px-4 py-1.5 text-[13px] font-medium"
    />
  );
}
