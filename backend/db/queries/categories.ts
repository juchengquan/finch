// DB-backed category interactions: listing and per-category spend.

import type { Exec } from '../core/repo';
import { minorUnits } from '@/shared/currency';
import type { CategoryRow, CategoryTreeNode, CategoryPatch, CategorySpend } from '@/shared/types/categories';

/** List categories; pass a ledgerId to scope, or omit for all ledgers.
 *  Equity system rows (kind='equity') are excluded — they are hidden from
 *  pickers and excluded from spend aggregations (DOUBLE_ENTRY_PLAN §2.3). */
export async function listCategories(exec: Exec, ledgerId?: string): Promise<CategoryRow[]> {
  const rows = await exec(
    ledgerId
      ? "SELECT * FROM categories WHERE ledger_id = ? AND kind != 'equity' ORDER BY sort_order"
      : "SELECT * FROM categories WHERE kind != 'equity' ORDER BY ledger_id, sort_order",
    ledgerId ? [ledgerId] : [],
  );
  return rows.map((r) => ({
    id: String(r.id),
    ledgerId: String(r.ledger_id),
    parentId: r.parent_id == null ? null : String(r.parent_id),
    name: String(r.name),
    type: String(r.kind),
    icon: r.icon == null ? null : String(r.icon),
    color: r.color == null ? null : String(r.color),
    sortOrder: Number(r.sort_order ?? 0),
  }));
}

/** Group categories into a 2-level tree. Top-level rows become parents (with
 *  an empty `children` array when childless); child rows whose parent is also
 *  in `cats` slot under that parent. Orphan children (their parent isn't in
 *  the input) are promoted to top-level so the result is always exhaustive. */
export function buildCategoryTree(cats: CategoryRow[]): CategoryTreeNode[] {
  const byId = new Map(cats.map((c) => [c.id, c]));
  const tops: CategoryRow[] = [];
  const childrenOf = new Map<string, CategoryRow[]>();
  for (const c of cats) {
    if (c.parentId && byId.has(c.parentId)) {
      const list = childrenOf.get(c.parentId) ?? [];
      list.push(c);
      childrenOf.set(c.parentId, list);
    } else {
      tops.push(c);
    }
  }
  return tops.map((p) => ({ parent: p, children: childrenOf.get(p.id) ?? [] }));
}

/** Update a category's editable fields. */
export async function updateCategory(exec: Exec, id: string, patch: CategoryPatch): Promise<void> {
  const cols: Record<keyof CategoryPatch, string> = {
    name: 'name',
    type: 'kind',
    icon: 'icon',
    color: 'color',
    parentId: 'parent_id',
  };
  const sets: string[] = [];
  const bind: (string | number | null)[] = [];
  for (const key of Object.keys(patch) as (keyof CategoryPatch)[]) {
    const value = patch[key];
    if (value === undefined || !Object.hasOwn(cols, key)) continue; // skip undefined + non-patchable keys
    const col = cols[key];
    sets.push(`${col} = ?`);
    bind.push(value ?? null);
  }
  if (!sets.length) return;
  sets.push("updated_at = datetime('now')");
  bind.push(id);
  await exec(`UPDATE categories SET ${sets.join(', ')} WHERE id = ?`, bind);
}

/** Hard delete a category. Children are promoted to top-level via `parent_id`'s
 *  ON DELETE SET NULL clause; transactions.category_id becomes NULL too. */
export async function deleteCategory(exec: Exec, id: string): Promise<void> {
  await exec('DELETE FROM categories WHERE id = ?', [id]);
}

/**
 * Confirmed expense total per category. Queries plain category legs from
 * postings (account_id IS NULL, non-equity) so split entries automatically
 * emit one row per category leg.
 *
 * The result is **leaf-keyed**: each row's id is the category it was filed
 * against. Parents with children appear here only with their own direct
 * entries (parents are bookable). Use `rollupCategorySpend` to fold
 * children into their parents for rollup reports.
 */
export async function categorySpend(exec: Exec, ledgerId: string): Promise<Record<string, number>> {
  const rows = await exec(
    `SELECT p.category_id AS id, ROUND(SUM(p.amount_base), ${await sumDigits(exec, ledgerId)}) AS spent
       FROM postings p
       JOIN entries e   ON e.id = p.entry_id
       JOIN categories c ON c.id = p.category_id
      WHERE e.ledger_id = ? AND e.kind IN ('expense','refund') AND e.status = 'confirmed'
        AND p.account_id IS NULL AND c.kind != 'equity' AND p.category_id IS NOT NULL
      GROUP BY p.category_id`,
    [ledgerId],
  );
  const m: Record<string, number> = {};
  // Posting sign convention: category leg for an expense is positive (offsets
  // the negative account leg). The result is already positive spent — no *-1.
  for (const r of rows) m[String(r.id)] = Number(r.spent);
  return m;
}

/**
 * Fold descendant spend into ancestor buckets so each category's value =
 * its own transactions + Σ(descendants' transactions, recursively). Works
 * at any depth (CATEGORIES_LEVEL3_PLAN §4.1) — at 2 levels behaves the same
 * as before; at 3 levels, grandchildren bubble up to grandparents.
 * Children keep their own entries too; callers pick whichever level they
 * want for display.
 */
export function rollupCategorySpend(
  leafTotals: Record<string, number>,
  categories: { id: string; parentId: string | null }[],
): Record<string, number> {
  const childrenOf = new Map<string, string[]>();
  for (const c of categories) {
    if (c.parentId == null) continue;
    const list = childrenOf.get(c.parentId);
    if (list) list.push(c.id);
    else childrenOf.set(c.parentId, [c.id]);
  }
  const memo = new Map<string, number>();
  const totalOf = (id: string): number => {
    const hit = memo.get(id);
    if (hit !== undefined) return hit;
    let t = leafTotals[id] ?? 0;
    for (const child of childrenOf.get(id) ?? []) t += totalOf(child);
    memo.set(id, t);
    return t;
  };
  const out: Record<string, number> = {};
  for (const c of categories) out[c.id] = totalOf(c.id);
  return out;
}

/** The digits a sum of a ledger's base amounts is rounded to: its base
 *  currency's, never fewer than 2 (older rows were stored to the cent whatever
 *  the currency). 2 for a dollar or yen ledger, as before; 3 for dinar (#926). */
async function sumDigits(exec: Exec, ledgerId: string): Promise<number> {
  const [l] = await exec('SELECT base_currency FROM ledgers WHERE id = ?', [ledgerId]);
  return Math.max(2, minorUnits(String(l?.base_currency ?? '')));
}

/** Confirmed expense totals per category for a month (e.g. '2026-05'). */
export async function monthlyByCategory(exec: Exec, ledgerId: string, yearMonth: string): Promise<CategorySpend[]> {
  const rows = await exec(
    `SELECT c.id, c.name, ROUND(SUM(p.amount_base), ${await sumDigits(exec, ledgerId)}) AS spent
       FROM postings p
       JOIN entries e ON e.id = p.entry_id
       JOIN categories c ON c.id = p.category_id
      WHERE e.ledger_id = ? AND e.date LIKE ?
        AND e.kind IN ('expense','refund') AND e.status = 'confirmed'
        AND p.account_id IS NULL AND c.kind != 'equity' AND p.category_id IS NOT NULL
      GROUP BY c.id ORDER BY spent DESC`,
    [ledgerId, `${yearMonth}%`],
  );
  return rows.map((r) => ({ id: String(r.id), name: String(r.name), spent: Number(r.spent) }));
}
