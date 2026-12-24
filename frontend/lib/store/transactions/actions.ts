// frontend/lib/store/transactions/actions.ts — transaction action creators.
// Extracted from lib/store.ts:470-647 (the bulk of the original actions).
// Also uploads receipts (uploadAttachments): every attachment is bound to a
// transaction. Whatever else the transaction view changes, removing a receipt
// included, goes through the one `editTransaction`.
//
// Inlined store references like `useFinanceStore.getState()` are
// translated to the factory's `get()` parameter; a fresh server state is
// adopted through `applyServerState` (structural share), never by replacing
// the whole store.

import { newId } from '../_shared/ids';
import { applyServerState, mutationsSettled, syncMutation, trySync, type SyncResult } from '../hydrate';
import { closeUndo } from '../undo-offer';
import { localToday } from '@/shared/local-today';
import { isDuePending } from '@/shared/select';
import type { SetState, GetState } from '../_shared/types';
import type { Args } from '@/shared/api/actions';
import type { AddInput, Tx, TransactionEdit, PickedMerchant } from '@/shared/types/transactions';

/** What a create-with-receipts did. `created` is false when the server
 *  rejected the entry (the store then reloads and drops the optimistic row);
 *  a failed upload never undoes a created entry. */
export interface AddWithAttachmentsResult {
  /** The client's optimistic id (the server mints its own). */
  id: string;
  created: boolean;
  /** Why it was not created. */
  error?: unknown;
  /** No answer came, so it may be there after all. Only the very same call again
   *  tells: a caller keeps what it sent until then. */
  unknown?: boolean;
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
  get: GetState,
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
      // The receipt may be there with only the answer lost.
      const { fetchStateStamped } = await import('@/lib/api-client');
      await fetchStateStamped({ once: true }).then(({ state, stamp, saves }) => applyServerState(state, stamp, saves), () => {});
      if (get().attachments.some((a) => a.id === receiptId(file))) uploaded += 1;
      else failed.push({ file, error });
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

/** A transaction to add, with what its merchant picker asked for. */
export type NewTransaction = Omit<Tx, 'id' | 'kind'> & {
  kind?: AddInput['kind'];
  counterpartyId?: string | null;
  /** Tags typed in the form that don't exist yet: the server creates them with it. */
  newTags?: { id: string; name: string }[];
} & PickedMerchant;

/** Insert a transaction optimistically. Returns the client id and the arguments
 *  of its server write. */
function insertTransaction(
  set: SetState,
  { createMerchant, verifyMerchantId, newTags, ...tx }: NewTransaction,
  opts?: { cleared?: boolean },
): { id: string; args: AddInput } {
  const id = newId('t', { long: false });
  const clearedAt = opts?.cleared ? new Date().toISOString() : undefined;
  set((s) => ({ transactions: [{ ...tx, id, ...(clearedAt ? { clearedAt } : {}) }, ...s.transactions] }));
  const args: AddInput = {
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
    createMerchant,
    verifyMerchantId,
    tagIds: tx.tags,
    newTags,
    splits: tx.splits?.map(({ categoryId, amount, description }) => ({ categoryId, amount, description })),
    // Fulfilling a scheduled date: refused when it was posted or skipped meanwhile.
    sourceTemplateId: tx.sourceTemplateId,
    occurrenceDate: tx.occurrenceDate,
    expectOpen: tx.sourceTemplateId !== undefined ? true : undefined,
  };
  return { id, args };
}

/** The actions that take the new entry's id. */
type Adding = 'addTransaction' | 'adjustAccountBalance' | 'createTransfer' | 'createInterledgerTransfer';

/** Send an add under an entry id of the caller's. When its answer got lost, the
 *  entry is in the state read afterwards, and that counts as added. A caller that
 *  sends it again has to send the same: this can't see what the entry should say. */
export async function addOnce<A extends Adding>(action: A, args: Args[A], entryId: string | undefined, get: GetState): Promise<SyncResult> {
  const result = await trySync<Adding>(action, entryId ? { ...args, id: entryId } : args);
  if (result.ok || !entryId) return result;
  // The server compared them, and it is another one.
  if ((result.error as { code?: string }).code === 'error.transaction.savedBefore') return result;
  return get().transactions.some((t) => t.entryId === entryId) ? { ok: true, entryId } : result;
}

/** Upload one receipt for an existing transaction and adopt the server state.
 *  Upload bypasses syncMutation (multipart body, not JSON); the route returns
 *  the same ProjectedState shape, so adoption goes through the same
 *  applyServerState path. Errors (size cap, mime allowlist, missing entry)
 *  are thrown for the caller to surface. */
async function uploadReceipt(transactionId: string, file: File): Promise<void> {
  const { uploadAttachment } = await import('@/lib/api-client');
  const { state, stamp, saves } = await uploadAttachment(transactionId, file, receiptId(file));
  applyServerState(state, stamp, saves);
  closeUndo();
}

/** The id a picked file gets as a receipt, the same however often it is sent. */
const receiptIds = new WeakMap<File, string>();
function receiptId(file: File): string {
  let id = receiptIds.get(file);
  if (!id) receiptIds.set(file, id = newId('att'));
  return id;
}

export const transactionActions = (set: SetState, get: GetState) => ({
  /** `opts.cleared` books it already cleared (reconcile's "add missing"). It
   *  must ride on the add itself: the returned id is the client's own, and the
   *  server mints a different one, so a follow-up setCleared(id) matched nothing. */
  addTransaction: (tx: NewTransaction, opts?: { cleared?: boolean }): { id: string; synced: Promise<SyncResult> } => {
    const { id, args } = insertTransaction(set, tx, opts);
    const synced = syncMutation('addTransaction', args);
    return { id, synced };
  },

  /** Add a transaction and then upload its receipts, in that order: the
   *  attachment API needs the entry that the server actually wrote, so the
   *  uploads wait for the create's round-trip and use its entry id. One
   *  receipt failing does not undo the entry; it is reported back instead.
   *  `entryId` is the entry's id, chosen by the caller (`newId('e')`): the same
   *  call again finishes the first one, it never adds a second entry. */
  addTransactionWithAttachments: async (
    tx: NewTransaction,
    files: File[],
    entryId?: string,
  ): Promise<AddWithAttachmentsResult> => {
    const { id, args } = insertTransaction(set, tx);
    const result = await addOnce('addTransaction', args, entryId, get);
    if (!result.ok) {
      // The state wasn't always read again, so the row shown meanwhile goes here.
      set((s) => ({ transactions: s.transactions.filter((t) => t.id !== id) }));
      return { id, created: false, error: result.error, unknown: result.unknown, uploaded: 0, failed: files.map((file) => ({ file, error: result.error })) };
    }
    if (!result.entryId) {
      const error = new Error('The server did not report the created entry');
      return { id, created: true, uploaded: 0, failed: files.map((file) => ({ file, error })) };
    }
    const { uploaded, failed } = await uploadReceipts(get, result.entryId, files);
    return { id, created: true, entryId: result.entryId, uploaded, failed };
  },

  /** Save the transaction view: all of it or nothing (lib/transaction-edit.ts).
   *  Not optimistic: the view stays open until the answer is there. */
  editTransaction: async (edit: TransactionEdit): Promise<SyncResult> => {
    // The view may show a change of this tab that is still on its way (a row just
    // confirmed). The save relies on what was shown, so that has to be there first.
    await mutationsSettled();
    return trySync('editTransaction', { ...edit });
  },

  /** Upload receipts to an entry that already exists (the retry after a partial
   *  failure). Same per-file reporting as the create flow. */
  uploadAttachments: (transactionId: string, files: File[]): Promise<{
    uploaded: number;
    failed: { file: File; error: unknown }[];
  }> => uploadReceipts(get, transactionId, files),

  /** `date` and `time` are the user's own: left out, the server takes its UTC day. */
  adjustAccountBalance: (accountId: string, targetBalance: number, { date, time, note }: { date: string; time?: string; note?: string }): Promise<SyncResult> => {
    // The server rewrites/inserts the delta + recomputes; adopt the re-projection.
    return syncMutation('adjustAccountBalance', { accountId, targetBalance, date, time, note });
  },

  /** The same for a form that stays open until it is saved, under an entry id of its
   *  own: sent again it never adjusts twice. */
  adjustBalance: (
    input: { accountId: string; targetBalance: number; date: string; time?: string; note?: string }, entryId: string,
  ): Promise<SyncResult> => addOnce('adjustAccountBalance', input, entryId, get),

  /** `count` in the answer is how many entries were changed: the server leaves the
   *  ones that can't take a single category (`recategorizableIds`, lib/activity.ts). */
  bulkRecategorize: (ids: string[], categoryId: string | null): Promise<SyncResult> => {
    if (!ids.length) return Promise.resolve({ ok: true, count: 0 });
    const idSet = new Set(ids);
    set((s) => ({
      transactions: s.transactions.map((t) => (idSet.has(t.id) ? { ...t, category: categoryId } : t)),
    }));
    return syncMutation('bulkRecategorize', { ids, categoryId });
  },

  setCleared: (transactionId: string, cleared: boolean): Promise<SyncResult> => {
    // Optimistic flip. Persist the same ISO timestamp the server would set
    // so the UI's clearedBalance line stays consistent until the projection
    // round-trip overwrites it.
    const stamp = cleared ? new Date().toISOString() : null;
    set((s) => ({
      transactions: s.transactions.map((t) =>
        t.id === transactionId ? { ...t, clearedAt: stamp } : t,
      ),
    }));
    return syncMutation('setCleared', { id: transactionId, cleared });
  },

  /** Of one ledger: everything posted, one account's rows, or the entries named. */
  markAllReviewed: (ledgerId: string, opts?: { accountId?: string; entryIds?: string[] }): Promise<SyncResult> => {
    const { accountId, entryIds } = opts ?? {};
    const named = entryIds && new Set(entryIds);
    const stamp = new Date().toISOString();
    set((s) => ({
      transactions: s.transactions.map((t) => {
        if ((t.ledgerId ?? 'personal') !== ledgerId) return t;
        if (accountId && t.account !== accountId) return t;
        if (named && !named.has(t.entryId ?? t.id)) return t;
        if (t.pending || t.reviewedAt) return t;
        return { ...t, reviewedAt: stamp };
      }),
    }));
    return syncMutation('markAllReviewed', { ledgerId, accountId, entryIds });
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

  // Every delete's answer can carry `undo`: hand it to `useUndoToast`.
  deleteTransaction: (id: string): Promise<SyncResult> => {
    set((s) => ({ transactions: s.transactions.filter((t) => t.id !== id) }));
    // As voiding and deleting several do, and iOS: the scheduled date it was posted for
    // counts as skipped, or the next load would book it again.
    return syncMutation('deleteTransactionSkippingOccurrence', { id, today: localToday() });
  },

  /** Put back what a delete took, by the token in its answer. Safe to send again. The
   *  caller tells a refusal. */
  undoDelete: (token: string): Promise<SyncResult> => trySync('undoDelete', { token }),

  /** Several at once, all or nothing; `count` in the answer is how many were still
   *  there. Not optimistic: the rows go when they are gone. Occurrences are skipped as
   *  in `cancelPending`. */
  deleteTransactions: (ids: string[]): Promise<SyncResult> =>
    syncMutation('deleteTransactions', { ids, today: localToday() }),

  // Pending items are transactions with status='pending'. Confirming flips the
  // status (flowing into reports/balances); cancelling voids the transaction.
  confirmPending: (id: string): Promise<SyncResult> => {
    set((s) => {
      const confirms = confirmedWith(s.transactions, (t) => t.id === id);
      return { transactions: s.transactions.map((t) => (confirms(t) ? { ...t, pending: false } : t)) };
    });
    return syncMutation('confirmTransaction', { id });
  },

  confirmPendingWithMatch: (
    id: string,
    resolution: { kind: 'existing'; id: string } | { kind: 'new'; name: string } | { kind: 'skip' },
  ): Promise<SyncResult> => {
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
    return syncMutation('confirmPendingWithMerchant', {
      id,
      counterpartyId: resolution.kind === 'existing' ? resolution.id : null,
      newCounterpartyName: resolution.kind === 'new' ? resolution.name : null,
    });
  },

  // Also skips the scheduled occurrence the row fulfilled, so the next load
  // doesn't generate it again.
  cancelPending: (id: string): Promise<SyncResult> => {
    set((s) => {
      const entryId = s.transactions.find((t) => t.id === id)?.entryId;
      return {
        transactions: s.transactions.filter((t) =>
          !(t.id === id || (entryId != null && t.entryId === entryId)),
        ),
      };
    });
    return syncMutation('deleteTransactionSkippingOccurrence', { id, today: localToday() });
  },

  /** Confirm one ledger's pending rows: those due by `dueAsOf` (YYYY-MM-DD), or
   *  every one without it. */
  confirmAllPending: (ledgerId: string, dueAsOf?: string): Promise<SyncResult> => {
    set((s) => {
      const confirms = confirmedWith(s.transactions, (t) => (dueAsOf
        ? isDuePending(t, ledgerId, dueAsOf)
        : !!t.pending && (t.ledgerId ?? 'personal') === ledgerId));
      return { transactions: s.transactions.map((t) => (confirms(t) ? { ...t, pending: false } : t)) };
    });
    return syncMutation('confirmAllPending', dueAsOf ? { ledgerId, dueAsOf } : { ledgerId });
  },

  /** Confirm the pending ones among these entries, in one write; `count` in the answer
   *  is how many of them it confirmed. */
  confirmEntries: (ledgerId: string, entryIds: string[]): Promise<SyncResult> => {
    const named = new Set(entryIds);
    set((s) => {
      const confirms = confirmedWith(s.transactions, (t) => (t.ledgerId ?? 'personal') === ledgerId && named.has(t.entryId ?? t.id));
      return { transactions: s.transactions.map((t) => (confirms(t) ? { ...t, pending: false } : t)) };
    });
    return syncMutation('confirmAllPending', { ledgerId, entryIds });
  },
});
