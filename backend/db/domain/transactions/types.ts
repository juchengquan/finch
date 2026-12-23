// backend/db/domain/transactions/types.ts — the row insertTxRow writes. Server only: what the
// screens use too is in shared/types/transactions.ts. Keep this file free of SQL imports.

export interface NewTxRow {
  ledgerId: string;
  accountId: string;
  date: string;
  time?: string | null;
  /** Signed native amount in `currency` (the account's currency). */
  amount: number;
  description: string;
  kind: 'income' | 'expense' | 'transfer' | 'adjustment' | 'refund';
  /** Optional: omit to default to the account's own currency. */
  currency?: string;
  categoryId?: string | null;
  status?: 'pending' | 'confirmed';
  transferGroupId?: string | null;
  refundedTransactionId?: string | null;
  sourceTemplateId?: string | null;
  notes?: string | null;
  /** Pre-resolved (amount_base, rate) when the caller already has them
   *  (seed already converted the whole batch; recompute paths supply
   *  their own). Default: convert on the fly via `convertToBase`. */
  amountBase?: number;
  exchangeRate?: number;
  /** Pre-resolved counterparty id. Pass `null` to skip the lookup with a
   *  known-empty result; omit (undefined) to run the resolver. */
  counterpartyId?: string | null;
  /** Override the generated id (seed uses fixed ids). */
  id?: string;
  /** Override created/updated/confirmed timestamps (seed uses SEED_TS). */
  timestamp?: string;
  /** Bypass the rules engine for this insert. Used by seed (rules don't exist
   *  during seeding) and as an escape hatch for rule-generated rows that must
   *  not re-trigger rules (the infinite-loop guard). Default false. */
  skipRules?: boolean;
}
