// frontend/lib/store/accounts/actions.ts — account action creators.
// Extracted from lib/store.ts:649-677 (createAccount, updateAccount,
// archiveAccount, unarchiveAccount).
//
// `NewAccountInput` is the client-side input shape (the DB-side
// `NewAccount` includes an `id` and required `ledgerId`; this type
// is the variant the UI passes before the action assigns defaults).
// `AccountPatch` is re-used from the DB types since the shapes match.

import { newId } from '../_shared/ids';
import { syncInOrder, syncMutation, type SyncResult } from '../hydrate';
import { withAccountOrder, type AccountOrderChanges } from '@/lib/order';
import type { SetState, GetState } from '../_shared/types';
import type { AccountPatch } from '@/lib/db/domain/accounts/types';

export interface NewAccountInput {
  name: string;
  type: string;
  currency?: string;
  groupId?: string | null;
  openingBalance?: number;
  color?: string | null;
  ledgerId?: string;
}

export const accountActions = (set: SetState, get: GetState) => ({
  createAccount: (input: NewAccountInput): { id: string; synced: Promise<SyncResult> } => {
    const id = newId('acct', { long: false });
    const synced = syncMutation('createAccount', {
      id,
      ledgerId: input.ledgerId ?? 'personal',
      name: input.name,
      type: input.type,
      currency: input.currency ?? 'SGD',
      groupId: input.groupId ?? null,
      openingBalance: input.openingBalance ?? 0,
      color: input.color ?? null,
    });
    return { id, synced };
  },

  updateAccount: (id: string, patch: AccountPatch): void => {
    // Optimistically patch the projected row; syncMutation re-projects from the DB.
    set((s) => ({ accounts: s.accounts.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));
    syncMutation('updateAccount', { id, patch });
  },

  /** Rewrites the account's `open-<id>` entry. `date` omitted keeps the
   *  entry's existing date (today when it never had one). */
  setOpeningBalance: (id: string, amount: number, date?: string): void => {
    syncMutation('setOpeningBalance', { id, amount, ...(date ? { date } : {}) });
  },

  archiveAccount: (id: string): void => {
    // Keep the row (flagged inactive) so old transactions can still resolve
    // its name; active lists filter on isActive.
    set((s) => ({
      accounts: s.accounts.map((a) =>
        a.id === id ? { ...a, isActive: false, archivedAt: new Date().toISOString() } : a,
      ),
    }));
    syncMutation('archiveAccount', { id });
  },

  unarchiveAccount: (id: string): void => {
    syncMutation('unarchiveAccount', { id });
  },

  /** Put accounts and their groups in another order (`accountOrderChanges`). There is no
   *  one action for it: each row that gets another place is a write, as on iOS. */
  saveAccountOrder: (changes: AccountOrderChanges): Promise<SyncResult> => {
    set((s) => {
      const { groups, accounts } = withAccountOrder(s.accountGroups, s.accounts, changes);
      return { accountGroups: groups, accounts };
    });
    return syncInOrder([
      ...changes.groups.map((args) => ({ action: 'updateAccountGroup', args })),
      ...changes.accounts.map((args) => ({ action: 'updateAccount', args })),
    ]);
  },

  /** For good, with its opening balance. Offer it only when `accountUnused`. The row
   *  stays until the server has done it, because it may refuse. */
  deleteAccount: (id: string): Promise<SyncResult> => syncMutation('deleteAccount', { id }),
});
