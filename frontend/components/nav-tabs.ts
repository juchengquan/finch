'use client';

import { useTranslations } from 'next-intl';
import type { Tab } from '@/components/shell-types';

// The app's sections, once. The desktop sidebar lists all of them, in two
// groups; phones have five fixed tabs, as on iOS, and reach the rest from inside
// them: Activity from Accounts, Pending from Activity, the admin pages from
// Settings.

interface TabSeed {
  id: string;
  icon: string;
  path: string;
}

const ACCOUNTS: TabSeed = { id: 'accounts', icon: 'wallet', path: '/accounts' };
const BUDGETS: TabSeed = { id: 'budgets', icon: 'target', path: '/budgets' };
const SCHEDULED: TabSeed = { id: 'scheduled', icon: 'calendar', path: '/scheduled' };
const INSIGHTS: TabSeed = { id: 'insights', icon: 'chart', path: '/insights' };
/** Called "Transactions" on screen; the address and the code say activity. */
const ACTIVITY: TabSeed = { id: 'activity', icon: 'list', path: '/activity' };
const SETTINGS: TabSeed = { id: 'settings', icon: 'cog', path: '/settings' };

/** Desktop sidebar, first group. */
export const SIDEBAR_TABS: readonly TabSeed[] = [ACCOUNTS, BUDGETS, SCHEDULED, INSIGHTS, ACTIVITY];

/** Desktop sidebar, second group: the active ledger's admin pages. */
export const SIDEBAR_LEDGER_TABS: readonly TabSeed[] = [
  { id: 'pending', icon: 'doc', path: '/pending' },
  { id: 'merchants', icon: 'store', path: '/merchants' },
  { id: 'categories', icon: 'grid', path: '/categories' },
  { id: 'tags', icon: 'tag', path: '/tags' },
  { id: 'rules', icon: 'sparkle', path: '/rules' },
];

/** Phone tab bar. */
export const PHONE_TABS: readonly TabSeed[] = [ACCOUNTS, BUDGETS, SCHEDULED, INSIGHTS, SETTINGS];

/** The tab a phone page lives under, for pages that aren't tabs themselves. */
const PHONE_PARENT: Record<string, string> = {
  activity: 'accounts',
  pending: 'accounts',
  transfers: 'accounts',
  tx: 'accounts',
  merchants: 'settings',
  categories: 'settings',
  tags: 'settings',
  rules: 'settings',
};

/** The id of the phone tab that is lit for `pathname`. */
export function phoneTabFor(pathname: string): string {
  const section = pathname.split('/')[1] || 'accounts';
  return PHONE_PARENT[section] ?? section;
}

/** Add the active language's labels. */
export function useNavTabs(seeds: readonly TabSeed[]): Tab[] {
  const t = useTranslations('nav');
  return seeds.map((s) => ({ ...s, label: t(s.id) }));
}
