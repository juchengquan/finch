// frontend/lib/store/initial.ts — the initial state values. Moved from
// lib/store.ts:381-397 (the body of `create<FinanceState>()((set) => ({...}))`).
//
// The initial values are:
// - transactions: SEED_TX (from shared/data/transactions.json)
// - scheduled: SEED_SCHEDULED (from shared/data/scheduled-templates.json)
// - ledgers/accounts/categories/etc.: empty arrays (the server's
//   /api/state replaces them on first StoreHydration)
//
// Not marked `as const`: the array types stay mutable (e.g. `Tx[]`) so
// the create() call's return type matches FinanceState's mutable array
// shapes. The previous `as const` made them readonly, which broke the
// assignability check (the read-only tuple `readonly []` is not
// assignable to the mutable `LedgerRow[]`).

import transactionsData from '@/shared/data/transactions.json';
import scheduledData from '@/shared/data/scheduled-templates.json';
import type { Tx } from '@/shared/types/transactions';
import type { ScheduledTemplate } from '@/shared/types/scheduled';

const SEED_TX = transactionsData as Tx[];
const SEED_SCHEDULED = scheduledData as ScheduledTemplate[];

export const initialState = {
  transactions: SEED_TX,
  scheduled: SEED_SCHEDULED,
  scheduledSkips: {},
  ledgers: [],
  accounts: [],
  accountGroups: [],
  budgets: [],
  budgetGroups: [],
  categories: [],
  counterparties: [],
  exchangeRates: [],
  tags: [],
  holdings: [],
  rules: [],
  attachments: [],
  displayCurrencyByLedger: {},
  budgetOrderByLedger: {},
  ledgerOrder: [],
  trackedCurrencies: null,
  backupConfig: { frequencyMs: 60 * 60 * 1000, retention: 14 },
};
