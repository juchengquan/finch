'use client';

import { useTranslations } from 'next-intl';
import { useFinanceStore } from '@/lib/store';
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
 *  demo seed never stands in for them: a ledger that has none of either shows no names. */
export function makeLookups(
  categories: readonly CategoryInput[],
  accounts: readonly { id: string; name: string; color?: string | null }[],
  uncategorized = 'Uncategorized',
) {
  const uncategorizedRef: CategoryRef = { name: uncategorized, color: null, icon: null };
  const rowById = new Map(categories.map((c) => [c.id, c]));
  const catMap = new Map<string, CategoryRef>(categories.map((c) => [c.id, { name: c.name, ...effectiveCategory(c, rowById) }]));
  const acctMap = new Map(accounts.map((a) => [a.id, { name: a.name, color: a.color ?? null }]));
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
