import type { Tx } from '@/shared/types/transactions';
import type { ScheduledTemplate } from '@/shared/types/scheduled';

import type { AccountRow } from '@/shared/types/accounts';
import type { AccountGroupRow } from '@/shared/types/accountGroups';
import type { BudgetRow } from '@/shared/types/budgets';
import type { BudgetGroupRow } from '@/shared/types/budgetGroups';
import type { CategoryRow } from '@/shared/types/categories';
import type { Counterparty } from '@/shared/types/counterparties';
import type { LedgerRow } from '@/shared/types/ledgers';
import type { ExchangeRate } from '@/shared/types/exchangeRates';
import type { Tag } from '@/shared/types/tags';
import type { Holding } from '@/shared/types/holdings';
import type { Attachment } from '../domain/attachments/types';
import type { Rule } from '@/shared/types/rules';

// A minimal async query interface so the same logic works against the in-memory
// sqlite (oo1.DB) on the server and in tests.
export type SqlBind = (string | number | null)[];
export type Row = Record<string, unknown>;
export type Exec = (sql: string, bind?: SqlBind) => Promise<Row[]>;

// The slice of app state that is persisted / projected to and from the database
// (mirrors the Zustand store).
export interface PersistState {
  transactions: Tx[];
}

// What the server projects to the client: persisted slices + reference/derived
// data the read screens need (account balances, categories, merchants).
export interface ProjectedState extends PersistState {
  /** Live ledger rows. The UI merges these with the static `data/ledgers.json`
   *  for cosmetic fields (color/tagline) the schema doesn't store. */
  ledgers: LedgerRow[];
  accounts: AccountRow[];
  accountGroups: AccountGroupRow[];
  /** Named budgets (expense limits / income targets). */
  budgets: BudgetRow[];
  budgetGroups: BudgetGroupRow[];
  categories: CategoryRow[];
  counterparties: Counterparty[];
  exchangeRates: ExchangeRate[];
  tags: Tag[];
  /** Per-position investment holdings inside investment-type accounts. */
  holdings: Holding[];
  scheduled: ScheduledTemplate[];
  /** Skipped occurrences: templateId → sorted YYYY-MM-DD dates. Lives in
   *  app_state (shared with the native app as `scheduledSkips`). */
  scheduledSkips: Record<string, string[]>;
  /** Conditional rules engine — per-ledger if-then rules consumed by
   *  applyRules() on insert. RULES_ENGINE_PLAN §2. */
  rules: Rule[];
  /** Receipt attachments — pointer rows; bytes live on the server
   *  filesystem and are reached via GET /api/attachments/:id.
   *  RECEIPT_PHOTOS_PLAN §2.1. */
  attachments: Attachment[];
  /** Ordered section ids for the mobile bottom bar. Empty = use the client default. */
  mobileTabIds: string[];
  /** Per-ledger display currency (ledgerId → currency). Missing = ledger's base. */
  displayCurrencyByLedger: Record<string, string>;
  /** Per-ledger manual budget order (ledgerId → budget ids), from app_state. */
  budgetOrderByLedger: Record<string, string[]>;
  /** Global manual ledger order, from app_state. [] = never set. */
  ledgerOrder: string[];
  /** Tracked FX currencies, from app_state. null = never set (track all). */
  trackedCurrencies: string[] | null;
  /** Backup frequency + retention. Persisted in app_state so the choice
   *  travels with the database (every .finch pack carries it). */
  backupConfig: import('../state').BackupConfigSlice;
}
