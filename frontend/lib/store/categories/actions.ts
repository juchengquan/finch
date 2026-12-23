// frontend/lib/store/categories/actions.ts — category action creators.
// Extracted from lib/store.ts:880-899 (createCategory, updateCategory,
// deleteCategory).

import { newId } from '../_shared/ids';
import { syncMutation, type SyncResult } from '../hydrate';
import type { SetState, GetState } from '../_shared/types';

export const categoryActions = (set: SetState, get: GetState) => ({
  createCategory: (input: {
    name: string;
    type?: string;
    icon?: string;
    color?: string;
    parentId?: string | null;
    ledgerId?: string;
  }): { id: string; synced: Promise<SyncResult> } => {
    const ledgerId = input.ledgerId ?? 'personal';
    const id = newId('cat', { long: false });
    const type = input.type ?? 'expense';
    const icon = input.icon ?? null;
    const color = input.color ?? null;
    const parentId = input.parentId ?? null;
    set((s) => ({ categories: [...s.categories, { id, ledgerId, parentId, name: input.name, type, icon, color }] }));
    const synced = syncMutation('createCategory', { ledgerId, parentId, name: input.name, type, icon, color });
    return { id, synced };
  },

  updateCategory: (
    id: string,
    patch: { name?: string; type?: string; icon?: string | null; color?: string | null; parentId?: string | null },
  ): Promise<SyncResult> => {
    set((s) => ({ categories: s.categories.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
    return syncMutation('updateCategory', { id, patch });
  },

  deleteCategory: (id: string): Promise<SyncResult> => {
    set((s) => ({ categories: s.categories.filter((c) => c.id !== id) }));
    return syncMutation('deleteCategory', { id });
  },

  // Merge one into `targetId`, or several at once. The optimistic update only
  // drops the sources; everything else they referenced (postings, budgets,
  // rules, children) comes back corrected in the server's re-projection.
  mergeCategory: (sourceId: string, targetId: string): Promise<SyncResult> => {
    set((s) => ({ categories: s.categories.filter((c) => c.id !== sourceId) }));
    return syncMutation('mergeCategory', { sourceId, targetId });
  },

  mergeCategories: (sourceIds: string[], targetId: string): Promise<SyncResult> => {
    const drop = new Set(sourceIds);
    set((s) => ({ categories: s.categories.filter((c) => !drop.has(c.id)) }));
    return syncMutation('mergeCategories', { sourceIds, targetId });
  },

  // One drag = one action: every parent/sort-order move lands together (the
  // server validates the batch and writes it atomically). The optimistic update
  // applies the same moves so the list settles immediately.
  setCategoryOrder: (moves: { id: string; parentId: string | null; sortOrder: number }[]): Promise<SyncResult> => {
    const byId = new Map(moves.map((m) => [m.id, m]));
    set((s) => ({
      categories: s.categories.map((c) => {
        const m = byId.get(c.id);
        return m ? { ...c, parentId: m.parentId, sortOrder: m.sortOrder } : c;
      }),
    }));
    return syncMutation('setCategoryOrder', { moves });
  },

  // Additive copy from another ledger. No optimistic rows: dedup and the
  // generated ids are the server's, so the projection that comes back is the
  // truth. Resolves with how many rows were actually added.
  copyCategories: (input: { fromLedgerId: string; toLedgerId: string; ids?: string[] }) =>
    syncMutation('copyCategories', input),
});
