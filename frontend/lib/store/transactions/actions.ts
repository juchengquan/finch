// frontend/lib/store/transactions/actions.ts — transaction action creators.
// Extracted from lib/store.ts:470-647 (the bulk of the original actions).
// Also owns the two attachment actions (uploadAttachment, removeAttachment)
// from lib/store.ts:554-575 — the attachments state is just a slice of
// `state.attachments`, but the action creators live with the transactions
// domain because every attachment is bound to a transaction.
//
// Inlined store references like `useFinanceStore.getState()` are
// translated to the factory's `get()` parameter; a fresh server state is
// adopted through `applyServerState` (structural share), never by replacing
// the whole store.

import { newId } from '../_shared/ids';
import { applyServerState, mutationsSettled, syncMutation, type SyncResult } from '../hydrate';
import { localToday } from '@/lib/local-today';
import { isDuePending } from '@/lib/select';
import { allocateByLargestRemainder } from '@/lib/split-allocation';
import type { SetState, GetState } from '../_shared/types';
import type { Tx, TxSplit, TxSplitInput } from './state';

/** What a create-with-receipts did. `created` is false when the server
 *  rejected the entry (the store then reloads and drops the optimistic row);
 *  a failed upload never undoes a created entry. */
export interface AddWithAttachmentsResult {
  /** The client's optimistic id (the server mints its own). */
  id: string;
  created: boolean;
  /** The server's entry id, the handle a retry needs. Absent when the create
   *  was rejected or the server did not report one. */
  entryId?: string;
  uploaded: number;
  failed: { file: File; error: unknown }[];
}

/** Upload receipts one at a time. Each upload is its own server write, and the
 *  order keeps the receipts in the order they were picked; one failure does not
 *  stop the rest, it is collected. */
async function uploadReceipts(
  transactionId: string,
  files: readonly File[],
): Promise<{ uploaded: number; failed: { file: File; error: unknown }[] }> {
  let uploaded = 0;
  const failed: { file: File; error: unknown }[] = [];
  for (const file of files) {
    try {
      await uploadReceipt(transactionId, file);
      uploaded += 1;
    } catch (error) {
      failed.push({ file, error });
    }
  }
  return { uploaded, failed };
}

/** Which rows confirming the `named` ones confirms: their entries' other legs,
 *  and the other half of a transfer between ledgers, in whatever ledger it is
 *  (#1044). What the server's confirm actions do. */
function confirmedWith(rows: readonly Tx[], named: (t: Tx) => boolean): (t: Tx) => boolean {
  const entries = new Set<string>();
  const links = new Set<string>();
  for (const t of rows) {
    if (!named(t)) continue;
    if (t.entryId != null) entries.add(t.entryId);
    if (t.interledgerLinkId != null) links.add(t.interledgerLinkId);
  }
  return (t) => named(t)
    || (t.entryId != null && entries.has(t.entryId))
    || (t.interledgerLinkId != null && links.has(t.interledgerLinkId));
}

/** Insert a transaction optimistically and start its server write. Returns
 *  the client id and the sync's promise, so a caller that needs the server's
 *  id (a receipt upload) can wait for it. */
function insertTransaction(
  set: SetState,
  tx: Omit<Tx, 'id'> & { counterpartyId?: string | null },
  opts?: { cleared?: boolean },
): { id: string; synced: Promise<SyncResult> } {
  const id = newId('t', { long: false });
  const clearedAt = opts?.cleared ? new Date().toISOString() : undefined;
  set((s) => ({ transactions: [{ ...tx, id, ...(clearedAt ? { clearedAt } : {}) }, ...s.transactions] }));
  const synced = syncMutation('addTransaction', {
    ledgerId: tx.ledgerId ?? 'personal',
    accountId: tx.account,
    // `amount` is native (what the user entered); `amountBase` drives balances.
    amount: tx.nativeAmount ?? tx.amount,
    amountBase: tx.amount,
    currency: tx.currency,
    merchant: tx.merchant,
    categoryId: tx.category,
    date: tx.date,
    time: tx.time,
    note: tx.note,
    status: tx.pending ? 'pending' : 'confirmed',
    kind: tx.kind,
    refundedTransactionId: tx.refundedTransactionId,
    // Optional explicit counterparty link; the server's addTransaction
    // is a thin wrapper around insertTxRow which resolves the link
    // (auto-resolve by name, or accepts an explicit counterpartyId).
    counterpartyId: tx.counterpartyId ?? null,
    cleared: opts?.cleared === true,
  });
  return { id, synced };
}

