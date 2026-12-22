import {
  BookOpen, Coins, Grid, Info, Paintbrush, Sparkle, Store, Swap, Sync, Tag, type LucideIcon,
} from '@/components/icons';

// Everything Settings leads to, once: the list on /settings, ⌘K and the desktop
// breadcrumb read it. Add a page here and it is in all three.

export interface SettingsPage {
  /** Its name is `nav.<id>`. */
  id: 'appearance' | 'ledgers' | 'categories' | 'tags' | 'rules' | 'merchants' | 'currencies' | 'backups' | 'importExport' | 'about';
  section: SettingsSectionId;
  href: string;
  icon: LucideIcon;
  /** Other words ⌘K finds it by. English: they are aliases, not text. */
  keywords: string[];
}

export type SettingsSectionId = 'general' | 'ledger' | 'shared' | 'data' | 'about';

/** The list's cards, in order. */
export const SETTINGS_SECTIONS: readonly SettingsSectionId[] = ['general', 'ledger', 'shared', 'data', 'about'];

export const SETTINGS_PAGES: readonly SettingsPage[] = [
  { id: 'appearance', section: 'general', href: '/settings/appearance', icon: Paintbrush, keywords: ['theme', 'dark', 'light', 'locale', 'chinese', 'english'] },
  { id: 'ledgers', section: 'ledger', href: '/settings/ledgers', icon: BookOpen, keywords: ['books', 'base currency', 'display currency', 'default'] },
  { id: 'categories', section: 'ledger', href: '/categories', icon: Grid, keywords: [] },
  { id: 'tags', section: 'ledger', href: '/tags', icon: Tag, keywords: [] },
  { id: 'rules', section: 'ledger', href: '/rules', icon: Sparkle, keywords: ['automation', 'automatic'] },
  { id: 'merchants', section: 'shared', href: '/merchants', icon: Store, keywords: ['counterparties'] },
  { id: 'currencies', section: 'shared', href: '/settings/currencies', icon: Coins, keywords: ['fx', 'exchange', 'rates', 'currency'] },
  { id: 'backups', section: 'data', href: '/settings/backups', icon: Sync, keywords: ['restore', 'snapshot'] },
  { id: 'importExport', section: 'data', href: '/settings/import-export', icon: Swap, keywords: ['download', 'upload', 'csv', 'pdf', 'finch'] },
  { id: 'about', section: 'about', href: '/settings/about', icon: Info, keywords: ['version', 'database', 'audit', 'reset', 'sample'] },
];

/** The pages that work on the ledger file itself. They stay in use when finch can't
 *  open the ledger (StoreHydration), to get it out or replace it. */
export const LEDGER_FILE_PAGES: readonly string[] = ['/settings', '/settings/backups', '/settings/import-export', '/settings/about'];
