// frontend/lib/store/transactions/state.ts — transactions-domain slice of
// the initial state. Pure data; the action creators (added in Task 4)
// live in transactions/actions.ts. `attachments` is part of the
// transactions slice (they're projected off transactions, not their own
// domain). The `scheduled` array lives in scheduled/state.ts; `transfers`
// don't own a state slice (they're two transaction rows sharing a
// `transferGroupId`).
//
// Also owns the data-type definitions (Tx, TxSplit, TxSplitInput) that
// were previously declared in lib/store.ts:11-68. They live here (the
// transactions domain's state file) because every consumer of these types
// is the transactions domain or its consumers. Re-exported from
// lib/store/index.ts so the existing `import type { Tx } from '@/lib/store'`
// paths keep working during the migration.

import type { Attachment } from '@/lib/db/domain/attachments/types';

export interface Tx {
  id: string;
  merchant: string;
  category: string | null;
  amount: number;
  /** Currency the expense was entered in. Omitted/equal to the ledger base for same-currency entries. */
  currency?: string;
  /** Signed amount in `currency`; `amount` is always the ledger-base figure that drives balances. */
  nativeAmount?: number;
  /** Signed amount in the ACCOUNT's currency (`postings.amount`): what this leg moved
   *  the account's balance by. `nativeAmount` is what was typed, possibly in another
   *  currency. Per leg, so `byPurchase` clears it when it merges rows. */
  accountAmount?: number;
  account: string;
  date: string;
  time?: string;
  note?: string;
  pending?: boolean;
  /** Which kind of pending: 'upcoming' (dated after today) or 'due'; null when
   *  confirmed. A cache of a date rule (see entries.pending_kind) — the web UI does
   *  not group by it yet, but it travels in packs so the projection
   *  carries it rather than dropping a value iOS wrote. */
  pendingKind?: string | null;
  /** Classification. Optional only for the pre-hydration seed; the DB always sets
   *  it. 'adjustment' = manual balance reconciliation (excluded from spend/flow).
   *  'interledger' = one half of a transfer between two ledgers; only iOS writes
   *  it, and the web shows it but can't change it (#864, #885). */
  kind?: 'income' | 'expense' | 'transfer' | 'adjustment' | 'refund' | 'interledger';
  ledgerId?: string;
  transferGroupId?: string;
  /** Number of account legs on this Tx's entry (>= 1). A split purchase has
   *  several — enrichLegTxs already computes this to derive transferGroupId;
   *  exposed so callers (e.g. the delete-confirmation dialog) don't have to
   *  re-query it. */
  accountLegCount?: number;
  /** The `entries.id` this posting belongs to — stamped on EVERY row, so
   *  grouping by it always reconstructs the purchase. `Tx.id` is the POSTING
   *  id, so a purchase paid from several accounts is several rows, and anything
   *  counting rows counts it more than once. Optional only because fixtures
   *  written before this field existed decode without it. */
  entryId?: string;
  /** Ties this row to the other transactions of one grid purchase: a purchase
   *  split by card AND by category, stored by iOS as one entry per card
   *  (`entries.group_id`). Absent for everything else, and on files without the
   *  column. `purchaseKey` groups by it first. */
  groupId?: string;
  /** Ties the two halves of one transfer between ledgers
   *  (`entries.interledger_link_id`): set on `kind = 'interledger'` rows, one
   *  half per ledger. Absent for everything else. Not on iOS's `Tx`: iOS reads
   *  the partner from the DB when it needs it. */
  interledgerLinkId?: string;
  /** The scheduled template this row was auto-generated from (if any). */
  sourceTemplateId?: string;
  /** The scheduled occurrence this row fulfils (`entries.occurrence_date`).
   *  Undefined on rows written before this column existed, and on any entry
   *  not linked to a schedule — callers resolving `sourceTemplateId|date`
   *  keys must fall back to `date` in that case, so no backfill is required. */
  occurrenceDate?: string;
  /** For `kind='refund'` rows: the original expense this refund offsets. */
  refundedTransactionId?: string;
  /** Set when the description matches a row in `counterparties`. Resolved
   *  server-side at insert/update; `projectState` then overrides `merchant`
   *  with the canonical catalog name so renames follow history. */
  counterpartyId?: string;
  tags?: string[];
  /** Ad-hoc category splits. When present, these override `category` /
   * `amount` for category aggregations (categorySpend / budgets / etc.). */
  splits?: TxSplit[];
  /** Reconcile-to-statement clearing flag (RECONCILE_PLAN §2.1). Timestamp set
   *  when the user ticks this row off against a real statement; absent =
   *  uncleared. Independent of `pending` — a confirmed row can still be
   *  uncleared (logged but not yet seen on a statement). */
  clearedAt?: string | null;
  /** Rules-engine provenance (RULES_ENGINE_PLAN §2.2). Ids of the rules that
   *  touched this row. Drives the "why is this Groceries?" detail view and the
   *  engine's loop guard (rows it generated are skipped). */
  appliedRuleIds?: string[];
  /** Review triage flag (INSPIRATION_IDEAS §5.1). Timestamp when the user
   *  marked the row reviewed; absent/null = needs review. */
  reviewedAt?: string | null;
}

export interface TxSplit {
  id: string;
  categoryId: string | null;
  amount: number;       // signed, in the tx's native currency
  amountBase: number;   // signed, in the ledger's base currency
  description: string | null;
}

export interface TxSplitInput {
  categoryId: string | null;
  amount: number;
  description?: string | null;
}

export const transactionsInitial = {
  transactions: [] as Tx[],
  attachments: [] as Attachment[],
} as const;
