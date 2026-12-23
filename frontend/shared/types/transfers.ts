// lib/db/domain/transfers/types.ts — public row + input/patch shapes for the
// transfers domain. Keep this file free of SQL imports — it should be safe
// to import from any layer (UI components, route handlers, app_state)
// without pulling in the DB driver.

export interface Transfer {
  id: string; // entry id (was transfer_group_id)
  date: string;
  /** Time-of-day "HH:MM" shared by both legs; null when none was recorded. */
  time: string | null;
  amount: number; // positive magnitude sent, in `fromCurrency` (native)
  toAmount: number; // positive magnitude received, in `toCurrency` (native)
  fromCurrency: string;
  toCurrency: string;
  fromAccountId: string | null;
  toAccountId: string | null;
  fromName: string | null;
  toName: string | null;
  note: string | null;
  /** Set (always true) on one half of a transfer between two ledgers, tied by
   *  `interledger_link_id`. Each half lives in its own ledger, so this row
   *  names this ledger's account; the partner half names the other's. The web
   *  creates, edits and deletes the pair as one (#951), addressing it by either
   *  half's entry or posting id. Absent on every other transfer. */
  betweenLedgers?: true;
}

export interface TransferPatch {
  /** Sent magnitude, in the from-account's currency. */
  fromAmount?: number;
  /** Received magnitude, in the to-account's currency. Set this when the
   *  bank's actual conversion differs from the mid-rate; the effective FX
   *  rate becomes `toAmount / fromAmount`. */
  toAmount?: number;
  date?: string;
  /** Time-of-day "HH:MM" written to both legs; null clears it. */
  time?: string | null;
  note?: string | null;
}

/** A transfer between two ledgers: two complete entries, one per ledger, tied
 *  by `interledger_link_id`. Amounts are magnitudes in each account's own
 *  currency. */
export interface InterledgerTransferInput {
  fromAccountId: string;
  toAccountId: string;
  /** Sent magnitude, in the from-account's currency. */
  fromAmount: number;
  /** Received magnitude, in the to-account's currency. Absent: derived from
   *  the stored rate at `date`. */
  toAmount?: number;
  date: string;
  time?: string;
  note?: string | null;
  status?: 'pending' | 'confirmed';
  /** The outgoing half's entry id, as `AddInput.id`. */
  id?: string;
}

export interface InterledgerTransferPatch {
  /** Sent magnitude, in the outgoing account's currency. */
  fromAmount?: number;
  /** Received magnitude, in the incoming account's currency. Absent while
   *  `fromAmount` changes: follows the transfer's existing implied rate. */
  toAmount?: number;
  date?: string;
  /** Absent leaves it as it is (the native sheet sends nil for no change). */
  time?: string;
  /** Absent leaves it as it is. */
  note?: string;
}
