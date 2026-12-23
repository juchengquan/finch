// backend/db/domain/_app/report.types.ts — the shape of the PDF report's data.
// Free of SQL imports so the renderer (backend/report) can be tested without a DB.

/** Optional scoping for the report. The ledger defaults to the default one;
 *  the date range is inclusive and open-ended when a bound is omitted. */
export interface ReportFilter {
  ledgerId?: string;
  /** YYYY-MM-DD, inclusive. */
  from?: string;
  /** YYYY-MM-DD, inclusive. */
  to?: string;
}

export interface ReportLedger {
  id: string;
  name: string;
  /** The ledger's base currency: every amount in the report is in it. */
  currency: string;
}

/** One row of the transaction list: one entry, not one posting leg. */
export interface ReportTransaction {
  date: string;
  time: string;
  description: string;
  kind: string;
  status: string;
  /** Account legs, joined (a split purchase names several). */
  accounts: string;
  /** Non-equity category legs, joined; empty for a transfer/adjustment. */
  category: string;
  /** Net movement of the entry's account legs: negative is money out. */
  amount: number;
}

export interface ReportSummaryRow {
  /** null: money with no category, which the renderer names in its language. */
  name: string | null;
  /** Category kind (expense/income); absent for accounts. */
  kind?: string;
  /** Distinct entries that touched it. */
  entries: number;
  amount: number;
}

export interface ReportTotals {
  income: number;
  /** Positive magnitude: spends net of refunds. */
  expenses: number;
  /** Signed: adjustment and inter-ledger legs, which move the accounts but are
   *  neither income nor expense. Zero for most ledgers. */
  adjustments: number;
  /** Sum of the account legs; equals the by-account total (transfer/FX
   *  residue is reflected through the account legs, not an equity category). */
  net: number;
}

export interface TransactionsReport {
  ledger: ReportLedger;
  /** Echoed bounds, null when the report is open-ended.
   *  (A `from` after `to` is rejected before the query.) */
  from: string | null;
  to: string | null;
  generatedAt: string;
  transactions: ReportTransaction[];
  byAccount: ReportSummaryRow[];
  byCategory: ReportSummaryRow[];
  totals: ReportTotals;
}
