// lib/db/domain/_args.ts — the central per-action Args map.
//
// This is the wire contract for /api/mutate: each action name has a typed
// args shape. The dispatcher in lib/db/mutate.ts (PR 4) and the route handler
// in app/api/mutate/route.ts both consume this type.
//
// Sourced from shared/types, each domain's types.ts and the mutation cases in
// lib/db/mutations.ts. The mapping is a one-to-one mirror of those cases; any
// drift surfaces as a tsc error when the dispatcher is added in PR 4.

import type { AddInput, TransactionEdit, TransactionPatch } from '@/shared/types/transactions';
import type { AccountPatch, NewAccount } from '@/shared/types/accounts';
import type { AccountGroupPatch, NewAccountGroup } from '@/shared/types/accountGroups';
import type { AccountOrderChanges } from '@/shared/order';
import type {
  BudgetCyclePatch,
  BudgetPatch,
} from '@/shared/types/budgets';
import type { BudgetGroupPatch } from '@/shared/types/budgetGroups';
import type { CategoryPatch } from '@/shared/types/categories';
import type {
  CounterpartyPatch,
  NewCounterparty,
} from '@/shared/types/counterparties';
import type { HoldingPatch, NewHolding } from '@/shared/types/holdings';
import type { LedgerPatch, NewLedgerInput } from '@/shared/types/ledgers';
import type { RulePatchInput } from './rules/types';
import type { ScheduledPatch } from './scheduled/types';
import type { TagPatch } from '@/shared/types/tags';
import type { InterledgerTransferInput, InterledgerTransferPatch, TransferPatch } from '@/shared/types/transfers';
import type { Action, Condition } from '@/shared/types/rules';

