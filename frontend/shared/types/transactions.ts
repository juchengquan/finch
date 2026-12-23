// shared/types/transactions.ts — a transaction as the server projects it and the screens
// show it, and what the screens send to add, list or change one.

import type { TxSnapshot } from '@/shared/transaction-snapshot';
import type { TransferPatch } from '@/shared/types/transfers';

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
   *  'interledger' = one half of a transfer between two ledgers; written by
   *  both apps now, the pair edited as one (#951). */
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

/** What a form's merchant picker asks for, done in the same write as the transaction
 *  it was picked for. */
export interface PickedMerchant {
  /** Add the merchant's name to the merchants, if it isn't one yet. */
  createMerchant?: boolean;
  /** Mark this merchant verified: the person picked it. */
  verifyMerchantId?: string;
}

/** What an add says about the scheduled date it fulfils. */
export interface OccurrenceLink {
  sourceTemplateId?: string | null;
  /** Its due date; left out, the transaction's own. */
  occurrenceDate?: string | null;
  /** Check that the date is still open, as Post does. The web's form always asks for
   *  it. Without it nothing is checked: an entry may be linked to a date by hand. */
  expectOpen?: boolean;
}

export type Direction = 'all' | 'in' | 'out';

export interface ListOptions {
  ledgerId: string;
  direction?: Direction;
  query?: string;
  accountId?: string;
  categoryId?: string;
  status?: 'pending' | 'confirmed';
  from?: string; // inclusive YYYY-MM-DD
  to?: string; // inclusive YYYY-MM-DD
  /** Filter by absolute amount, magnitude in the ledger base currency. */
  minAmount?: number;
  maxAmount?: number;
  limit?: number;
  offset?: number;
}

export interface AddInput extends PickedMerchant, OccurrenceLink {
  /** The new entry's id, minted by the caller (`newId('e')`). Sending the same id
   *  again returns the entry it already made, so a retry after a lost answer
   *  never books it twice. */
  id?: string;
  ledgerId: string;
  /** Mark the new row's account leg(s) cleared — reconcile's "add a missing
   *  transaction": it is on the statement, which is why it is being added. */
  cleared?: boolean;
  /** Single-account form. Optional only because `accounts` may carry the
   *  payment sources instead; exactly one of the two must be present. */
  accountId?: string;
  /** Split tender: the same purchase paid from several accounts. Each
   *  share's `amount` is in that account's own currency and they must
   *  total `amount`. Mirrors iOS's `AddInput.AccountShare`. */
  accounts?: { accountId: string; amount: number }[];
  amount: number; // signed, native (in `currency`)
  amountBase?: number; // signed, ledger base; defaults to `amount` (same-currency)
  currency?: string; // native currency; defaults to the account's currency
  merchant: string;
  categoryId?: string | null;
  date: string;
  time?: string;
  note?: string;
  status?: 'pending' | 'confirmed';
  /** Explicit classification; defaults to income/expense by amount sign.
   *  'adjustment' is the manual balance-reconciliation kind; 'refund' is a
   *  positive row that nets against its category (see refundedTransactionId). */
  kind?: 'income' | 'expense' | 'transfer' | 'adjustment' | 'refund';
  /** For kind='refund': the original expense this refund offsets. */
  refundedTransactionId?: string | null;
  /** Optional explicit counterparty link. When provided, the wrapper
   *  forwards it to `insertTxRow`, which uses it as the FK and skips the
   *  name-based auto-resolve. The projection in `state.ts` still overwrites
   *  `merchant` with the canonical counterparty name on read. */
  counterpartyId?: string | null;
  /** Bypass the rules engine for this insert. */
  skipRules?: boolean;
  /** Tags the Add form chose for the new entry. */
  tagIds?: string[];
  /** Tags typed in the Add form: created with the entry when the ledger has none
   *  of that name. Web only. */
  newTags?: { id: string; name: string }[];
  /** The categories it is divided over, booked in the same write: at least two parts,
   *  in the transaction's own currency, that add up to `amount`. They stand in for
   *  `categoryId`. Not together with `accounts`. Web only. */
  splits?: { categoryId: string | null; amount: number; description?: string | null }[];
  /** Links this entry to the scheduled template it fulfils (posting a
   *  scheduled occurrence through the normal add-transaction flow). Optional
   *  — omitted/undefined behaves exactly as before. */
  sourceTemplateId?: string | null;
  /** The scheduled occurrence this entry fulfils (yyyy-MM-dd), when posted
   *  from a template via sourceTemplateId. Optional, no behaviour change when
   *  absent. */
  occurrenceDate?: string | null;
}

/**
 * Server-side patch shape. Mirrors the in-app `Tx` columns that are editable
 * via the edit-transaction sheet, plus three server-only fields the client
 * shape doesn't carry:
 *
 *   - `account`   — change the account FK. The OLD account is returned via
 *     `oldAccountId` so the dispatcher can recompute it (the row no longer
 *     contributes to its balance). Cross-ledger moves are rejected.
 *   - `currency`  — change the row's native currency. The form's `amount`
 *     stays as the user entered it; amount_base + exchange_rate are re-derived
 *     against the new currency at the (possibly edited) date. A `date`-only
 *     edit re-derives them too — the locked rate must always be the rate on
 *     the row's own date.
 *   - `status`    — flip pending ↔ confirmed. `confirmed_at` follows the flip
 *     (now on confirm, NULL on demote). The recompute step picks up the
 *     change in the account balance, since the balance sum is `confirmed`-only.
 */
export interface TransactionPatch {
  merchant?: Tx['merchant'];
  category?: Tx['category'];
  amount?: Tx['amount'];
  date?: Tx['date'];
  time?: Tx['time'] | null;
  note?: Tx['note'] | null;
  kind?: Tx['kind'];
  refundedTransactionId?: Tx['refundedTransactionId'] | null;
  account?: string;
  currency?: string;
  status?: 'pending' | 'confirmed';
}

/**
 * One save of the transaction view. Every part is optional and means a change:
 * what the user did not touch is not sent.
 */
export interface TransactionEdit extends PickedMerchant {
  /** The entry, or one of its postings. */
  id: string;
  /** The values the user was looking at. The save is refused, whole, when any of
   *  them is different by now. */
  expect?: Partial<TxSnapshot>;
  /** An `amount` is signed and in the transaction's own currency, or in the new
   *  account's when the account changes too. On a transfer only `status` counts. */
  patch?: TransactionPatch;
  /** A transfer's amounts, date, time and note, also between ledgers. An amount
   *  that is left out stays as it is. */
  transfer?: TransferPatch;
  /** The new split, or [] to take the split off. */
  splits?: { categoryId: string | null; amount: number; description: string | null }[];
  newTags?: { id: string; name: string }[];
  addTagIds?: string[];
  removeTagIds?: string[];
  reviewed?: boolean;
  removeAttachmentIds?: string[];
}
