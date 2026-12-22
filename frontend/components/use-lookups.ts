'use client';

import { useTranslations } from 'next-intl';
import { useFinanceStore } from '@/lib/store';
import { MOCK } from '@/lib/data';
import { effectiveCategory, type StyledCategory } from '@/lib/category-style';
import { memoLast } from '@/lib/memo-last';

export interface NamedRef {
  name: string;
  color: string | null;
}

/** A category as rows show it: colour and icon are the category's own or the
 *  nearest ancestor's (lib/category-style.ts). Both null when there is none. */
export interface CategoryRef extends NamedRef {
  icon: string | null;
}

type CategoryInput = StyledCategory & { name: string };

const NO_ACCOUNT: NamedRef = { name: '', color: null };

/** Id → name/colour lookups over the user's own categories and accounts. The
 *  old `catById`/`acctById` read the demo seed, so a category the user created
 *  showed as "Uncategorized" and a new account showed no name. The seed now only
 *  stands in before the store has loaded (when the store still holds the seed's
 *  transactions too). */
export function makeLookups(
  categories: readonly CategoryInput[],
  accounts: readonly { id: string; name: string; color?: string | null }[],
  uncategorized = 'Uncategorized',
) {
  const uncategorizedRef: CategoryRef = { name: uncategorized, color: null, icon: null };
  const cats = categories.length ? categories : (MOCK.categories as CategoryInput[]);
  const accts = accounts.length ? accounts : (MOCK.accounts as { id: string; name: string; color?: string | null }[]);
  const rowById = new Map(cats.map((c) => [c.id, c]));
  const catMap = new Map<string, CategoryRef>(cats.map((c) => [c.id, { name: c.name, ...effectiveCategory(c, rowById) }]));
  const acctMap = new Map(accts.map((a) => [a.id, { name: a.name, color: a.color ?? null }]));
  return {
    catById: (id: string | null | undefined): CategoryRef => (id != null && catMap.get(id)) || uncategorizedRef,
    acctById: (id: string | null | undefined): NamedRef => (id != null && acctMap.get(id)) || NO_ACCOUNT,
  };
}

// Shared by every row on a page: the maps are built once per store change.
const lookupsFor = memoLast(makeLookups);

export function useLookups() {
  const categories = useFinanceStore((s) => s.categories);
  const accounts = useFinanceStore((s) => s.accounts);
  const tCommon = useTranslations('common');
  return lookupsFor(categories, accounts, tCommon('uncategorized'));
}