export type Args = {
  // --- transactions (13) ---
  addTransaction: AddInput;
  adjustAccountBalance: {
    accountId: string;
    targetBalance: number;
    date?: string;
    time?: string;
    note?: string;
    source?: 'reconcile' | 'manual';
    /** As `AddInput.id`. */
    id?: string;
  };
  updateTransaction: { id: string; patch: TransactionPatch };
  /** One save of the transaction view: all of it, or nothing (#1038). */
  editTransaction: TransactionEdit;
  setCleared: { id: string; cleared: boolean };
  setReviewed: { id: string; reviewed: boolean };
  /** `entryIds` narrows it to those entries: the ones a filter shows. */
  markAllReviewed: { ledgerId?: string; accountId?: string; entryIds?: string[] };
  reconcileAccount: {
    accountId: string;
    statementBalance: number;
    statementDate?: string;
    statementTime?: string | null;
    postAdjustment?: boolean;
    /** The gap the user saw, 0 when there was none. With it, nothing is saved when
     *  the gap is another by now, whether or not an adjustment is asked for. */
    expectedAdjustment?: number;
  };
  bulkRecategorize: { ids: string[]; categoryId: string | null };
  deleteTransaction: { id: string };
  /** Put back what a delete took. `token` came with its answer (MutationOutcome.undo);
   *  only the last delete's counts, and only while nothing else has changed. */
  undoDelete: { token: string };
  removeAttachment: { id: string };
  confirmTransaction: { id: string };
  confirmPendingWithMerchant: {
    id: string;
    counterpartyId?: string | null;
    newCounterpartyName?: string | null;
  };
  setTransactionTags: { id: string; tagIds: string[] };
  setTransactionSplits: {
    id: string;
    splits: { categoryId: string | null; amount: number; description: string | null }[];
  };

  // --- counterparties (7) ---
  /** `dueAsOf` (YYYY-MM-DD) limits it to rows dated on or before that day, and
   *  `entryIds` to those entries; without them every pending row is confirmed, as
   *  on iOS. */
  confirmAllPending: { ledgerId?: string; dueAsOf?: string; entryIds?: string[] };
  createCounterparty: NewCounterparty;
  updateCounterparty: { id: string; patch: CounterpartyPatch };
  deleteCounterparty: { id: string };
  verifyCounterparty: { id: string };
  unverifyCounterparty: { id: string };
  mergeCounterparty: { sourceId: string; targetId: string };
  mergeCounterparties: { sourceIds: string[]; targetId: string };

  // --- accounts (6) ---
  createAccount: NewAccount;
  updateAccount: { id: string; patch: AccountPatch };
  setOpeningBalance: { id: string; amount: number; date?: string };
  archiveAccount: { id: string };
  unarchiveAccount: { id: string };
  deleteAccount: { id: string };

  // --- account groups (4) ---
  createAccountGroup: NewAccountGroup;
  updateAccountGroup: { id: string; patch: AccountGroupPatch };
  setAccountOrder: AccountOrderChanges;
  deleteAccountGroup: { id: string };

  // --- budgets (5) ---
  createBudget: {
    id?: string;
    ledgerId?: string;
    groupId?: string | null;
    name: string;
    type?: 'expense' | 'income';
    amount: number;
    saved?: number;
    frequency?: string;
    startDate?: string;
    startTime?: string | null;
    endDate?: string | null;
    endTime?: string | null;
    isRecurring?: number;
    rollover?: number | boolean;
    rolloverLimit?: number | null;
    accountIds?: string[];
    categoryIds?: string[];
    tagIds?: string[];
    counterpartyIds?: string[];
    warningPct?: number;
    notes?: string | null;
    icon?: string | null;
    color?: string | null;
  };
  updateBudget: { id: string; patch: BudgetPatch };
  updateBudgetCycle: { id: string; patch: BudgetCyclePatch };
  clearPendingAmount: { id: string };
  removeBudget: { id: string };

  // --- budget groups (3) ---
  createBudgetGroup: { id?: string; ledgerId?: string; name: string; color?: string | null };
  updateBudgetGroup: { id: string; patch: BudgetGroupPatch };
  deleteBudgetGroup: { id: string };

  // --- categories (7) ---
  createCategory: {
    name: string;
    ledgerId?: string;
    type?: string;
    icon?: string | null;
    color?: string | null;
    parentId?: string | null;
  };
  updateCategory: { id: string; patch: CategoryPatch };
  deleteCategory: { id: string };
  mergeCategory: { sourceId: string; targetId: string };
  mergeCategories: { sourceIds: string[]; targetId: string };
  setCategoryOrder: {
    moves: { id: string; parentId: string | null; sortOrder: number }[];
  };
  copyCategories: { fromLedgerId: string; toLedgerId: string; ids?: string[] };

  // --- tags (6) ---
  createTag: { id?: string; ledgerId?: string; name: string; color?: string | null };
  updateTag: { id: string; patch: TagPatch };
  deleteTag: { id: string };
  mergeTag: { sourceId: string; targetId: string };
  mergeTags: { sourceIds: string[]; targetId: string };
  copyTags: { fromLedgerId: string; toLedgerId: string; ids?: string[] };

  // --- rules (4) ---
  createRule: {
    id?: string;
    ledgerId?: string;
    name?: string | null;
    priority?: number;
    condition: Condition;
    actions: Action[];
    isActive?: boolean;
    runOnEdit?: boolean;
  };
  updateRule: { id: string; patch: RulePatchInput };
  deleteRule: { id: string };
  backfillRule: { id: string };

  // --- scheduled (7) ---
  createScheduled: {
    id?: string;
    ledgerId?: string;
    name: string;
    description?: string | null;
    type?: string;
    amount?: number | string | null;
    frequency?: string;
    dayOfMonth?: number;
    weekDay?: number | null;
    accountId: string;
    fromAccountId?: string;
    autoPost?: boolean;
    color?: string | null;
    category?: string | null;
    startDate?: string;
    startTime?: string | null;
    endDate?: string | null;
    maxExecutions?: number | null;
    installmentTotal?: number | string | null;
  };
  updateScheduled: { id: string; patch: ScheduledPatch };
  deleteScheduled: { id: string };
  addScheduledSplit: { templateId: string; accountId: string; pct: number };
  removeScheduledSplit: { templateId: string; index: number };
  updateScheduledSplit: { templateId: string; index: number; pct: number };
  /** `expectOpen`: refuse a date that isn't the item's any more, or that is skipped. The
   *  page sends it; without it a skipped date is posted, as the native engine does. */
  postScheduled: { templateId: string; date?: string; time?: string; occurrenceDate?: string; expectOpen?: boolean };
  skipScheduledOccurrence: { templateId: string; date: string };
  unskipScheduledOccurrence: { templateId: string; date: string };
  generateDueScheduled: { today?: string; time?: string };
  deleteTransactionSkippingOccurrence: { id: string; today: string };
  /** The same for several: all of them or, when one is refused, none. */
  deleteTransactions: { ids: string[]; today: string };

  // --- transfers (3) ---
  createTransfer: {
    fromAccountId: string;
    toAccountId: string;
    fromAmount: number;
    toAmount?: number;
    date: string;
    time?: string;
    note?: string | null;
    /** Confirmed when left out. */
    status?: 'pending' | 'confirmed';
    sourceTemplateId?: string;
    occurrenceDate?: string;
    /** As `AddInput.expectOpen`. */
    expectOpen?: boolean;
    /** As `AddInput.id`. */
    id?: string;
  };
  updateTransfer: { id: string; patch: TransferPatch };
  deleteTransfer: { id: string };
  createInterledgerTransfer: InterledgerTransferInput;
  updateInterledgerTransfer: { id: string; patch: InterledgerTransferPatch };
  deleteInterledgerTransfer: { id: string };

  // --- holdings (4) ---
  createHolding: NewHolding;
  updateHolding: { id: string; patch: HoldingPatch };
  setHoldingPrice: { id: string; price: number | null; date?: string | null };
  deleteHolding: { id: string };

  // --- ledgers (5) ---
  createLedger: NewLedgerInput;
  updateLedger: {
    id: string;
    patch: LedgerPatch;
  };
  setDefaultLedger: { id: string };
  deleteLedger: { id: string };
  changeLedgerBase: { ledgerId: string; newBase: string };

  // --- system (2) ---
  setExchangeRate: { date: string; currency: string; rate: number; source?: string };
  deleteExchangeRate: { date: string; currency: string };

  // --- app_state (8) ---
  setMobileTabIds: { ids: string[] };
  setDisplayCurrency: { ledgerId: string; currency: string };
  setBudgetOrder: { ledgerId: string; budgetIds: string[] };
  setLedgerOrder: { ledgerIds: string[] };
  setTrackedCurrencies: { codes: string[] };
  setBackupFrequency: { frequencyMs: number };
  setBackupRetention: { retention: number };
  reset: Record<string, never>;
};

export type ActionName = keyof Args;

/** Helper: the args for a specific action. Use this in the dispatcher
 *  (PR 4) to constrain the per-case switch. */
export type ArgsFor<A extends ActionName> = Args[A];
