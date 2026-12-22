// An account's open reconcile session: what the user has typed so far, kept for the
// tab so it survives opening another account. components/use-reconcile-session.ts is
// the hook; this is when a session starts, changes and ends.
//
// A session leads to a booked adjustment, so it must never bring back a figure from
// another time. It holds only what the user typed. Everything else, the prefilled
// balance and date and the difference, is worked out from the ledger when shown.

import { readStored, storedKeys, writeStored } from '@/lib/stored';

export interface ReconcileSession {
  /** Absent until the user edits it: the statement then stands at the account's
   *  balance, whatever that is now. */
  statementBalance?: string;
  /** Absent until the user edits it: today. */
  statementDate?: string;
  /** The missing transaction being typed, and whether its form is open. */
  addOpen?: boolean;
  addMerchant?: string;
  addAmount?: string;
  addExpense?: boolean;
}

interface StoredSession extends ReconcileSession {
  /** Which copy of the ledger it was started on (LEDGER_COPY_KEY). */
  copy: string | null;
  /** Started on an account that was archived already. */
  archived: boolean;
}

const PREFIX = 'finch.reconcile.';

/** Changes, on the whole device, when a backup, an import or a reset replaces the
 *  ledger. A session belongs to one copy: the ids come back in the next, but not
 *  the same account. So this ends the sessions of every tab, also a sleeping one. */
export const LEDGER_COPY_KEY = 'finch.ledgerCopy';

export const sessionKey = (accountId: string) => PREFIX + accountId;

/** The session in a stored value, or null when it is over. */
export function parseSession(raw: string | null, copy: string | null): ReconcileSession | null {
  if (!raw) return null;
  try {
    const session = JSON.parse(raw) as StoredSession;
    return session.copy === copy ? session : null;
  } catch {
    return null;
  }
}

export function startSession(account: { id: string; isActive: boolean }): void {
  const session: StoredSession = { copy: readStored('localStorage', LEDGER_COPY_KEY), archived: account.isActive === false };
  writeStored('sessionStorage', sessionKey(account.id), JSON.stringify(session));
}

/** Add what the user typed. */
export function updateSession(accountId: string, typed: ReconcileSession): void {
  // From storage, not a rendered copy, so two changes in one event both count.
  const raw = readStored('sessionStorage', sessionKey(accountId));
  if (parseSession(raw, readStored('localStorage', LEDGER_COPY_KEY))) {
    writeStored('sessionStorage', sessionKey(accountId), JSON.stringify({ ...JSON.parse(raw!), ...typed }));
  }
}

export function endSession(accountId: string): void {
  writeStored('sessionStorage', sessionKey(accountId), null);
}

/** The ledger was replaced: every session is over. */
export function endAllSessions(): void {
  // Any value that wasn't there before. (`crypto.randomUUID` needs https.)
  writeStored('localStorage', LEDGER_COPY_KEY, `${Date.now()}-${Math.random()}`);
}

/** End the sessions of accounts that are gone, or were archived since. `accounts`
 *  must be the server's answer: the store is empty or the seed before that. */
export function endStaleSessions(accounts: readonly { id: string; isActive: boolean }[]): void {
  if (typeof window === 'undefined') return;
  for (const key of storedKeys('sessionStorage', PREFIX)) {
    const account = accounts.find((a) => sessionKey(a.id) === key);
    let archived = false;
    try {
      archived = (JSON.parse(readStored('sessionStorage', key)!) as StoredSession).archived;
    } catch {
      /* not a session: treated as one started on an active account */
    }
    if (!account || (account.isActive === false && !archived)) writeStored('sessionStorage', key, null);
  }
}
