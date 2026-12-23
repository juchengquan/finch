// DB-backed account interactions: listing with group + balance, the balance
// curve from snapshots, net worth, and editing account details.

import type { Exec } from '../core/repo';
import { recomputeAccountFromPostings, postOpening, deleteEntry, resolveEntryRef } from '../core/entries';
import { conditionNamesAccount } from '@/lib/account-unused';
import { I18nError } from '@/lib/i18n-error';
import { listBudgets } from './budgets';
import { listRules } from './rules';
import { ACCOUNT_ERROR_CODES } from '@/lib/db/domain/accounts/errors';
import type { AccountRow, AccountPatch, NewAccount } from '@/lib/db/domain/accounts/types';
// convertToBase removed — opening_balance derivation now uses postOpening (entries layer)

/**
 * Recompute an account's current_balance from confirmed postings.
 * Delegates to recomputeAccountFromPostings (DOUBLE_ENTRY_PLAN §3.2).
 * Keep this export — many call sites reference it; only the body changes.
 */
export async function recomputeAccount(exec: Exec, accountId: string): Promise<void> {
  // One-line delegate to the entries-layer chokepoint (postings is the source
  // of truth; opening entry is included in the sum — no separate seed term).
  await recomputeAccountFromPostings(exec, accountId);
}

/** Recompute the account that the given entry/posting ref belongs to (if any).
 *  Resolves via resolveEntryRef so callers updated in B3b still work by
 *  passing either a posting id or an entry id. */
export async function recomputeForTransaction(exec: Exec, txnId: string): Promise<void> {
  const ref = await resolveEntryRef(exec, txnId);
  if (ref?.accountId) await recomputeAccount(exec, ref.accountId);
}

// What both lists read. The opening balance comes from the opening entry's account leg
// (id-agnostic), which avoids a redundant column; postOpening is the write path.
const SELECT_ACCOUNTS = `
     SELECT a.id, a.ledger_id AS ledgerId, a.name, a.type, a.currency, a.current_balance AS balance,
            COALESCE(op.amount, 0) AS openingBalance,
            COALESCE(op.amount_base, 0) AS openingBalanceBase,
            a.group_id AS groupId, g.name AS groupName, a.color,
            a.sort_order AS sortOrder, a.include_in_net_worth AS inw,
            a.is_active AS isActive,
            a.last_reconciled_at AS lastReconciledAt,
            a.last_reconciled_balance AS lastReconciledBalance,
            a.archived_at AS archivedAt,
            a.notes, a.institution, a.account_last4 AS accountLast4,
            a.statement_day AS statementDay, a.due_day AS dueDay, a.credit_limit AS creditLimit,
            a.is_active = 0 AND EXISTS (SELECT 1 FROM holdings h WHERE h.account_id = a.id) AS archivedHoldings
       FROM accounts a
       LEFT JOIN account_groups g ON a.group_id = g.id
       LEFT JOIN postings op ON op.entry_id = 'open-' || a.id AND op.account_id = a.id`;

const text = (v: unknown): string | null => (v == null ? null : String(v));
const number = (v: unknown): number | null => (v == null ? null : Number(v));

const accountRow = (r: Record<string, unknown>): AccountRow => ({
  id: String(r.id),
  ledgerId: String(r.ledgerId),
  name: String(r.name),
  type: String(r.type),
  currency: String(r.currency),
  balance: Number(r.balance),
  openingBalance: Number(r.openingBalance ?? 0),
  openingBalanceBase: Number(r.openingBalanceBase ?? 0),
  groupId: text(r.groupId),
  groupName: text(r.groupName),
  includeInNetWorth: Number(r.inw),
  isActive: Number(r.isActive ?? 0) !== 0,
  color: text(r.color),
  sortOrder: Number(r.sortOrder ?? 0),
  lastReconciledAt: text(r.lastReconciledAt),
  lastReconciledBalance: number(r.lastReconciledBalance),
  archivedAt: text(r.archivedAt),
  notes: text(r.notes),
  institution: text(r.institution),
  accountLast4: text(r.accountLast4),
  statementDay: number(r.statementDay),
  dueDay: number(r.dueDay),
  creditLimit: number(r.creditLimit),
  ...(Number(r.archivedHoldings) ? { archivedHoldings: true as const } : {}),
});

