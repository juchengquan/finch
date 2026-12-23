// lib/db/domain/accounts/types.ts — public row + input/patch shapes for the
// accounts domain. Keep this file free of SQL imports — it should be safe to
// import from any layer (UI components, route handlers, app_state) without
// pulling in the DB driver.

export interface AccountRow {
  id: string;
  ledgerId: string;
  name: string;
  type: string;
  currency: string;
  balance: number;
  /** Opening balance in the account's native currency. The starting point that
   *  `recomputeAccount` walks forward through confirmed rows to land at
   *  `current_balance`; same anchor the reconcile selector uses. */
  openingBalance: number;
  /** Ledger-base value of the opening balance, locked at account creation. The
   *  cost-basis half of the unrealized-FX calculation: cost basis =
   *  openingBalanceBase + Σ amount_base of confirmed transactions. */
  openingBalanceBase: number;
  groupId: string | null;
  groupName: string | null;
  includeInNetWorth: number; // 0/1; defaulted from `type` at create, flippable per account
  isActive: boolean; // mirrors accounts.is_active (1 = active, 0 = archived)
  color: string | null;
  sortOrder: number;
  /** Date of the last successful reconcile-to-statement (`YYYY-MM-DD`), or null
   *  when the account has never been reconciled. */
  lastReconciledAt: string | null;
  /** Statement balance the user matched at that date, in the account's native
   *  currency. Paired with `lastReconciledAt`. */
  lastReconciledBalance: number | null;
  /** ISO 8601 UTC stamp set by `archiveAccount` when the row was soft-deleted,
   *  `null` while the account is active. Powers the "Archived <date>" subtitle
   *  on the ghost-row variant in the Accounts list. */
  archivedAt: string | null;
  /** Set (always true) on an archived account that still has holdings. They are left out
   *  of the state with it, so nothing else says that it can't be deleted. */
  archivedHoldings?: true;
  /** The details below are described on AccountPatch. The server always sends them;
   *  null is "not set". */
  notes?: string | null;
  institution?: string | null;
  accountLast4?: string | null;
  statementDay?: number | null;
  dueDay?: number | null;
  creditLimit?: number | null;
}

// `currency` is intentionally not editable — it's fixed at account creation
// (changing it would re-interpret stored native amounts / locked amount_base).
export interface AccountPatch {
  name?: string;
  type?: string;
  color?: string | null;
  groupId?: string | null;
  /** Per-account net-worth flag. Defaulted from `type` on create; flippable. */
  includeInNetWorth?: number;
  /** Position within its group — written by drag-to-reorder. */
  sortOrder?: number;
  /** Curated icon name; null clears it and falls back to the type's icon. */
  icon?: string | null;
  notes?: string | null;
  /** Credit-card cycle days, 1-31; null clears. Meaningful only on credit_card. */
  statementDay?: number | null;
  dueDay?: number | null;
  /** Account-currency limit; null = unknown, which is not 0. */
  creditLimit?: number | null;
  /** Descriptive only — nothing matches on these. */
  institution?: string | null;
  /** Last four digits as TEXT: "0042" must not become 42. */
  accountLast4?: string | null;
}

export interface NewAccount {
  id: string;
  ledgerId: string;
  name: string;
  type: string;
  currency: string;
  groupId: string | null;
  openingBalance: number;
  /** Date the opening figure applies FROM; defaults to today when absent. */
  openingDate?: string | null;
  color: string | null;
  /** 0/1; it counts when absent. */
  includeInNetWorth?: number;
  icon?: string | null;
  notes?: string | null;
  statementDay?: number | null;
  dueDay?: number | null;
  creditLimit?: number | null;
  institution?: string | null;
  accountLast4?: string | null;
}
