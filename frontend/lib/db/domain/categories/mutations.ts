import type { Exec } from '../../core/repo';
import type { ActionName, Args } from '../_args';
import { I18nError } from '@/lib/i18n-error';
import { newId } from '../_shared/ids';
import {
  updateCategory as qUpdateCategory,
  deleteCategory as qDeleteCategory,
  type CategoryPatch,
} from './queries';
import { assertCanBeParent, assertSubtreeFitsUnder, categoryDepth, isInSubtreeOf, subtreeDepth } from './_depth';
import { repointBudgetFilter, repointRuleRefs } from '../_shared/merge-refs';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void>;

const str = (v: unknown) => String(v);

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

export const handlers = {
  createCategory: async (exec, args: Args['createCategory']) => {
    const ledgerId = str(args.ledgerId || 'personal');
    const name = str(args.name).trim();
    if (!name) throw new I18nError('error.required.categoryName', {}, 'Category name is required');
    const type = args.type ? str(args.type) : 'expense';
    const icon = args.icon ? str(args.icon) : null;
    const color = args.color ? str(args.color) : null;
    const parentId = args.parentId ? str(args.parentId) : null;
    if (parentId != null) await assertCanBeParent(exec, parentId);
    const rows = await exec('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM categories WHERE ledger_id = ?', [ledgerId]);
    await exec("INSERT INTO categories (id,ledger_id,parent_id,name,kind,icon,color,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))", [
      newId('cat'), ledgerId, parentId, name, type, icon, color, Number(rows[0]?.n ?? 0),
    ]);
    return;
  },
  updateCategory: async (exec, args: Args['updateCategory']) => {
    const id = str(args.id);
    const patch = (args.patch ?? {}) as CategoryPatch;
    if (patch.name !== undefined && !str(patch.name).trim()) throw new I18nError('error.required.categoryName', {}, 'Category name is required');
    if (patch.parentId !== undefined && patch.parentId !== null) {
      if (patch.parentId === id) throw new I18nError('error.category.selfParent', {}, 'A category cannot be its own parent');
      if (await isInSubtreeOf(exec, patch.parentId, id)) {
        throw new I18nError('error.category.underDescendant', {}, 'A category cannot be moved under its own descendant');
      }
      await assertSubtreeFitsUnder(exec, id, patch.parentId);
    }
    if (patch.type !== undefined || patch.parentId !== undefined) await assertNotSystem(exec, id);
    await qUpdateCategory(exec, id, patch);
    return;
  },
  deleteCategory: async (exec, args: Args['deleteCategory']) => {
    const id = str(args.id);
    await assertNotSystem(exec, id);
    await qDeleteCategory(exec, id);
  },
  mergeCategory: async (exec, args: Args['mergeCategory']) => {
    const sourceId = str(args.sourceId);
    const targetId = str(args.targetId);
    await validateMerge(exec, sourceId, targetId);
    await mergeOne(exec, sourceId, targetId);
    await exec('DELETE FROM categories WHERE id = ?', [sourceId]);
  },
  mergeCategories: async (exec, args: Args['mergeCategories']) => {
    const sourceIds = Array.isArray(args.sourceIds) ? args.sourceIds.map(str) : [];
    const targetId = str(args.targetId);
    if (!sourceIds.length) {
      throw new I18nError('error.invalidArgs', {}, 'mergeCategories requires at least one source');
    }
    // Validate every source before writing anything: one bad id aborts the set.
    for (const sourceId of sourceIds) await validateMerge(exec, sourceId, targetId);
    for (const sourceId of sourceIds) await mergeOne(exec, sourceId, targetId);
    for (const sourceId of sourceIds) await exec('DELETE FROM categories WHERE id = ?', [sourceId]);
  },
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
  const [s] = await exec('SELECT kind FROM categories WHERE id = ?', [source]);
  const [t] = await exec('SELECT kind FROM categories WHERE id = ?', [target]);
  if (!s || !t) throw new I18nError('error.notFound.category', {}, 'Category does not exist');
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
    const fits = (await categoryDepth(exec, target)) + (await subtreeDepth(exec, childId)) <= 3;
    await exec("UPDATE categories SET parent_id = ?, updated_at = datetime('now') WHERE id = ?", [
      fits ? target : null,
      childId,
    ]);
  }
}
