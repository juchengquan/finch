// frontend/lib/store/rules/actions.ts — rules-engine action creators.
// Extracted from lib/store.ts:962-1006 (createRule, updateRule, deleteRule,
// backfillRule).

import { newId } from '../_shared/ids';
import { syncMutation, type SyncResult } from '../hydrate';
import type { SetState, GetState } from '../_shared/types';
import type { Rule, Condition, Action } from '@/shared/types/rules';

export const ruleActions = (set: SetState, get: GetState) => ({
  createRule: (input: {
    name?: string | null;
    priority?: number;
    condition: Condition;
    actions: Action[];
    isActive?: boolean;
    runOnEdit?: boolean;
    ledgerId?: string;
  }): { id: string; synced: Promise<SyncResult> } => {
    const id = newId('rule', { long: false });
    const ledgerId = input.ledgerId ?? 'personal';
    const optimistic: Rule = {
      id,
      ledgerId,
      name: input.name ?? null,
      priority: input.priority ?? 100,
      condition: input.condition,
      actions: input.actions,
      isActive: input.isActive !== false,
      runOnEdit: input.runOnEdit === true,
      lastAppliedAt: null,
    };
    set((s) => ({ rules: [...s.rules, optimistic] }));
    const synced = syncMutation('createRule', {
      id,
      ledgerId,
      name: input.name ?? null,
      priority: optimistic.priority,
      condition: input.condition,
      actions: input.actions,
      isActive: optimistic.isActive,
      runOnEdit: optimistic.runOnEdit,
    });
    return { id, synced };
  },

  updateRule: (
    id: string,
    patch: {
      name?: string | null;
      priority?: number;
      condition?: Condition;
      actions?: Action[];
      isActive?: boolean;
      runOnEdit?: boolean;
    },
  ): Promise<SyncResult> => {
    set((s) => ({
      rules: s.rules.map((r) => (r.id === id ? { ...r, ...patch, name: patch.name ?? r.name } : r)),
    }));
    return syncMutation('updateRule', { id, patch });
  },

  deleteRule: (id: string): Promise<SyncResult> => {
    set((s) => ({ rules: s.rules.filter((r) => r.id !== id) }));
    return syncMutation('deleteRule', { id });
  },

  backfillRule: (id: string): Promise<SyncResult> => {
    // No optimistic update — the server re-projection lands the patched
    // transactions + the rule's new last_applied_at on the round-trip.
    return syncMutation('backfillRule', { id });
  },
});
