import { useMemo } from 'react';
import type { SearchNames } from '@/shared/select';
import { useFinanceStore } from '@/lib/store';

/** The names a search looks in besides the merchant: of a row's categories and tags. */
export function useSearchNames(): SearchNames {
  const categories = useFinanceStore((s) => s.categories);
  const tags = useFinanceStore((s) => s.tags);
  return useMemo(() => ({
    categories: Object.fromEntries(categories.map((c) => [c.id, c.name])),
    tags: Object.fromEntries(tags.map((tag) => [tag.id, tag.name])),
  }), [categories, tags]);
}
