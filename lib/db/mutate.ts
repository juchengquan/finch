// lib/db/mutate.ts — the thin dispatch layer that replaces the
// 1426-line mutations.ts. Each per-domain mutations module exports a
// `handlers` map; this file merges them into one ALL map and dispatches
// by action name.
//
// Wire contract:
//   applyMutation(exec, action, args): Promise<MutationOutcome>
// The outcome carries how many locked rows a bulk action skipped (#864).

import type { Exec } from './core/repo';
import type { Args, ActionName } from './domain/_args';
import { I18nError } from '@/lib/i18n-error';
import {
  assertEntryUnlocked,
  assertLedgerDeletable,
  assertLedgerRebaseable,
  type MutationOutcome,
} from './core/locked-entries';

export type { MutationOutcome } from './core/locked-entries';

import { handlers as accountsHandlers } from './domain/accounts/mutations';
import { handlers as transactionsHandlers } from './domain/transactions/mutations';
import { handlers as budgetsHandlers } from './domain/budgets/mutations';
import { handlers as categoriesHandlers } from './domain/categories/mutations';
import { handlers as counterpartiesHandlers } from './domain/counterparties/mutations';
import { handlers as tagsHandlers } from './domain/tags/mutations';
import { handlers as rulesHandlers } from './domain/rules/mutations';
import { handlers as scheduledHandlers } from './domain/scheduled/mutations';
import { handlers as transfersHandlers } from './domain/transfers/mutations';
import { handlers as holdingsHandlers } from './domain/holdings/mutations';
import { handlers as ledgersHandlers } from './domain/ledgers/mutations';
import { handlers as accountGroupsHandlers } from './domain/accountGroups/mutations';
import { handlers as appHandlers } from './domain/_app/mutations';

const ALL = {
  ...accountsHandlers,
  ...transactionsHandlers,
  ...budgetsHandlers,
  ...categoriesHandlers,
  ...counterpartiesHandlers,
  ...tagsHandlers,
  ...rulesHandlers,
  ...scheduledHandlers,
  ...transfersHandlers,
  ...holdingsHandlers,
  ...ledgersHandlers,
  ...accountGroupsHandlers,
  ...appHandlers,
} satisfies { [K in ActionName]: (exec: Exec, args: Args[K]) => Promise<void | MutationOutcome> };

// Rows iOS wrote that the web can't change yet (core/locked-entries.ts). Each
// action here can rewrite or delete a single row's postings, accounts, date or
// amounts, or a whole ledger, so it is refused up front — before the handler
// writes anything. Bulk actions (bulkRecategorize, backfillRule) skip locked
// rows themselves instead; flag-only actions (cleared, reviewed, confirm, tags)
// are deliberately absent.
const byId = (exec: Exec, args: Record<string, unknown>) => assertEntryUnlocked(exec, String(args.id));
const LOCK_GUARDS: Partial<Record<ActionName, (exec: Exec, args: Record<string, unknown>) => Promise<void>>> = {
  updateTransaction: byId,
  deleteTransaction: byId,
  setTransactionSplits: byId,
  deleteTransactionSkippingOccurrence: byId,
  updateTransfer: byId,
  deleteTransfer: byId,
  deleteLedger: (exec, args) => assertLedgerDeletable(exec, String(args.id)),
  changeLedgerBase: (exec, args) => assertLedgerRebaseable(exec, String(args.ledgerId)),
};

export async function applyMutation(
  exec: Exec,
  action: string,
  args: Record<string, unknown>,
): Promise<MutationOutcome> {
  // Own keys only: `{"action":"constructor"}` used to find Object.prototype's
  // constructor and "succeed".
  const handler = Object.hasOwn(ALL, action) ? ALL[action as ActionName] : undefined;
  if (!handler) {
    throw new I18nError('error.unknownAction', { action }, `Unknown action "${action}"`);
  }
  const guard = LOCK_GUARDS[action as ActionName];
  if (guard) await guard(exec, args);
  const outcome = await handler(exec, args as never);
  return { skippedLocked: outcome?.skippedLocked ?? 0 };
}
