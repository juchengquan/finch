// frontend/lib/store/counterparties/actions.ts — counterparty action creators.
// Extracted from lib/store.ts:863-871 (verifyCounterparty, unverifyCounterparty)
// + lib/store.ts:1059-1075 (createCounterparty, updateCounterparty,
// deleteCounterparty).

import { newId } from '../_shared/ids';
import { syncMutation, type SyncResult } from '../hydrate';
import type { SetState, GetState } from '../_shared/types';

export const counterpartyActions = (set: SetState, get: GetState) => ({
  createCounterparty: (input: { name: string }): { id: string; synced: Promise<SyncResult> } => {
    const id = newId('cp', { long: false });
    // Merchants are global — there is no per-ledger scoping (schema 2026-07-20).
    set((s) => ({ counterparties: [...s.counterparties, { id, name: input.name, verified: false }] }));
    const synced = syncMutation('createCounterparty', { id, name: input.name });
    return { id, synced };
  },

  updateCounterparty: (id: string, patch: { name?: string }): Promise<SyncResult> => {
    set((s) => ({ counterparties: s.counterparties.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
    return syncMutation('updateCounterparty', { id, patch });
  },

  deleteCounterparty: (id: string): Promise<SyncResult> => {
    set((s) => ({ counterparties: s.counterparties.filter((c) => c.id !== id) }));
    return syncMutation('deleteCounterparty', { id });
  },

  verifyCounterparty: (id: string): Promise<SyncResult> => {
    set((s) => ({ counterparties: s.counterparties.map((c) => (c.id === id ? { ...c, verified: true } : c)) }));
    return syncMutation('verifyCounterparty', { id });
  },

  unverifyCounterparty: (id: string): Promise<SyncResult> => {
    set((s) => ({ counterparties: s.counterparties.map((c) => (c.id === id ? { ...c, verified: false } : c)) }));
    return syncMutation('unverifyCounterparty', { id });
  },

  // Merge merchants into `targetId`. Only the source rows are dropped here;
  // entries/budgets/rules that named them are corrected by the server's
  // re-projection.
  mergeCounterparty: (sourceId: string, targetId: string): Promise<SyncResult> => {
    set((s) => ({ counterparties: s.counterparties.filter((c) => c.id !== sourceId) }));
    return syncMutation('mergeCounterparty', { sourceId, targetId });
  },

  mergeCounterparties: (sourceIds: string[], targetId: string): Promise<SyncResult> => {
    const drop = new Set(sourceIds);
    set((s) => ({ counterparties: s.counterparties.filter((c) => !drop.has(c.id)) }));
    return syncMutation('mergeCounterparties', { sourceIds, targetId });
  },
});
