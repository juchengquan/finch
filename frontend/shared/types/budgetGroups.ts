// shared/types/budgetGroups.ts — a budget group as the server projects it, and the inputs that make or
// change one.

export interface BudgetGroupRow {
  id: string;
  ledgerId: string;
  name: string;
  /** Optional accent color (hex), shared with the iOS engine; null = none. */
  color: string | null;
  sortOrder: number;
}

export interface NewBudgetGroup {
  id: string;
  ledgerId: string;
  name: string;
  color?: string | null;
}

export interface BudgetGroupPatch {
  name?: string;
  /** Set to a hex string, or null to clear. */
  color?: string | null;
  /** Position among the ledger's budget groups — written by drag-to-reorder. */
  sortOrder?: number;
}
