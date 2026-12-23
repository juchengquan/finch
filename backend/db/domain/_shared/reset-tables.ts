// backend/db/domain/_shared/reset-tables.ts — the list of tables the 'reset'
// mutation truncates, and the resetDb function. Order matters (children
// before parents) because foreign keys are RESTRICT.
import { seedReference, insertTransactions, seedTransactionTags } from '../../core/seed';
import transactionsData from '@/shared/data/transactions.json';
import type { Tx } from '@/shared/types/transactions';
import type { Exec } from '../../core/repo';
import { deferAttachmentCleanup } from './attachment-cleanup';

const RESET_TABLES = [
  'holdings',
  'entry_attachments',
  'entry_tags',
  'postings',
  'entries',
  'scheduled_splits',
  'scheduled_templates',
  'tags',
  'budgets',
  'budget_groups',
  'counterparties',
  'categories',
  'accounts',
  'account_groups',
  'exchange_rates',
  'rules',
  'ledgers',
  'app_state',
];

export async function resetDb(exec: Exec): Promise<void> {
  // Sealed entries refuse posting deletes (tr_post_sealed_delete); unseal
  // first, then clear the tables children-before-parents.
  await exec('UPDATE entries SET sealed = 0 WHERE sealed = 1');
  const relPaths = (await exec('SELECT rel_path FROM entry_attachments')).map((r) => String(r.rel_path));
  for (const t of RESET_TABLES) await exec(`DELETE FROM ${t}`);
  await seedReference(exec);
  await insertTransactions(exec, transactionsData as Tx[]);
  await seedTransactionTags(exec);
  // The receipt files the rows pointed at go once the reset is committed.
  deferAttachmentCleanup(exec, relPaths);
}
