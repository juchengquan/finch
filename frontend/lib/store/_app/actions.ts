// frontend/lib/store/_app/actions.ts — app-level (cross-cutting) action
// creators. Extracted from lib/store.ts:360-389 (setDisplayCurrency,
// setBackupFrequency, setBackupRetention, changeLedgerBase) +
// lib/store.ts:1154-1160 (reset).
//
// These are not domain-bound actions — they touch the cross-cutting
// `displayCurrencyByLedger` / `backupConfig` slices plus the ledgers
// slice (for `changeLedgerBase` and `reset`).
// `reset` also re-seeds the transactions / scheduled slices from the
// initial seed JSON.

import transactionsData from '@/shared/data/transactions.json';
import scheduledData from '@/shared/data/scheduled-templates.json';
import { syncMutation, type SyncResult } from '../hydrate';
import { applyIdOrder } from '@/shared/order';
import { endAllSessions } from '@/lib/reconcile-session';
import { normalizeTrackedCurrencies } from '@/shared/currencies';
import type { SetState, GetState } from '../_shared/types';
import type { Tx } from '@/shared/types/transactions';
import type { ScheduledTemplate } from '@/shared/types/scheduled';

const SEED_TX = transactionsData as Tx[];
const SEED_SCHEDULED = scheduledData as ScheduledTemplate[];

export const appActions = (set: SetState, get: GetState) => ({
  setDisplayCurrency: (ledgerId: string, currency: string): Promise<SyncResult> => {
    set((s) => ({ displayCurrencyByLedger: { ...s.displayCurrencyByLedger, [ledgerId]: currency } }));
    return syncMutation('setDisplayCurrency', { ledgerId, currency });
  },

  setBudgetOrder: (ledgerId: string, budgetIds: string[]): Promise<SyncResult> => {
    set((s) => ({ budgetOrderByLedger: { ...s.budgetOrderByLedger, [ledgerId]: budgetIds } }));
    return syncMutation('setBudgetOrder', { ledgerId, budgetIds });
  },

  setLedgerOrder: (ledgerIds: string[]): Promise<SyncResult> => {
    // Reorder the local list too, so the switcher follows immediately.
    set((s) => ({ ledgerOrder: ledgerIds, ledgers: applyIdOrder(s.ledgers, ledgerIds) }));
    return syncMutation('setLedgerOrder', { ledgerIds });
  },

  setTrackedCurrencies: (codes: string[]): Promise<SyncResult> => {
    const normalized = normalizeTrackedCurrencies(codes);
    set({ trackedCurrencies: normalized });
    return syncMutation('setTrackedCurrencies', { codes: normalized });
  },

  setBackupFrequency: (frequencyMs: number): Promise<SyncResult> => {
    set((s) => ({ backupConfig: { ...s.backupConfig, frequencyMs } }));
    return syncMutation('setBackupFrequency', { frequencyMs });
  },

  setBackupRetention: (retention: number): Promise<SyncResult> => {
    set((s) => ({ backupConfig: { ...s.backupConfig, retention } }));
    return syncMutation('setBackupRetention', { retention });
  },

  changeLedgerBase: (ledgerId: string, newBase: string) => {
    // The server-side recompute rewrites every locked amount_base in the
    // ledger; the projection that comes back has the new base and the
    // re-derived figures everywhere. Optimistic update flips the local
    // base immediately so the UI doesn't show stale labels.
    set((s) => ({
      ledgers: s.ledgers.map((l) => (l.id === ledgerId ? { ...l, base: newBase } : l)),
    }));
    return syncMutation('changeLedgerBase', { ledgerId, newBase });
  },

  reset: async () => {
    set({
      transactions: SEED_TX,
      scheduled: SEED_SCHEDULED,
    });
    const result = await syncMutation('reset');
    if (result.ok) endAllSessions();
    return result;
  },
});
