import type { Exec } from '../../core/repo';
import type { MutationOutcome } from '../../core/locked-entries';
import type { ActionName, Args } from '@/shared/api/actions';
import { withTrimmedName } from '../_shared/trimmed-name';
import { I18nError } from '@/shared/i18n-error';
import { newId } from '@/shared/ids';
import { updateCategory as qUpdateCategory, deleteCategory as qDeleteCategory } from './queries';
import { assertCanBeParent, assertSubtreeFitsUnder, categoryDepth, isInSubtreeOf, subtreeDepth } from './_depth';
import type { CategoryPatch } from '@/shared/types/categories';
import { MAX_CATEGORY_DEPTH } from '@/shared/categories';
import { repointBudgetFilter, repointRuleRefs } from '../_shared/merge-refs';
import { editCategoriesWithRollover } from '@/backend/budgets/rollover';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void | MutationOutcome>;

const str = (v: unknown) => String(v);

/** A category's ledger, or null when it does not exist. */
async function categoryLedger(exec: Exec, id: string): Promise<string | null> {
  const [row] = await exec('SELECT ledger_id FROM categories WHERE id = ?', [id]);
  return row ? String(row.ledger_id) : null;
}

// The opening-balance, adjustment and fx categories carry the ledger's own
// equity legs. Deleting one left those legs with no category, the audit then
// failed, and every backup taken afterwards was refused on restore. Renaming,
// recolouring and reordering stay allowed; deleting, re-typing and re-parenting
// do not. Mirrored in FinchCore `Categories.assertNotSystem`.
async function assertNotSystem(exec: Exec, id: string): Promise<void> {
  const [row] = await exec('SELECT name, system FROM categories WHERE id = ?', [id]);
  if (row && row.system != null) {
    const name = String(row.name);
    throw new I18nError('error.category.system', { name }, `"${name}" is one of the ledger's own bookkeeping categories and can't be deleted or changed`);
  }
}

const isForeignKeyError = (err: unknown): boolean =>
  /FOREIGN KEY constraint failed/i.test(String((err as Error)?.message ?? err));

