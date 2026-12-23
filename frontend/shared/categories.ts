// shared/categories.ts — the shape of the category tree: how deep it goes, what is below a
// category, and its name with its parents'.

/** How many levels a category tree may nest (a top-level row is level 1).
 *  Shared by the server guards, the mutations that bypass them, and the
 *  categories page. Mirrors the native app's limit. */
export const MAX_CATEGORY_DEPTH = 5;

/** Expand a set of category ids to include every descendant (recursive).
 *  Used by `budgetProgress` so a budget on `food` also catches transactions
 *  in `food › restaurants › japanese`. Idempotent: passing already-expanded
 *  ids is a no-op. */
export function expandDescendants(
  ids: Iterable<string>,
  categories: { id: string; parentId: string | null }[],
): Set<string> {
  const out = new Set<string>(ids);
  const childrenOf = new Map<string, string[]>();
  for (const c of categories) {
    if (c.parentId == null) continue;
    const list = childrenOf.get(c.parentId);
    if (list) list.push(c.id);
    else childrenOf.set(c.parentId, [c.id]);
  }
  const stack = [...out];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const child of childrenOf.get(cur) ?? []) {
      if (!out.has(child)) {
        out.add(child);
        stack.push(child);
      }
    }
  }
  return out;
}

/** Display path for a category: `Food › Restaurants › Japanese`. Walks the
 *  parent chain to the root, joining names with the standard ` › `
 *  separator. Returns just the name when the category is top-level. */
export function categoryPath(
  c: { id: string; name: string; parentId: string | null },
  byId: Map<string, { id: string; name: string; parentId: string | null }>,
): string {
  const parts = [c.name];
  let cur = c.parentId;
  for (let hop = 0; cur != null && hop < 10; hop++) {
    const p = byId.get(cur);
    if (!p) break;
    parts.unshift(p.name);
    cur = p.parentId;
  }
  return parts.join(' › ');
}