/** Upload one receipt for an existing transaction and adopt the server state.
 *  Upload bypasses syncMutation (multipart body, not JSON); the route returns
 *  the same ProjectedState shape, so adoption goes through the same
 *  applyServerState path. Errors (size cap, mime allowlist, missing entry)
 *  are thrown for the caller to surface. */
async function uploadReceipt(transactionId: string, file: File): Promise<string> {
  const { uploadAttachment } = await import('@/lib/api-client');
  const state = await uploadAttachment(transactionId, file);
  applyServerState(state);
  // The new row is the most recent one for this transaction.
  const created = [...state.attachments]
    .filter((a) => a.transactionId === transactionId)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
  return created?.id ?? '';
}

export const transactionActions = (set: SetState, get: GetState) => ({
  /** `opts.cleared` books it already cleared (reconcile's "add missing"). It
   *  must ride on the add itself: the returned id is the client's own, and the
   *  server mints a different one, so a follow-up setCleared(id) matched nothing. */
  addTransaction: (tx: Omit<Tx, 'id'> & { counterpartyId?: string | null }, opts?: { cleared?: boolean }): string =>
    insertTransaction(set, tx, opts).id,

  /** Add a transaction and then upload its receipts, in that order: the
   *  attachment API needs the entry that the server actually wrote, so the
   *  uploads wait for the create's round-trip and use its entry id. One
   *  receipt failing does not undo the entry; it is reported back instead. */
  addTransactionWithAttachments: async (
    tx: Omit<Tx, 'id'> & { counterpartyId?: string | null },
    files: File[],
  ): Promise<AddWithAttachmentsResult> => {
    const { id, synced } = insertTransaction(set, tx);
    const result = await synced;
    if (!result.ok) {
      return { id, created: false, uploaded: 0, failed: files.map((file) => ({ file, error: result.error })) };
    }
    if (!result.entryId) {
      const error = new Error('The server did not report the created entry');
      return { id, created: true, uploaded: 0, failed: files.map((file) => ({ file, error })) };
    }
    const { uploaded, failed } = await uploadReceipts(result.entryId, files);
    return { id, created: true, entryId: result.entryId, uploaded, failed };
  },

  /** Upload receipts to an entry that already exists (the retry after a partial
   *  failure). Same per-file reporting as the create flow. */
  uploadAttachments: (transactionId: string, files: File[]): Promise<{
    uploaded: number;
    failed: { file: File; error: unknown }[];
  }> => uploadReceipts(transactionId, files),

  adjustAccountBalance: (accountId: string, targetBalance: number, note?: string): void => {
    // The server rewrites/inserts the delta + recomputes; adopt the re-projection.
    syncMutation('adjustAccountBalance', { accountId, targetBalance, note });
  },

  updateTransaction: (id: string, patch: Partial<Tx>): void => {
    set((s) => ({
      transactions: s.transactions.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
    // The server patch names the row's `status`, not the client's `pending`
    // flag, and JSON drops `undefined` — so a cleared note/time must travel as
    // an explicit null or the server keeps the old value. Only keys the caller
    // sent are mapped, so a partial patch never clears a field it did not
    // mention.
    const { pending, ...rest } = patch;
    const serverPatch: Record<string, unknown> = { ...rest };
    if (pending !== undefined) serverPatch.status = pending ? 'pending' : 'confirmed';
    if ('note' in patch) serverPatch.note = patch.note ?? null;
    if ('time' in patch) serverPatch.time = patch.time ?? null;
    syncMutation('updateTransaction', { id, patch: serverPatch });
  },

  bulkRecategorize: (ids: string[], categoryId: string | null): void => {
    if (!ids.length) return;
    const idSet = new Set(ids);
    set((s) => ({
      transactions: s.transactions.map((t) => (idSet.has(t.id) ? { ...t, category: categoryId } : t)),
    }));
    syncMutation('bulkRecategorize', { ids, categoryId });
  },

  setCleared: (transactionId: string, cleared: boolean): void => {
    // Optimistic flip. Persist the same ISO timestamp the server would set
    // so the UI's clearedBalance line stays consistent until the projection
    // round-trip overwrites it.
    const stamp = cleared ? new Date().toISOString() : null;
    set((s) => ({
      transactions: s.transactions.map((t) =>
        t.id === transactionId ? { ...t, clearedAt: stamp } : t,
      ),
    }));
    syncMutation('setCleared', { id: transactionId, cleared });
  },

  setReviewed: (transactionId: string, reviewed: boolean): void => {
    const stamp = reviewed ? new Date().toISOString() : null;
    set((s) => ({
      transactions: s.transactions.map((t) =>
        t.id === transactionId ? { ...t, reviewedAt: stamp } : t,
      ),
    }));
    syncMutation('setReviewed', { id: transactionId, reviewed });
  },

  markAllReviewed: (ledgerId: string, opts?: { accountId?: string }): void => {
    const accountId = opts?.accountId;
    const stamp = new Date().toISOString();
    set((s) => ({
      transactions: s.transactions.map((t) => {
        if ((t.ledgerId ?? 'personal') !== ledgerId) return t;
        if (accountId && t.account !== accountId) return t;
        if (t.pending || t.reviewedAt) return t;
        return { ...t, reviewedAt: stamp };
      }),
    }));
    syncMutation('markAllReviewed', { ledgerId, accountId });
  },

  uploadAttachment: (transactionId: string, file: File): Promise<string> =>
    uploadReceipt(transactionId, file),

  removeAttachment: (id: string): void => {
    // Optimistic — drop the projected row immediately; the server
    // round-trip overwrites the slice with the authoritative state
    // (and unlinks the file).
    set((s) => ({ attachments: s.attachments.filter((a) => a.id !== id) }));
    syncMutation('removeAttachment', { id });
  },

  /** `expectedAdjustment` is the difference on screen: the server books exactly
   *  that, or marks the account reconciled when it is 0, or refuses. */
  reconcileAccount: async ({ accountId, statementBalance, statementDate, postAdjustment, expectedAdjustment }: {
    accountId: string;
    statementBalance: number;
    statementDate: string;
    postAdjustment: boolean;
    expectedAdjustment?: number;
  }): Promise<SyncResult> => {
    // The difference counts the ticks just made, so they have to be there first.
    await mutationsSettled();
    // Optimistic checkpoint stamp; the remainder Adjustment + cleared
    // flips on it arrive on the round-trip (we don't try to mirror the
    // SUM-and-post logic client-side — it's all in the server case).
    set((s) => ({
      accounts: s.accounts.map((a) =>
        a.id === accountId
          ? { ...a, lastReconciledAt: statementDate, lastReconciledBalance: statementBalance }
          : a,
      ),
    }));
    return syncMutation('reconcileAccount', { accountId, statementBalance, statementDate, postAdjustment, expectedAdjustment });
  },

  deleteTransaction: (id: string): void => {
    set((s) => ({ transactions: s.transactions.filter((t) => t.id !== id) }));
    syncMutation('deleteTransaction', { id });
  },

  // Pending items are transactions with status='pending'. Confirming flips the
  // status (flowing into reports/balances); cancelling voids the transaction.
  confirmPending: (id: string): void => {
    set((s) => {
      const confirms = confirmedWith(s.transactions, (t) => t.id === id);
      return { transactions: s.transactions.map((t) => (confirms(t) ? { ...t, pending: false } : t)) };
    });
    syncMutation('confirmTransaction', { id });
  },

  confirmPendingWithMatch: (
    id: string,
    resolution: { kind: 'existing'; id: string } | { kind: 'new'; name: string } | { kind: 'skip' },
  ): void => {
    // Optimistically flip status. The server-side `confirmPendingWithMerchant`
    // mutation handles status flip + counterparty link + description rewrite
    // in a single UPDATE. We patch the local row's counterpartyId + merchant
    // so the UI doesn't wait for the round-trip to render the canonical name.
    set((s) => {
      const confirms = confirmedWith(s.transactions, (t) => t.id === id);
      const entryId = s.transactions.find((t) => t.id === id)?.entryId;
      return { transactions: s.transactions.map((t) => {
        if (!confirms(t)) return t;
        // The merchant goes on the entry itself, and only while it is pending: a row
        // already confirmed and the other half of a transfer between ledgers keep
        // theirs, as on the server.
        const named = t.id === id || (entryId != null && t.entryId === entryId);
        if (!named || !t.pending) return { ...t, pending: false };
        // Optimistic preview: if we know the canonical name, surface it
        // immediately. The server re-projects and replaces this with the
        // authoritative row.
        const patched: Tx = { ...t, pending: false };
        if (resolution.kind === 'existing') {
          const cp = get().counterparties.find((c) => c.id === resolution.id);
          if (cp) {
            patched.counterpartyId = cp.id;
            patched.merchant = cp.name;
          } else {
            patched.counterpartyId = resolution.id;
          }
        } else if (resolution.kind === 'new') {
          // Don't fabricate an id — leave the FK unset optimistically.
          // The server creates the counterparty and the projected state
          // surfaces the link.
          patched.merchant = resolution.name;
        }
        return patched;
      }) };
    });
    syncMutation('confirmPendingWithMerchant', {
      id,
      counterpartyId: resolution.kind === 'existing' ? resolution.id : null,
      newCounterpartyName: resolution.kind === 'new' ? resolution.name : null,
    });
  },

  // Also skips the scheduled occurrence the row fulfilled, so the next load
  // doesn't generate it again.
  cancelPending: (id: string): void => {
    set((s) => {
      const entryId = s.transactions.find((t) => t.id === id)?.entryId;
      return {
        transactions: s.transactions.filter((t) =>
          !(t.id === id || (entryId != null && t.entryId === entryId)),
        ),
      };
    });
    syncMutation('deleteTransactionSkippingOccurrence', { id, today: localToday() });
  },

  /** Confirm one ledger's pending rows: those due by `dueAsOf` (YYYY-MM-DD), or
   *  every one without it. */
  confirmAllPending: (ledgerId: string, dueAsOf?: string): void => {
    set((s) => {
      const confirms = confirmedWith(s.transactions, (t) => (dueAsOf
        ? isDuePending(t, ledgerId, dueAsOf)
        : !!t.pending && (t.ledgerId ?? 'personal') === ledgerId));
      return { transactions: s.transactions.map((t) => (confirms(t) ? { ...t, pending: false } : t)) };
    });
    syncMutation('confirmAllPending', dueAsOf ? { ledgerId, dueAsOf } : { ledgerId });
  },

  setTransactionTags: (transactionId: string, tagIds: string[]): void => {
    set((s) => ({
      transactions: s.transactions.map((t) => (t.id === transactionId ? { ...t, tags: tagIds } : t)),
    }));
    syncMutation('setTransactionTags', { id: transactionId, tagIds });
  },

  setTransactionSplits: (transactionId: string, splits: TxSplitInput[]): void => {
    set((s) => ({
      transactions: s.transactions.map((t) => {
        if (t.id !== transactionId) return t;
        if (!splits.length) {
          const { splits: _drop, ...rest } = t;
          void _drop;
          return rest;
        }
        // Splits are in the transaction's own currency; the optimistic base
        // figures are allocated by largest remainder to the row's base total
        // (the server projection replaces them).
        const base = get().ledgers.find((l) => l.id === t.ledgerId)?.base ?? 'USD';
        const baseMags = allocateByLargestRemainder(splits.map((sp) => sp.amount), Math.abs(t.amount), base);
        const baseSign = t.amount < 0 ? -1 : 1;
        const optimistic: TxSplit[] = splits.map((sp, i) => ({
          id: `${transactionId}-s-${i}`,
          categoryId: sp.categoryId,
          amount: sp.amount,
          amountBase: baseSign * baseMags[i],
          description: sp.description ?? null,
        }));
        return { ...t, splits: optimistic };
      }),
    }));
    syncMutation('setTransactionSplits', {
      id: transactionId,
      splits: splits.map((s) => ({
        categoryId: s.categoryId,
        amount: s.amount,
        description: s.description ?? null,
      })),
    });
  },
});