/** List accounts; pass a ledgerId to scope, or omit for all ledgers.
 *  Archived rows are excluded unless `includeArchived` is set (the projection
 *  asks for them so old transactions can still name their account). */
export async function listAccounts(
  exec: Exec,
  ledgerId?: string,
  opts: { includeArchived?: boolean } = {},
): Promise<AccountRow[]> {
  const clauses: string[] = [];
  if (ledgerId) clauses.push('a.ledger_id = ?');
  if (!opts.includeArchived) clauses.push('a.is_active = 1');
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await exec(`${SELECT_ACCOUNTS} ${where} ORDER BY g.sort_order, a.sort_order, a.name`, ledgerId ? [ledgerId] : []);
  return rows.map(accountRow);
}

/** List archived (is_active=0) accounts; pass a ledgerId to scope, or omit for
 *  all ledgers. Ordered by archived_at DESC (most recent first). */
export async function listArchivedAccounts(exec: Exec, ledgerId?: string): Promise<AccountRow[]> {
  const where = ledgerId ? 'WHERE a.ledger_id = ? AND a.is_active = 0' : 'WHERE a.is_active = 0';
  const rows = await exec(`${SELECT_ACCOUNTS} ${where} ORDER BY a.archived_at DESC`, ledgerId ? [ledgerId] : []);
  return rows.map(accountRow);
}

/** Net worth = sum of balances for accounts that count (assets minus liabilities). */
export async function netWorth(exec: Exec, ledgerId: string): Promise<number> {
  const rows = await exec(
    `SELECT COALESCE(SUM(current_balance), 0) AS total
       FROM accounts
      WHERE ledger_id = ? AND is_active = 1 AND include_in_net_worth = 1`,
    [ledgerId],
  );
  return Number(rows[0]?.total ?? 0);
}

// `currency` is deliberately not patchable — it's fixed at account creation
  // (see AccountPatch in lib/db/domain/accounts/types). Any stray key without a column mapping is
// skipped below.
const PATCH_COLUMNS: Record<keyof AccountPatch, string> = {
  name: 'name',
  type: 'type',
  color: 'color',
  groupId: 'group_id',
  includeInNetWorth: 'include_in_net_worth',
  sortOrder: 'sort_order',
  icon: 'icon',
  notes: 'notes',
  statementDay: 'statement_day',
  dueDay: 'due_day',
  creditLimit: 'credit_limit',
  institution: 'institution',
  accountLast4: 'account_last4',
};