export const handlers = {
  createCategory: async (exec, args: Args['createCategory']) => {
    const ledgerId = str(args.ledgerId || 'personal');
    const name = str(args.name).trim();
    if (!name) throw new I18nError('error.required.categoryName', {}, 'Category name is required');
    const type = args.type ? str(args.type) : 'expense';
    const icon = args.icon ? str(args.icon) : null;
    const color = args.color ? str(args.color) : null;
    const parentId = args.parentId ? str(args.parentId) : null;
    if (parentId != null) {
      const parentLedger = await categoryLedger(exec, parentId);
      if (parentLedger !== null && parentLedger !== ledgerId) {
        throw new I18nError('error.category.otherLedger', {}, 'Category belongs to a different ledger');
      }
      await assertCanBeParent(exec, parentId);
    }
    const rows = await exec('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM categories WHERE ledger_id = ?', [ledgerId]);
    await exec("INSERT INTO categories (id,ledger_id,parent_id,name,kind,icon,color,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))", [
      newId('cat'), ledgerId, parentId, name, type, icon, color, Number(rows[0]?.n ?? 0),
    ]);
    return;
  },
  updateCategory: async (exec, args: Args['updateCategory']) => {
    const id = str(args.id);
    const patch = withTrimmedName(args.patch as CategoryPatch | undefined);
    if (patch.name !== undefined && !str(patch.name).trim()) throw new I18nError('error.required.categoryName', {}, 'Category name is required');
    if (patch.parentId !== undefined && patch.parentId !== null) {
      if (patch.parentId === id) throw new I18nError('error.category.selfParent', {}, 'A category cannot be its own parent');
      const selfLedger = await categoryLedger(exec, id);
      const parentLedger = await categoryLedger(exec, patch.parentId);
      if (selfLedger !== null && parentLedger !== null && parentLedger !== selfLedger) {
        throw new I18nError('error.category.otherLedger', {}, 'Category belongs to a different ledger');
      }
      if (await isInSubtreeOf(exec, patch.parentId, id)) {
        throw new I18nError('error.category.underDescendant', {}, 'A category cannot be moved under its own descendant');
      }
      await assertSubtreeFitsUnder(exec, id, patch.parentId);
    }
    if (patch.type !== undefined || patch.parentId !== undefined) await assertNotSystem(exec, id);
    const write = () => qUpdateCategory(exec, id, patch);
    const [row] = await exec('SELECT parent_id FROM categories WHERE id = ?', [id]);
    const moves = patch.parentId !== undefined && (row?.parent_id ?? null) !== patch.parentId;
    await (moves ? editCategoriesWithRollover(exec, write) : write());
    return;
  },
  deleteCategory: async (exec, args: Args['deleteCategory']) => {
    const id = str(args.id);
    await assertNotSystem(exec, id);
    try {
      await editCategoriesWithRollover(exec, () => qDeleteCategory(exec, id));
    } catch (err) {
      if (isForeignKeyError(err)) {
        throw new I18nError('error.category.inUse', {}, 'Category is in use by a scheduled split');
      }
      throw err;
    }
  },
  mergeCategory: async (exec, args: Args['mergeCategory']) => {
    const sourceId = str(args.sourceId);
    const targetId = str(args.targetId);
    await validateMerge(exec, sourceId, targetId);
    await editCategoriesWithRollover(exec, async () => {
      await mergeOne(exec, sourceId, targetId);
      await exec('DELETE FROM categories WHERE id = ?', [sourceId]);
    });
  },
  mergeCategories: async (exec, args: Args['mergeCategories']) => {
    const sourceIds = Array.isArray(args.sourceIds) ? args.sourceIds.map(str) : [];
    const targetId = str(args.targetId);
    if (!sourceIds.length) {
      throw new I18nError('error.invalidArgs', {}, 'mergeCategories requires at least one source');
    }
    // Validate every source before writing anything: one bad id aborts the set.
    for (const sourceId of sourceIds) await validateMerge(exec, sourceId, targetId);
    await editCategoriesWithRollover(exec, async () => {
      for (const sourceId of sourceIds) await mergeOne(exec, sourceId, targetId);
      for (const sourceId of sourceIds) await exec('DELETE FROM categories WHERE id = ?', [sourceId]);
    });
  },
  setCategoryOrder: async (exec, args: Args['setCategoryOrder']) => {
    const raw = Array.isArray(args.moves) ? args.moves : [];
    if (!raw.length) return;
    const moves = raw.map((m) => ({
      id: str(m.id),
      parentId: m.parentId == null ? null : str(m.parentId),
      sortOrder: Number(m.sortOrder),
    }));
    // A non-finite sort order would only fail at the SQL bind, halfway through
    // the writes; refuse it up front with everything else.
    for (const move of moves) {
      if (!Number.isFinite(move.sortOrder)) {
        throw new I18nError('error.invalidArgs', {}, 'sortOrder must be a finite number');
      }
    }
    // Validate the WHOLE batch against an in-memory copy of the tree before
    // writing anything, so the first invalid move leaves every row unchanged
    // even outside a transaction (the API wraps the action anyway; tests and
    // other callers don't). The simulation applies each move in turn, so a
    // later move's guards see the earlier ones' effects exactly as native does
    // when it writes them one by one inside its transaction.
    const parent = new Map<string, string | null>();
    for (const r of await exec('SELECT id, parent_id FROM categories')) {
      parent.set(String(r.id), r.parent_id == null ? null : String(r.parent_id));
    }
    const depthOf = (id: string): number => {
      let cur: string | null = id;
      let depth = 0;
      for (let hop = 0; cur != null && hop < 10; hop++) {
        if (!parent.has(cur)) throw new I18nError('error.notFound.category', {}, 'Category does not exist');
        depth++;
        cur = parent.get(cur)!;
      }
      return depth;
    };
    const subtreeDepthOf = (id: string): number => {
      let frontier = [id];
      let depth = 1;
      for (let hop = 0; hop < 10 && frontier.length; hop++) {
        const at = new Set(frontier);
        const next: string[] = [];
        for (const [child, p] of parent) if (p != null && at.has(p)) next.push(child);
        if (!next.length) break;
        depth++;
        frontier = next;
      }
      return depth;
    };
    const inSubtree = (candidate: string, ancestor: string): boolean => {
      let cur: string | null = candidate;
      for (let hop = 0; cur != null && hop < 10; hop++) {
        if (cur === ancestor) return true;
        if (!parent.has(cur)) return false;
        cur = parent.get(cur)!;
      }
      return false;
    };
    let reparents = false;
    for (const move of moves) {
      // A system category stays where it is, as updateCategory insists; it can
      // still be reordered among its siblings.
      const currentParent = parent.has(move.id) ? parent.get(move.id)! : null;
      if (currentParent !== move.parentId) {
        reparents = true;
        await assertNotSystem(exec, move.id);
      }
      if (move.parentId != null) {
        if (move.parentId === move.id) {
          throw new I18nError('error.category.selfParent', {}, 'A category cannot be its own parent');
        }
        if (inSubtree(move.parentId, move.id)) {
          throw new I18nError('error.category.underDescendant', {}, 'A category cannot be moved under its own descendant');
        }
        // Same depth cap updateCategory enforces (see _depth.ts).
        if (depthOf(move.parentId) + subtreeDepthOf(move.id) > MAX_CATEGORY_DEPTH) {
          throw new I18nError('error.category.depthCap', {}, 'Categories nest at most five levels deep');
        }
      }
      if (parent.has(move.id)) parent.set(move.id, move.parentId);
    }
    const write = async () => {
      for (const move of moves) {
        await exec(
          "UPDATE categories SET parent_id = ?, sort_order = ?, updated_at = datetime('now') WHERE id = ?",
          [move.parentId, move.sortOrder, move.id],
        );
      }
    };
    // A plain reorder changes no budget, so it skips the comparison.
    await (reparents ? editCategoriesWithRollover(exec, write) : write());
  },
  copyCategories: async (exec, args: Args['copyCategories']) => ({
    skippedLocked: 0,
    count: await copyCategoriesReturningCount(exec, args),
  }),
} satisfies Partial<{ [K in ActionName]: Handler<K> }>;

