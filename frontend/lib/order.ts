// Manual list order, shared by the ledger switcher and the budgets page.
//
// The order is a list of ids in app_state (native writes the same keys:
// `ledgerOrder` and `budgetOrderByLedger`). It is deliberately NOT a
// `sort_order` column: no schema change, no migration, and an id that no longer
// exists (its row deleted) is simply ignored on read.

/** Apply a stored id order to `items`.
 *
 *  - unset/empty order → the incoming order, untouched (today's default);
 *  - ids missing from the order (a row created since the last drag) keep their
 *    incoming relative order and sit AFTER the ordered ones;
 *  - stale ids in the order are ignored, and a repeated id only counts once
 *    (its first position).
 *
 *  Mirrors the native `LedgerOrder.sorted` / `applyBudgetOrder` rules. */
export function applyIdOrder<T extends { id: string }>(
  items: readonly T[],
  order?: readonly string[] | null,
): T[] {
  if (!order?.length) return items.slice();
  const pos = new Map<string, number>();
  order.forEach((id, i) => {
    if (!pos.has(id)) pos.set(id, i);
  });
  return items
    .map((item, index) => ({ item, index, pos: pos.get(item.id) }))
    .sort((a, b) => {
      const ap = a.pos ?? order.length + a.index;
      const bp = b.pos ?? order.length + b.index;
      return ap - bp;
    })
    .map((x) => x.item);
}

/** The budgets page's visible list for one ledger tab, with the stored
 *  per-ledger order (`budgetOrderByLedger[ledgerId]`) applied.
 *
 *  `flatIds` is the whole ledger's budget order (every type and group) that a
 *  move persists; `typed` is the current tab in display order; `groups` and
 *  `ungrouped` split `typed` the way the page renders it. Keeping this pure
 *  lets the page and the tests share one definition of "the stored order is
 *  what the user sees". */
export function ledgerBudgetList<B extends { id: string; ledgerId: string; type: string; groupId: string | null }>(
  budgets: readonly B[],
  opts: { ledgerId: string; tab: string; groups: readonly { id: string }[]; order?: readonly string[] | null },
): { flatIds: string[]; typed: B[]; groups: { id: string; items: B[] }[]; ungrouped: B[] } {
  const ledgerBudgets = budgets.filter((b) => b.ledgerId === opts.ledgerId);
  const flatIds = applyIdOrder(ledgerBudgets, opts.order).map((b) => b.id);
  const typed = applyIdOrder(ledgerBudgets.filter((b) => b.type === opts.tab), opts.order);
  const groupIds = new Set(opts.groups.map((g) => g.id));
  const ungrouped = typed.filter((b) => !b.groupId || !groupIds.has(b.groupId));
  return {
    flatIds,
    typed,
    groups: opts.groups.map((g) => ({ id: g.id, items: typed.filter((b) => b.groupId === g.id) })),
    ungrouped,
  };
}

/** Move `id` one slot up (-1) or down (1) among `visible`, then return the new
 *  full `order` with the two ids' positions swapped.
 *
 *  `visible` is the list the user actually sees (one budget group, one tab);
 *  `order` is the whole flat order being persisted. Swapping in the full list
 *  keeps every other id exactly where it was, even when other groups' ids sit
 *  between the two. Returns null at a boundary (or if an id is missing) so the
 *  caller can no-op instead of writing a bogus order. */
export function moveAmongVisible(
  order: readonly string[],
  visible: readonly string[],
  id: string,
  dir: -1 | 1,
): string[] | null {
  const i = visible.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= visible.length) return null;
  const a = order.indexOf(visible[i]);
  const b = order.indexOf(visible[j]);
  if (a < 0 || b < 0) return null;
  const next = [...order];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}
