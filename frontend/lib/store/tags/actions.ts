// frontend/lib/store/tags/actions.ts — tag action creators.
// Extracted from lib/store.ts:901-960 (createTag, updateTag, deleteTag).

import { newId } from '../_shared/ids';
import { syncMutation, type SyncResult } from '../hydrate';
import type { SetState, GetState } from '../_shared/types';

export const tagActions = (set: SetState, get: GetState) => ({
  /** Creates the tag locally and returns its id plus the sync promise, so a
   *  follow-up mutation that names the new tag can wait for it to land. */
  createTag: (input: { name: string; color?: string; ledgerId?: string }): {
    id: string;
    synced: Promise<SyncResult>;
  } => {
    const ledgerId = input.ledgerId ?? 'personal';
    const id = newId('tag', { long: false });
    const color = input.color ?? null;
    set((s) => ({ tags: [...s.tags, { id, ledgerId, name: input.name, color }] }));
    const synced = syncMutation('createTag', { id, ledgerId, name: input.name, color });
    return { id, synced };
  },

  updateTag: (id: string, patch: { name?: string; color?: string | null }): Promise<SyncResult> => {
    set((s) => ({ tags: s.tags.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
    return syncMutation('updateTag', { id, patch });
  },

  deleteTag: (id: string): Promise<SyncResult> => {
    set((s) => ({
      tags: s.tags.filter((t) => t.id !== id),
      transactions: s.transactions.map((t) => (t.tags ? { ...t, tags: t.tags.filter((x) => x !== id) } : t)),
    }));
    return syncMutation('deleteTag', { id });
  },

  // Merge tags into `targetId`. Optimistically re-tag entries carrying the
  // sources (deduped, so an entry with both ends up with target once); the
  // server's re-projection lands the repointed rules/budgets too.
  mergeTag: (sourceId: string, targetId: string): Promise<SyncResult> => {
    set((s) => ({
      tags: s.tags.filter((t) => t.id !== sourceId),
      transactions: s.transactions.map((t) =>
        t.tags?.includes(sourceId)
          ? { ...t, tags: [...new Set(t.tags.map((x) => (x === sourceId ? targetId : x)))] }
          : t,
      ),
    }));
    return syncMutation('mergeTag', { sourceId, targetId });
  },

  mergeTags: (sourceIds: string[], targetId: string): Promise<SyncResult> => {
    const sources = new Set(sourceIds);
    set((s) => ({
      tags: s.tags.filter((t) => !sources.has(t.id)),
      transactions: s.transactions.map((t) =>
        t.tags?.some((x) => sources.has(x))
          ? { ...t, tags: [...new Set(t.tags.map((x) => (sources.has(x) ? targetId : x)))] }
          : t,
      ),
    }));
    return syncMutation('mergeTags', { sourceIds, targetId });
  },

  // Additive copy from another ledger; resolves with how many tags were added.
  copyTags: (input: { fromLedgerId: string; toLedgerId: string; ids?: string[] }) =>
    syncMutation('copyTags', input),
});
