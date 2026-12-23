// frontend/lib/store/transfers/actions.ts — transfer action creators.
// Extracted from lib/store.ts:876-878 (createTransfer) + lib/store.ts:1047-1057
// (updateTransfer, deleteTransfer).
//
// Transfers are special: they're pairs of transactions (the two legs of the
// transfer) bound by a `transferGroupId`. The server creates the multi-row
// shape on insert; the client just optimistically drops both legs on
// delete (sharing the group id).

import { syncMutation, type SyncResult } from '../hydrate';
import { addOnce } from '../transactions/actions';
import { localToday } from '@/shared/local-today';
import type { SetState, GetState } from '../_shared/types';
import type { TransferInput } from './state';

export const transferActions = (set: SetState, get: GetState) => ({
  // Transfers are created on the server (multi-row / relational); the server
  // response refreshes the store. (Scheduled "post" is called directly from
  // the scheduled page so it can surface account-match errors.) `entryId` is
  // chosen by the form, so sending the same transfer again never books it twice.
  createTransfer: (input: TransferInput, entryId?: string): Promise<SyncResult> =>
    addOnce('createTransfer', { ...input }, entryId, get),

  deleteTransfer: (id: string): Promise<SyncResult> => {
    // A transfer is two transactions sharing a group id; drop both optimistically.
    set((s) => ({ transactions: s.transactions.filter((t) => t.transferGroupId !== id) }));
    // A scheduled transfer isn't booked again on the next load (see deleteTransaction).
    return syncMutation('deleteTransactionSkippingOccurrence', { id, today: localToday() });
  },

  // Cross-ledger transfers: two complete entries, one per ledger, tied by a
  // shared link id. The server writes both halves and re-projects; the store
  // adopts its answer like every other relational write.
  createInterledgerTransfer: (input: TransferInput, entryId?: string): Promise<SyncResult> =>
    addOnce('createInterledgerTransfer', { ...input }, entryId, get),

  deleteInterledgerTransfer: (id: string): Promise<SyncResult> =>
    syncMutation('deleteInterledgerTransfer', { id }),
});
