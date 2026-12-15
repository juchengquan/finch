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
  /** Set (always true) on one half of a transfer between two ledgers, which
   *  only iOS writes (#904). The other ledger's side has no account id here;
   *  its name is the one iOS stamped on the half ("Family · Joint"). The web
   *  shows the row but can't change it (#864). Absent on every other transfer. */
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
