// Helpers shared by the category/tag/merchant merges: repoint the rows that
// reference the thing being merged away. Mirrors FinchCore's `BudgetFilters`
// and `RuleRefs` repoint halves.
//
// A merge deletes the source row, so anything still pointing at it either
// blocks the delete (a RESTRICT FK) or silently stops matching (a JSON id
// list). Both are wrong after "Groceries" is folded into "Food": the budget
// that filtered on Groceries should spend Food's money, and the rule that
// filed into Groceries should file into Food.

import type { Exec } from '../../core/repo';

/** The budget filter columns that hold a JSON array of ids. */
const BUDGET_FILTER_COLUMNS = ['category_ids', 'tag_ids', 'counterparty_ids', 'account_ids'] as const;
export type BudgetFilterColumn = (typeof BUDGET_FILTER_COLUMNS)[number];

/** Rewrite `source` to `target` in every budget's `column` id list, keeping
 *  each id once. Runs before the source row is deleted: a budget still
 *  filtering on it would match nothing afterwards. */
export async function repointBudgetFilter(
  exec: Exec,
  column: BudgetFilterColumn,
  source: string,
  target: string,
): Promise<void> {
  if (!BUDGET_FILTER_COLUMNS.includes(column)) {
    throw new Error(`repointBudgetFilter: unknown column ${column}`);
  }
  // LIKE is a coarse pre-filter (it can match an id embedded in another id);
  // the parsed `.includes` below is the exact check.
  const rows = await exec(`SELECT id, ${column} AS ids FROM budgets WHERE ${column} LIKE ?`, [`%${source}%`]);
  for (const row of rows) {
    let parsed: string[];
    try {
      const value: unknown = JSON.parse(String(row.ids));
      if (!Array.isArray(value)) continue;
      parsed = value.map(String);
    } catch {
      continue; // a malformed list is left alone rather than rewritten
    }
    if (!parsed.includes(source)) continue;
    const seen = new Set<string>();
    const rewritten = parsed
      .map((id) => (id === source ? target : id))
      .filter((id) => {
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    await exec(`UPDATE budgets SET ${column} = ?, updated_at = datetime('now') WHERE id = ?`, [
      JSON.stringify(rewritten),
      String(row.id),
    ]);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** Repoint every rule reference to `source` onto `target`: the action field
 *  `actionKey` (e.g. "categoryId" on set_category, or a split's categoryId)
 *  and the condition leaf whose `field` is `field` (e.g. "category_id", with
 *  `is` / `in` values). Mirrors FinchCore `RuleRefs.repoint`. */
export async function repointRuleRefs(
  exec: Exec,
  actionKey: string,
  field: string,
  source: string,
  target: string,
): Promise<void> {
  const rows = await exec(
    'SELECT id, condition, actions FROM rules WHERE condition LIKE ? OR actions LIKE ?',
    [`%${source}%`, `%${source}%`],
  );
  for (const row of rows) {
    let changed = false;
    const swap = (v: unknown): unknown => {
      if (typeof v === 'string') {
        if (v !== source) return v;
        changed = true;
        return target;
      }
      if (Array.isArray(v)) {
        const seen = new Set<string>();
        return v.map(swap).filter((item) => {
          if (typeof item !== 'string') return true;
          if (seen.has(item)) return false;
          seen.add(item);
          return true;
        });
      }
      return v;
    };
    const walkCondition = (v: unknown): unknown => {
      if (!isObject(v)) return v;
      const node: Record<string, unknown> = { ...v };
      for (const key of ['all', 'any']) {
        if (Array.isArray(node[key])) node[key] = (node[key] as unknown[]).map(walkCondition);
      }
      if (node.not !== undefined) node.not = walkCondition(node.not);
      if (node.field === field && node.value !== undefined) node.value = swap(node.value);
      return node;
    };
    const walkAction = (v: unknown): unknown => {
      if (!isObject(v)) return v;
      const action: Record<string, unknown> = { ...v };
      if (action[actionKey] !== undefined) action[actionKey] = swap(action[actionKey]);
      if (Array.isArray(action.splits)) action.splits = action.splits.map(walkAction);
      return action;
    };

    let condition: unknown = row.condition;
    try {
      condition = walkCondition(JSON.parse(String(row.condition)));
    } catch {
      // Leave a corrupt condition as it was; actions may still repoint.
    }
    let actions: unknown = row.actions;
    try {
      const parsed: unknown = JSON.parse(String(row.actions));
      actions = Array.isArray(parsed) ? parsed.map(walkAction) : parsed;
    } catch {
      // Same: a corrupt action list is not rewritten.
    }
    if (!changed) continue;
    await exec('UPDATE rules SET condition = ?, actions = ?, updated_at = datetime(\'now\') WHERE id = ?', [
      typeof condition === 'string' ? condition : JSON.stringify(condition),
      typeof actions === 'string' ? actions : JSON.stringify(actions),
      String(row.id),
    ]);
  }
}

/** Repoint a tag merge's rule actions: add_tag/remove_tag `tagId` source →
 *  target, dropping a repeated add/remove of the same tag (the pair a merge
 *  can create when an entry carried both tags). Mirrors the action half of
 *  FinchCore `Tags.mergeOne`. Conditions are left alone, as native does. */
export async function repointTagRuleActions(exec: Exec, source: string, target: string): Promise<void> {
  const rows = await exec('SELECT id, actions FROM rules WHERE actions LIKE ?', [`%${source}%`]);
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(row.actions));
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    let changed = false;
    const seen = new Set<string>(); // "type|tagId"
    const rewritten: unknown[] = [];
    for (const raw of parsed) {
      if (!isObject(raw)) {
        rewritten.push(raw);
        continue;
      }
      const action: Record<string, unknown> = { ...raw };
      const type = action.type;
      if ((type === 'add_tag' || type === 'remove_tag') && typeof action.tagId === 'string') {
        if (action.tagId === source) {
          action.tagId = target;
          changed = true;
        }
        const key = `${type}|${action.tagId}`;
        if (seen.has(key)) {
          changed = true;
          continue; // duplicate add/remove of the same tag
        }
        seen.add(key);
      }
      rewritten.push(action);
    }
    if (!changed) continue;
    await exec('UPDATE rules SET actions = ?, updated_at = datetime(\'now\') WHERE id = ?', [
      JSON.stringify(rewritten),
      String(row.id),
    ]);
  }
}
