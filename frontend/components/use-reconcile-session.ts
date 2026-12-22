'use client';

import { useMemo } from 'react';
import { readStored, useStored } from '@/components/use-stored';

/** What the user has typed while reconciling an account. The ticks aren't here:
 *  each one is saved in the ledger as it is made. */
export interface ReconcileSession {
  statementBalance: string;
  statementDate: string;
  /** The missing transaction being typed, and whether its form is open. */
  addOpen: boolean;
  addMerchant: string;
  addAmount: string;
  addExpense: boolean;
}

/**
 * An account's open reconcile session, or null. Kept for this tab and per account,
 * so opening another account, or any other page, and coming back finds it as it
 * was. `start` opens one, `update` changes it, `end` closes it for good.
 */
export function useReconcileSession(accountId: string) {
  const key = `finch.reconcile.${accountId}`;
  const [raw, set] = useStored('sessionStorage', key);
  const session = useMemo(() => (raw ? (JSON.parse(raw) as ReconcileSession) : null), [raw]);
  return {
    session,
    start: (statementBalance: string, statementDate: string) =>
      set(JSON.stringify({ statementBalance, statementDate, addOpen: false, addMerchant: '', addAmount: '', addExpense: true } satisfies ReconcileSession)),
    // From storage, not the last render: two changes in one event both count.
    update: (patch: Partial<ReconcileSession>) => {
      const now = readStored('sessionStorage', key);
      if (now) set(JSON.stringify({ ...JSON.parse(now), ...patch }));
    },
    end: () => set(null),
  };
}