/** Shared guards for one source → target merge (self, system rows, existence,
 *  same kind, not-into-own-descendant). Read-only. Mirrors FinchCore
 *  `Categories.validateMerge`. */
async function validateMerge(exec: Exec, source: string, target: string): Promise<void> {
  if (source === target) {
    throw new I18nError('error.category.mergeSelf', {}, 'Cannot merge a category into itself');
  }
  await assertNotSystem(exec, source);
  await assertNotSystem(exec, target);
  const [s] = await exec('SELECT kind, ledger_id FROM categories WHERE id = ?', [source]);
  const [t] = await exec('SELECT kind, ledger_id FROM categories WHERE id = ?', [target]);
  if (!s || !t) throw new I18nError('error.notFound.category', {}, 'Category does not exist');
  if (String(s.ledger_id) !== String(t.ledger_id)) {
    throw new I18nError('error.category.otherLedger', {}, 'Category belongs to a different ledger');
  }
  if (String(s.kind) !== String(t.kind)) {
    throw new I18nError('error.category.mergeKind', {}, 'Categories must be the same type to merge');
  }
  if (await isInSubtreeOf(exec, target, source)) {
    throw new I18nError('error.category.mergeDescendant', {}, 'Cannot merge a category into its own subcategory');
  }
}

/** Repoint everything `source` holds onto `target` and re-parent its children
 *  under target (top-level fallback past the depth cap). No guards, no delete:
 *  the caller validated and deletes. Mirrors FinchCore `Categories.mergeOne`. */