/** Update an account's editable fields on the real table (replaces the old shim). */
export async function updateAccount(exec: Exec, id: string, patch: AccountPatch): Promise<void> {
  const sets: string[] = [];
  const bind: (string | number | null)[] = [];
  for (const key of Object.keys(patch) as (keyof AccountPatch)[]) {
    const value = patch[key];
    if (value === undefined || !Object.hasOwn(PATCH_COLUMNS, key)) continue; // skip undefined + non-patchable keys (e.g. currency)
    const col = PATCH_COLUMNS[key];
    sets.push(`${col} = ?`);
    bind.push(value ?? null);
  }
  if (!sets.length) return;
  sets.push("updated_at = datetime('now')");
  bind.push(id);
  await exec(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`, bind);
}

/** Insert a new account; current_balance starts at 0.
 *  Sort_order is appended after the existing rows in the same group (or
 *  ungrouped bucket) so new accounts land at the bottom of the list.
 *
 *  When openingBalance ≠ 0, a postOpening entry (pre-cleared, dated today)
 *  is posted and recomputeAccount brings current_balance to the opening figure.
 *  The opening entry IS the cost-basis anchor (DOUBLE_ENTRY_PLAN §6). */
export async function createAccount(exec: Exec, a: NewAccount): Promise<void> {
  const rows = await exec(
    a.groupId == null
      ? 'SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM accounts WHERE ledger_id = ? AND group_id IS NULL'
      : 'SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM accounts WHERE ledger_id = ? AND group_id = ?',
    a.groupId == null ? [a.ledgerId] : [a.ledgerId, a.groupId],
  );
  const sortOrder = Number(rows[0]?.n ?? 0);
  // Every type counts, a card too: what is owed on it is taken off. As in FinchCore.
  const inw = a.includeInNetWorth ?? 1;
  const today = new Date().toISOString().slice(0, 10);
  await exec(
    `INSERT INTO accounts
       (id,ledger_id,group_id,name,type,currency,current_balance,color,icon,notes,statement_day,due_day,credit_limit,institution,account_last4,sort_order,include_in_net_worth,is_active,created_at,updated_at)
     VALUES (?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,1,datetime('now'),datetime('now'))`,
    [a.id, a.ledgerId, a.groupId, a.name, a.type, a.currency, a.color,
     a.icon ?? null, a.notes ?? null, a.statementDay ?? null, a.dueDay ?? null, a.creditLimit ?? null,
     a.institution ?? null, a.accountLast4 ?? null,
     sortOrder, inw],
  );
  if (a.openingBalance !== 0) {
    await postOpening(exec, { ledgerId: a.ledgerId, accountId: a.id, amount: a.openingBalance, date: a.openingDate ?? today });
  }
}

/** Soft-delete: keep transaction history, drop the account from the active list.
 *  Stamps archived_at so the UI can surface "archived <date>" later. */
export async function archiveAccount(exec: Exec, id: string): Promise<void> {
  await exec(
    "UPDATE accounts SET is_active = 0, archived_at = datetime('now'), updated_at = datetime('now') WHERE id = ?",
    [id],
  );
}

/** Reverse archive — restore an archived account to the active list and clear archived_at. */
export async function unarchiveAccount(exec: Exec, id: string): Promise<void> {
  await exec(
    "UPDATE accounts SET is_active = 1, archived_at = NULL, updated_at = datetime('now') WHERE id = ?",
    [id],
  );
}

/** Hard delete: the account and its opening entry, nothing else. Any other posting (a
 *  transaction, posted or pending) refuses it, so the caller can archive instead. So do
 *  positions, which the schema would silently delete with the account, and scheduled
 *  items, by their foreign key (see `deleteAccount` in the mutations), and a budget or a
 *  rule that names it, which would go on naming an account that is gone. The page offers
 *  it by the same rules (lib/account-unused.ts). */
export async function deleteAccount(exec: Exec, id: string): Promise<void> {
  const [{ held }] = (await exec('SELECT COUNT(*) AS held FROM holdings WHERE account_id = ?', [id])) as { held: number }[];
  if (Number(held) > 0) {
    throw new I18nError(ACCOUNT_ERROR_CODES.hasHoldings, {}, 'Account has holdings — delete them or archive the account instead');
  }
  const [{ total }] = (await exec('SELECT COUNT(*) AS total FROM postings WHERE account_id = ?', [id])) as { total: number }[];
  const totalCount = Number(total);

  if (totalCount > 0) {
    // Count postings that are NOT part of the opening entry.
    const openEntryId = `open-${id}`;
    const [{ other }] = (await exec(
      'SELECT COUNT(*) AS other FROM postings WHERE account_id = ? AND entry_id != ?',
      [id, openEntryId],
    )) as { other: number }[];
    if (Number(other) > 0) {
      throw new I18nError(
        ACCOUNT_ERROR_CODES.hasTransactions,
        {},
        'Account has transactions — archive it instead',
      );
    }
  }
  const budget = (await listBudgets(exec)).find((b) => b.accountIds?.includes(id));
  if (budget) {
    throw new I18nError(ACCOUNT_ERROR_CODES.inBudget, { name: budget.name }, `The budget "${budget.name}" is on this account — take it off there, or archive the account instead`);
  }
  if ((await listRules(exec)).some((r) => conditionNamesAccount(r.condition, id))) {
    throw new I18nError(ACCOUNT_ERROR_CODES.inRule, {}, 'A rule names this account — change the rule, or archive the account instead');
  }
  // The opening entry is all there is — delete it first.
  if (totalCount > 0) await deleteEntry(exec, `open-${id}`);
  await exec('DELETE FROM accounts WHERE id = ?', [id]);
}
