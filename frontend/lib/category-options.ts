// The categories of a ledger as a picker lists them: the tree, a parent before its
// children, in the order the Categories page has. The type being filed comes first;
// the other one is still there, under its own heading.

import { effectiveCategory, type CategoryStyle } from '@/lib/category-style';

export interface CategoryNode {
  id: string;
  ledgerId: string;
  parentId: string | null;
  name: string;
  type?: string;
  icon: string | null;
  color: string | null;
}

export interface CategoryOption extends CategoryStyle {
  id: string;
  name: string;
  /** "Food › Restaurants": what a search shows, where the tree can't. */
  path: string;
  depth: number;
  income: boolean;
}

export function categoryOptions(categories: readonly CategoryNode[], ledgerId: string, income: boolean): CategoryOption[] {
  const own = categories.filter((c) => c.ledgerId === ledgerId);
  const byId = new Map(own.map((c) => [c.id, c]));
  const childrenOf = new Map<string | null, CategoryNode[]>();
  for (const c of own) {
    // A parent that is not in the list can't show its children, so they stand alone.
    const parent = c.parentId !== null && byId.has(c.parentId) ? c.parentId : null;
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), c]);
  }
  const out: CategoryOption[] = [];
  const add = (c: CategoryNode, depth: number, above: string) => {
    const path = above ? `${above} › ${c.name}` : c.name;
    out.push({ id: c.id, name: c.name, path, depth, income: c.type === 'income', ...effectiveCategory(c, byId) });
    for (const child of childrenOf.get(c.id) ?? []) add(child, depth + 1, path);
  };
  const roots = childrenOf.get(null) ?? [];
  const isIncome = (c: CategoryNode) => c.type === 'income';
  for (const c of [...roots.filter((r) => isIncome(r) === income), ...roots.filter((r) => isIncome(r) !== income)]) add(c, 0, '');
  return out;
}