async function mergeOne(exec: Exec, source: string, target: string): Promise<void> {
  await exec('UPDATE postings SET category_id = ? WHERE category_id = ?', [target, source]);
  await repointRuleRefs(exec, 'categoryId', 'category_id', source, target);
  await exec('UPDATE scheduled_templates SET category_id = ? WHERE category_id = ?', [target, source]);
  // scheduled_splits.category_id is ON DELETE RESTRICT: repointing is what lets
  // the caller's DELETE of `source` succeed.
  await exec('UPDATE scheduled_splits SET category_id = ? WHERE category_id = ?', [target, source]);
  await repointBudgetFilter(exec, 'category_ids', source, target);
  const children = await exec('SELECT id FROM categories WHERE parent_id = ?', [source]);
  for (const child of children) {
    const childId = String(child.id);
    const fits = (await categoryDepth(exec, target)) + (await subtreeDepth(exec, childId)) <= MAX_CATEGORY_DEPTH;
    await exec("UPDATE categories SET parent_id = ?, updated_at = datetime('now') WHERE id = ?", [
      fits ? target : null,
      childId,
    ]);
  }
}

/** Additively copy user categories from one ledger to another, preserving the
 *  tree and deduping by (kind, target parent, lowercased name). System rows are
 *  skipped. `ids` (optional) restricts to those categories plus their
 *  ancestors. Returns how many rows were actually INSERTED: an existing match
 *  is reused, not duplicated, so this is what the caller reports as "N added".
 *  Mirrors FinchCore `Categories.copyCategoriesReturningCount`. */
async function copyCategoriesReturningCount(exec: Exec, args: Args['copyCategories']): Promise<number> {
  const from = str(args.fromLedgerId);
  const to = str(args.toLedgerId);
  type Src = { parentId: string | null; name: string; kind: string; icon: string | null; color: string | null };
  const byId = new Map<string, Src>();
  for (const r of await exec(
    'SELECT id, parent_id, name, kind, icon, color FROM categories WHERE ledger_id = ? AND system IS NULL',
    [from],
  )) {
    byId.set(String(r.id), {
      parentId: r.parent_id == null ? null : String(r.parent_id),
      name: String(r.name),
      kind: String(r.kind),
      icon: r.icon == null ? null : String(r.icon),
      color: r.color == null ? null : String(r.color),
    });
  }
  // Wanted set: all user rows, or the ids plus their ancestors.
  const wanted = new Set(byId.keys());
  if (args.ids) {
    wanted.clear();
    for (const start of args.ids) {
      let cur: string | null = str(start);
      while (cur != null && byId.has(cur) && !wanted.has(cur)) {
        wanted.add(cur);
        cur = byId.get(cur)!.parentId;
      }
    }
  }
  // Target dedup map, over ALL target rows (system included): a source row
  // matching one of them is reused instead of copied.
  const dedup = new Map<string, string>();
  for (const r of await exec('SELECT id, parent_id, name, kind FROM categories WHERE ledger_id = ?', [to])) {
    dedup.set(
      `${String(r.kind)}|${r.parent_id ?? ''}|${String(r.name).toLowerCase()}`,
      String(r.id),
    );
  }
  let nextOrder = Number(
    (await exec('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM categories WHERE ledger_id = ?', [to]))[0]?.n ?? 0,
  );
  const idMap = new Map<string, string>(); // source id -> target id (existing or new)
  let added = 0; // NEW inserts only; reused matches don't count
  const pending = new Set(wanted);
  // Parents before children: a row is ready once its wanted parent has a target.
  while (pending.size) {
    const ready: string[] = [];
    for (const id of pending) {
      const p = byId.get(id)!.parentId;
      if (p == null || !wanted.has(p) || idMap.has(p)) ready.push(id);
    }
    if (!ready.length) break; // cycle safety (the schema prevents them)
    for (const src of ready.sort()) {
      const r = byId.get(src)!;
      const targetParent = r.parentId != null && wanted.has(r.parentId) ? idMap.get(r.parentId)! : null;
      const key = `${r.kind}|${targetParent ?? ''}|${r.name.toLowerCase()}`;
      const existing = dedup.get(key);
      if (existing) {
        idMap.set(src, existing);
      } else {
        const newCatId = newId('cat');
        await exec(
          "INSERT INTO categories (id,ledger_id,parent_id,name,kind,icon,color,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))",
          [newCatId, to, targetParent, r.name, r.kind, r.icon, r.color, nextOrder],
        );
        nextOrder++;
        idMap.set(src, newCatId);
        dedup.set(key, newCatId);
        added++;
      }
      pending.delete(src);
    }
  }
  return added;
}
