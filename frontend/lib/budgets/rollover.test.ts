import { test, expect } from 'bun:test';
import { migrate } from '@/backend/db/core/schema';
import { rollBudgetsIfDue, invalidateRollover } from '@/backend/budgets/rollover';
import { seededDb } from '@/backend/db/core/test-utils';
import { insertTxRow } from '@/backend/db/domain/transactions/queries';
import { applyMutation } from '@/backend/db/mutate';
import { projectState } from '@/backend/db/state';
import { budgetCycleHistory, budgetProgress, cycleWindow } from '@/shared/select';
import { budgetFigures } from './summary';
import { updateBudgetCycle } from '@/backend/db/domain/budgets/queries';
import type { Exec } from '@/backend/db/core/repo';

/** Delete all entries (and their postings via CASCADE) that have a category
 *  leg with the given categoryId within the date range. */
async function deleteEntriesForCategory(
  exec: Exec,
  categoryId: string,
  from: string,
  to: string,
): Promise<void> {
  // Unseal matching entries first so the cascade isn't blocked.
  await exec(
    `UPDATE entries SET sealed = 0
     WHERE date BETWEEN ? AND ?
       AND EXISTS (
         SELECT 1 FROM postings p
         WHERE p.entry_id = entries.id AND p.category_id = ?
       )`,
    [from, to, categoryId],
  );
  await exec(
    `DELETE FROM entries
     WHERE date BETWEEN ? AND ?
       AND EXISTS (
         SELECT 1 FROM postings p
         WHERE p.entry_id = entries.id AND p.category_id = ?
       )`,
    [from, to, categoryId],
  );
}

async function seeded(): Promise<Exec> {
  const { exec } = await seededDb();
  await migrate(exec, { fresh: true });
  return exec;
}

// Insert a recurring expense budget keyed by `id` with the given cycle setup.
async function insertBudget(
  exec: Exec,
  id: string,
  opts: {
    amount?: number;
    frequency?: string;
    startDate?: string;
    rollover?: 0 | 1;
    rolloverLimit?: number | null;
    categoryIds?: string[];
    isRecurring?: 0 | 1;
    type?: 'income' | 'expense';
  } = {},
) {
  const amount = opts.amount ?? 700;
  const frequency = opts.frequency ?? 'monthly';
  const startDate = opts.startDate ?? '2026-04-01';
  const rollover = opts.rollover ?? 0;
  const rolloverLimit = opts.rolloverLimit ?? null;
  const categoryIds = opts.categoryIds ?? ['food'];
  const isRecurring = opts.isRecurring ?? 1;
  const type = opts.type ?? 'expense';
  await exec(
    `INSERT INTO budgets
       (id, ledger_id, name, kind, amount, carry_forward, frequency, start_date,
        is_recurring, rollover, rollover_limit, account_ids, category_ids,
        warning_pct, created_at, updated_at)
     VALUES (?, 'personal', ?, ?, ?, 0, ?, ?, ?, ?, ?, NULL, ?, 80, '2026-01-01', '2026-01-01')`,
    [
      id, id, type, amount, frequency, startDate, isRecurring, rollover,
      rolloverLimit, JSON.stringify(categoryIds),
    ],
  );
}

async function readBudget(exec: Exec, id: string) {
  const [row] = await exec(
    `SELECT amount, carry_forward, pending_amount, last_rolled_period
       FROM budgets WHERE id = ?`,
    [id],
  );
  return {
    amount: Number(row.amount),
    carryForward: Number(row.carry_forward ?? 0),
    pendingAmount: row.pending_amount == null ? null : Number(row.pending_amount),
    lastRolledPeriod: row.last_rolled_period == null ? null : String(row.last_rolled_period),
  };
}

test('rollBudgetsIfDue is a no-op when no period has closed since start_date', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-noop', { startDate: '2026-05-15' });
  const result = await rollBudgetsIfDue(exec, '2026-05-15');
  expect(result.rolled).toBe(0);
  const b = await readBudget(exec, 'b-noop');
  expect(b.lastRolledPeriod).toBeNull();
});

test('rollover OFF: just advances last_rolled_period', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-off', { rollover: 0 });
  const result = await rollBudgetsIfDue(exec, '2026-05-15');
  expect(result.rolled).toBeGreaterThan(0);
  const b = await readBudget(exec, 'b-off');
  expect(b.lastRolledPeriod).toBe('2026-04-01');
  expect(b.carryForward).toBe(0);
});

test('rollover ON: April leftover becomes May carry_forward', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-on', { amount: 700, rollover: 1, categoryIds: ['food'] });
  // Wipe seeded April food entries, replace with a controlled $400 spend.
  await deleteEntriesForCategory(exec, 'food', '2026-04-01', '2026-04-30');
  await insertTxRow(exec, {
    ledgerId: 'personal', accountId: 'chk', date: '2026-04-10',
    amount: -400, description: 'Groceries', kind: 'expense', categoryId: 'food', skipRules: true,
  });
  await rollBudgetsIfDue(exec, '2026-05-15');
  const b = await readBudget(exec, 'b-on');
  expect(b.lastRolledPeriod).toBe('2026-04-01');
  // effective = 700 + 0 = 700; spent = 400; leftover = 300.
  expect(b.carryForward).toBeCloseTo(300, 2);
});

test('rollover_limit caps the carry-forward', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-cap', { amount: 700, rollover: 1, rolloverLimit: 100, categoryIds: ['food'] });
  // No April food spend → would otherwise carry $700, but cap holds at $100.
  await deleteEntriesForCategory(exec, 'food', '2026-04-01', '2026-04-30');
  await rollBudgetsIfDue(exec, '2026-05-15');
  const b = await readBudget(exec, 'b-cap');
  expect(b.carryForward).toBe(100);
});

test('catches up multiple missed periods', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-catchup', { rollover: 0, startDate: '2026-01-01' });
  await rollBudgetsIfDue(exec, '2026-05-15');
  // Periods Jan, Feb, Mar, Apr should all be rolled; May is the current open period.
  const b = await readBudget(exec, 'b-catchup');
  expect(b.lastRolledPeriod).toBe('2026-04-01');
});

test('pending_amount activates at the boundary (rollover off)', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-pending', { rollover: 0 });
  await exec("UPDATE budgets SET pending_amount = 850 WHERE id = 'b-pending'");
  await rollBudgetsIfDue(exec, '2026-05-15');
  const b = await readBudget(exec, 'b-pending');
  expect(b.amount).toBe(850);
  expect(b.pendingAmount).toBeNull();
  expect(b.lastRolledPeriod).toBe('2026-04-01');
});

test('pending_amount activates at the boundary (rollover on)', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-pending-roll', { amount: 700, rollover: 1, categoryIds: ['food'] });
  await exec("UPDATE budgets SET pending_amount = 850 WHERE id = 'b-pending-roll'");
  await deleteEntriesForCategory(exec, 'food', '2026-04-01', '2026-04-30');
  await insertTxRow(exec, {
    ledgerId: 'personal', accountId: 'chk', date: '2026-04-10',
    amount: -200, description: 'Groceries', kind: 'expense', categoryId: 'food', skipRules: true,
  });
  await rollBudgetsIfDue(exec, '2026-05-15');
  const b = await readBudget(exec, 'b-pending-roll');
  // April used amount=700 to compute leftover = 700 - 200 = 500. Then
  // pending swaps in: amount becomes 850 for May.
  expect(b.amount).toBe(850);
  expect(b.carryForward).toBeCloseTo(500, 2);
});

test('one-shot budgets (is_recurring=0) are skipped entirely', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-oneshot', { isRecurring: 0, rollover: 1, startDate: '2026-04-01' });
  await rollBudgetsIfDue(exec, '2026-05-15');
  const b = await readBudget(exec, 'b-oneshot');
  expect(b.lastRolledPeriod).toBeNull();
  expect(b.carryForward).toBe(0);
});

test('income type does not accrue carry_forward even with rollover=on', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-income', { type: 'income', rollover: 1, startDate: '2026-04-01', amount: 5000 });
  await rollBudgetsIfDue(exec, '2026-05-15');
  const b = await readBudget(exec, 'b-income');
  // Rollover advances last_rolled_period but income type doesn't carry forward.
  expect(b.lastRolledPeriod).toBe('2026-04-01');
  expect(b.carryForward).toBe(0);
});

test('idempotent: a second call rolls 0', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-idem', { rollover: 0 });
  const first = await rollBudgetsIfDue(exec, '2026-05-15');
  expect(first.rolled).toBeGreaterThan(0);
  const second = await rollBudgetsIfDue(exec, '2026-05-15');
  expect(second.rolled).toBe(0);
});

test('past end_date budgets are skipped', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-ended');
  await exec("UPDATE budgets SET end_date = '2026-03-31' WHERE id = 'b-ended'");
  await rollBudgetsIfDue(exec, '2026-05-15');
  const b = await readBudget(exec, 'b-ended');
  expect(b.lastRolledPeriod).toBeNull();
});

test('invalidateRollover resets state when an edit hits an already-rolled period', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-inv', { rollover: 1, categoryIds: ['food'] });
  await exec("UPDATE budgets SET last_rolled_period = '2026-04-01', carry_forward = 300 WHERE id = 'b-inv'");
  await invalidateRollover(exec, [{ date: '2026-04-10', categoryIds: ['food'], accountIds: [] }]);
  const b = await readBudget(exec, 'b-inv');
  expect(b.lastRolledPeriod).toBeNull();
  expect(b.carryForward).toBe(0);
});

test('invalidateRollover ignores edits in periods not yet rolled', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-stable', { rollover: 1, categoryIds: ['food'] });
  await exec("UPDATE budgets SET last_rolled_period = '2026-04-01', carry_forward = 300 WHERE id = 'b-stable'");
  // A May edit (current open period, not yet rolled) doesn't invalidate.
  await invalidateRollover(exec, [{ date: '2026-05-10', categoryIds: ['food'], accountIds: [] }]);
  const b = await readBudget(exec, 'b-stable');
  expect(b.lastRolledPeriod).toBe('2026-04-01');
  expect(b.carryForward).toBe(300);
});

test('invalidateRollover with empty category_ids treats budget as matching all', async () => {
  const exec = await seeded();
  // categoryIds = [] → budget matches every category
  await insertBudget(exec, 'b-allcats', { rollover: 1, categoryIds: [] });
  await exec("UPDATE budgets SET last_rolled_period = '2026-04-01', carry_forward = 50 WHERE id = 'b-allcats'");
  await invalidateRollover(exec, [{ date: '2026-04-10', categoryIds: ['something-random'], accountIds: [] }]);
  const b = await readBudget(exec, 'b-allcats');
  expect(b.lastRolledPeriod).toBeNull();
});

test('invalidateRollover only touches budgets whose filters overlap the edit', async () => {
  const exec = await seeded();
  await insertBudget(exec, 'b-food', { rollover: 1, categoryIds: ['food'] });
  await insertBudget(exec, 'b-trans', { rollover: 1, categoryIds: ['trans'] });
  await exec("UPDATE budgets SET last_rolled_period = '2026-04-01', carry_forward = 50 WHERE id IN ('b-food','b-trans')");
  await invalidateRollover(exec, [{ date: '2026-04-10', categoryIds: ['food'], accountIds: [] }]);
  const food = await readBudget(exec, 'b-food');
  const trans = await readBudget(exec, 'b-trans');
  expect(food.lastRolledPeriod).toBeNull();
  expect(trans.lastRolledPeriod).toBe('2026-04-01'); // untouched
});

test('rollover counts spending in subcategories, as budget progress does', async () => {
  const exec = await seeded();
  const [child] = await exec("SELECT id FROM categories WHERE parent_id = 'food' LIMIT 1");
  const childId = String(child.id);
  await insertBudget(exec, 'b-tree', { amount: 100, rollover: 1, categoryIds: ['food'] });
  for (const c of (await exec("SELECT id FROM categories WHERE id = 'food' OR parent_id = 'food'")).map((r) => String(r.id))) {
    await deleteEntriesForCategory(exec, c, '2026-04-01', '2026-04-30');
  }
  await insertTxRow(exec, {
    ledgerId: 'personal', accountId: 'chk', date: '2026-04-10',
    amount: -90, description: 'Groceries', kind: 'expense', categoryId: childId, skipRules: true,
  });
  await rollBudgetsIfDue(exec, '2026-05-15');
  // 100 budgeted, 90 spent in a subcategory → 10 carries forward (was 100).
  expect((await readBudget(exec, 'b-tree')).carryForward).toBeCloseTo(10, 2);

  // An edit in the subcategory invalidates the parent's rolled state.
  const { invalidated } = await invalidateRollover(exec, [{ date: '2026-04-10', categoryIds: [childId], accountIds: ['chk'] }]);
  expect(invalidated).toBeGreaterThan(0);
  expect((await readBudget(exec, 'b-tree')).lastRolledPeriod).toBeNull();
});

// ---------------------------------------------------------------------------
// The rollover and the budget page count the same spending (#1052)
// ---------------------------------------------------------------------------

/** April in a ledger of its own (base USD): refunds in full, in part, to a split,
 *  in yen, to two accounts, more than was spent, not confirmed yet, and next month. */
async function aprilWithRefunds(): Promise<Exec> {
  const exec = await seeded();
  const add = (amount: number, over: Record<string, unknown> = {}) => applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'rcash', amount, merchant: 'Shop', categoryId: 'rfood', date: '2026-04-10',
    kind: amount > 0 ? 'refund' : 'expense', skipRules: true, ...over,
  });
  const split = async (food: number, fun: number) => {
    const [row] = await exec('SELECT id FROM postings WHERE account_id IS NOT NULL ORDER BY rowid DESC LIMIT 1');
    await applyMutation(exec, 'setTransactionSplits', { id: String(row.id), splits: [
      { categoryId: 'rfood', amount: food }, { categoryId: 'rfun', amount: fun },
    ] });
  };
  for (const [id, name, currency] of [['rcash', 'Cash', 'USD'], ['rcard', 'Card', 'USD'], ['ryen', 'Yen', 'JPY']]) {
    await exec(
      `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
       VALUES (?,'personal',?,'cash',?,0,90,1,1,datetime('now'),datetime('now'))`, [id, name, currency]);
  }
  for (const [id, parent] of [['rfood', null], ['rcoffee', 'rfood'], ['rfun', null]]) {
    await exec(
      `INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at)
       VALUES (?,'personal',?,?,'expense',90,datetime('now'),datetime('now'))`, [id, parent, id]);
  }
  await exec("INSERT INTO exchange_rates (date,currency,rate,source) VALUES ('2026-04-01','JPY',0.0067,'manual') ON CONFLICT DO NOTHING");

  await add(-300); await add(300, { date: '2026-04-12' });                        // in full
  await add(-80.55, { categoryId: 'rcoffee' }); await add(20.05, { categoryId: 'rcoffee' });
  await add(-100, { accountId: 'rcard' }); await split(-60, -40);
  await add(50, { accountId: 'rcard' }); await split(20, 30);
  await add(-6123, { accountId: 'ryen' }); await add(3001, { accountId: 'ryen' });
  await add(-2500, { currency: 'JPY' }); await add(1201, { currency: 'JPY' });    // yen on a dollar account
  await add(-90, { accountId: undefined, currency: 'USD', accounts: [{ accountId: 'rcash', amount: -50 }, { accountId: 'rcard', amount: -40 }] });
  await add(30, { accountId: undefined, currency: 'USD', accounts: [{ accountId: 'rcash', amount: 20 }, { accountId: 'rcard', amount: 10 }] });
  await add(-10, { categoryId: 'rfun' }); await add(75, { categoryId: 'rfun', date: '2026-04-30' }); // more than was spent
  await add(40, { status: 'pending' });
  await add(-15, { date: '2026-05-02' }); await add(60, { date: '2026-05-03' });  // next month
  return exec;
}

/** A 10,000 budget over April: what it says is used, and what the rollover counted
 *  as spent (what it did not carry over). */
async function usedAndSpent(exec: Exec, id: string, categoryIds: string[], accountIds: string[] = []) {
  await insertBudget(exec, id, { amount: 10_000, rollover: 1, categoryIds });
  await exec('UPDATE budgets SET account_ids = ? WHERE id = ?', [JSON.stringify(accountIds), id]);
  const { budgets, transactions, categories } = await projectState(exec);
  const row = budgets.find((b) => b.id === id)!;
  const { used } = budgetProgress(row, transactions, '2026-04-30', categories);
  await rollBudgetsIfDue(exec, '2026-05-15');
  return { used, spent: 10_000 - (await readBudget(exec, id)).carryForward };
}

for (const [name, categoryIds, accountIds] of [
  ['by category', ['rfood'], []],
  ['by a category with more refunded than spent', ['rfun'], []],
  ['by account', [], ['ryen']],
  ['by several accounts', [], ['rcash', 'rcard']],
  ['by category and account', ['rfood'], ['rcash', 'rcard']],
  // Each paid its share of a purchase made on both.
  ['by one of the paying accounts', [], ['rcash']],
  ['by the other paying account', [], ['rcard']],
  ['by category and one of the paying accounts', ['rfood'], ['rcard']],
] as [string, string[], string[]][]) {
  test(`a budget filtered ${name} uses what the rollover counts as spent, refunds included`, async () => {
    const { used, spent } = await usedAndSpent(await aprilWithRefunds(), 'b-same', categoryIds, accountIds);
    expect(used).toBeCloseTo(spent, 6);
    expect(used).not.toBe(0);
    if (categoryIds[0] === 'rfun') expect(used).toBeLessThan(0);
  });
}

/** $50 on one account and $40 on the other, in April and again in May. */
async function sofaOnTwoAccounts(): Promise<Exec> {
  const exec = await seeded();
  for (const id of ['rcash', 'rcard']) {
    await exec(
      `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
       VALUES (?,'personal',?,'cash','USD',0,90,1,1,datetime('now'),datetime('now'))`, [id, id]);
  }
  for (const date of ['2026-04-10', '2026-05-10']) {
    await applyMutation(exec, 'addTransaction', {
      ledgerId: 'personal', amount: -90, currency: 'USD', merchant: 'Sofa', categoryId: 'food', date, skipRules: true,
      accounts: [{ accountId: 'rcash', amount: -50 }, { accountId: 'rcard', amount: -40 }],
    });
  }
  return exec;
}

test('a budget on one of two paying accounts carries over what is left after that account\'s share', async () => {
  for (const [accountIds, share] of [[['rcash'], 50], [['rcard'], 40], [['rcash', 'rcard'], 90], [['chk'], 0]] as [string[], number][]) {
    const exec = await sofaOnTwoAccounts();
    await insertBudget(exec, 'b-share', { amount: 100, rollover: 1, categoryIds: [] });
    await exec("UPDATE budgets SET account_ids = ? WHERE id = 'b-share'", [JSON.stringify(accountIds)]);
    await exec("DELETE FROM entries WHERE description != 'Sofa' AND date >= '2026-04-01'");
    const { budgets, transactions } = await projectState(exec);
    expect(budgetProgress(budgets.find((b) => b.id === 'b-share')!, transactions, '2026-04-30').used).toBe(share);
    await rollBudgetsIfDue(exec, '2026-05-15');
    expect((await readBudget(exec, 'b-share')).carryForward).toBe(100 - share);
  }
});

test('a period already rolled over keeps its carry-over; only the periods rolled from now on count the share', async () => {
  const exec = await sofaOnTwoAccounts();
  await insertBudget(exec, 'b-old', { amount: 100, rollover: 1, categoryIds: [] });
  // As the old rule left it: April's whole 90 counted against the 50 this account paid.
  await exec(`UPDATE budgets SET account_ids = '["rcash"]', last_rolled_period = '2026-04-01', carry_forward = 10 WHERE id = 'b-old'`);

  await rollBudgetsIfDue(exec, '2026-05-15');
  expect(await readBudget(exec, 'b-old')).toMatchObject({ carryForward: 10, lastRolledPeriod: '2026-04-01' });

  // May closes: 100 + the stored 10, less this account's 50.
  await rollBudgetsIfDue(exec, '2026-06-15');
  expect(await readBudget(exec, 'b-old')).toMatchObject({ carryForward: 60, lastRolledPeriod: '2026-05-01' });
});

// ---------------------------------------------------------------------------
// What an edit does to the carry-over (#1053). Handlers read the real clock, so
// "ended" is May 2026 and "running" has no end date.
// ---------------------------------------------------------------------------

/** Two empty accounts, and nothing seeded from April on. */
async function twoAccounts(): Promise<Exec> {
  const exec = await sofaOnTwoAccounts();
  await exec("DELETE FROM entries WHERE date >= '2026-04-01'");
  return exec;
}

const spend = async (exec: Exec, amount: number, over: Record<string, unknown> = {}) =>
  (await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'rcash', amount, merchant: 'Shop', categoryId: 'food', date: '2026-04-10',
    skipRules: true, ...over,
  })).entryId!;

/** Paid 50 from Cash and 40 from Card. */
const spendOnBoth = (exec: Exec, over: Record<string, unknown> = {}) => spend(exec, -90, {
  accountId: undefined, currency: 'USD',
  accounts: [{ accountId: 'rcash', amount: -50 }, { accountId: 'rcard', amount: -40 }], ...over,
});

/** A $100 monthly budget from April that carries over, with April closed. */
async function rolledBudget(exec: Exec, filters: { accountIds?: string[]; categoryIds?: string[] } = {}) {
  await applyMutation(exec, 'createBudget', {
    id: 'b', ledgerId: 'personal', name: 'B', type: 'expense', amount: 100, frequency: 'monthly',
    startDate: '2026-04-01', rollover: 1, ...filters,
  });
  await rollBudgetsIfDue(exec, '2026-05-15');
}

const carried = async (exec: Exec) => (await readBudget(exec, 'b')).carryForward;
/** The carry-over once the next request has caught up. */
async function carriedInMay(exec: Exec) {
  await rollBudgetsIfDue(exec, '2026-05-15');
  return carried(exec);
}

async function shown(exec: Exec) {
  const { budgets, transactions, categories } = await projectState(exec);
  return budgetFigures(budgets.filter((b) => b.id === 'b'), transactions, '2026-12-22', categories, 'USD')[0].progress;
}

for (const [name, set] of [
  ['has ended', "end_date = '2026-05-31'"],
  ['no longer repeats', 'is_recurring = 0'],
  ['has not started', "start_date = '2999-01-01', last_rolled_period = '2999-02-01'"],
]) {
  test(`a budget that ${name} keeps its carry-over when an old transaction changes`, async () => {
    const exec = await twoAccounts();
    const id = await spend(exec, -60);
    await spend(exec, -20, { date: '2026-05-10' });
    await rolledBudget(exec);
    await exec(`UPDATE budgets SET ${set} WHERE id = 'b'`);
    const [stored, figures] = [await readBudget(exec, 'b'), await shown(exec)];
    expect(stored.carryForward).toBe(40);
    if (name === 'has ended') expect(figures).toMatchObject({ base: 140, used: 20, remaining: 120 });

    await applyMutation(exec, 'updateTransaction', { id, patch: { amount: -61 } });
    await rollBudgetsIfDue(exec, '2026-12-22');
    expect(await readBudget(exec, 'b')).toEqual(stored);
    if (name === 'has ended') expect(await shown(exec)).toEqual(figures);

    await applyMutation(exec, 'deleteTransaction', { id });
    await rollBudgetsIfDue(exec, '2026-12-22');
    expect(await readBudget(exec, 'b')).toEqual(stored);
  });
}

test('a budget still counts as running on its last day, and is over the day after', async () => {
  for (const [today, invalidated] of [['2026-05-31', 1], ['2026-06-01', 0]] as const) {
    const exec = await twoAccounts();
    await exec('DELETE FROM budgets');
    await rolledBudget(exec);
    await exec("UPDATE budgets SET end_date = '2026-05-31' WHERE id = 'b'");
    expect(await invalidateRollover(exec, [{ date: '2026-04-10', categoryIds: ['food'], accountIds: ['rcash'] }], today)).toEqual({ invalidated });
  }
});

test('a running budget is recalculated when an old transaction changes', async () => {
  const exec = await twoAccounts();
  const id = await spend(exec, -60);
  await rolledBudget(exec);
  await applyMutation(exec, 'updateTransaction', { id, patch: { amount: -61 } });
  expect(await carriedInMay(exec)).toBe(39);
});

for (const [account, share] of [['rcash', 50], ['rcard', 40]] as const) {
  test(`a purchase on two accounts refreshes the budget on ${account}`, async () => {
    const exec = await twoAccounts();
    await rolledBudget(exec, { accountIds: [account] });
    expect(await carried(exec)).toBe(100);

    const id = await spendOnBoth(exec);
    expect(await carriedInMay(exec)).toBe(100 - share);

    await applyMutation(exec, 'updateTransaction', { id, patch: { date: '2026-05-02' } });
    expect(await carriedInMay(exec)).toBe(100);
    await applyMutation(exec, 'updateTransaction', { id, patch: { date: '2026-04-20' } });
    expect(await carriedInMay(exec)).toBe(100 - share);

    await applyMutation(exec, 'deleteTransaction', { id });
    expect(await carriedInMay(exec)).toBe(100);
  });
}

for (const [action, args] of [
  ['confirmTransaction', (id: string) => ({ id })],
  ['confirmPendingWithMerchant', (id: string) => ({ id, newCounterpartyName: 'Shop' })],
  ['confirmAllPending', () => ({ ledgerId: 'personal' })],
] as const) {
  test(`${action} counts a refund in the period it closed in`, async () => {
    const exec = await twoAccounts();
    await spend(exec, -60);
    const id = await spend(exec, 60, { kind: 'refund', status: 'pending', accountId: 'rcard' });
    await rolledBudget(exec, { categoryIds: ['food'] });
    expect(await carried(exec)).toBe(40);
    await applyMutation(exec, action, args(id));
    expect(await carriedInMay(exec)).toBe(100);
  });
}

test('changing which accounts or categories a budget covers recalculates its carry-over', async () => {
  const exec = await twoAccounts();
  await spendOnBoth(exec);
  await rolledBudget(exec, { accountIds: ['rcash'] });
  const edit = (patch: Record<string, unknown>) => applyMutation(exec, 'updateBudget', { id: 'b', patch });
  expect(await carried(exec)).toBe(50);
  await edit({ accountIds: ['rcard'] });
  expect(await carriedInMay(exec)).toBe(60);
  await edit({ accountIds: [], categoryIds: ['trans'] });
  expect(await carriedInMay(exec)).toBe(100);
  // The closed period keeps the limit it had: a new one saved with it counts from now on.
  await edit({ categoryIds: ['food'], amount: 500 });
  expect(await carriedInMay(exec)).toBe(10);
});

test('an edit that leaves the filters alone, or a budget that has ended, keeps the carry-over', async () => {
  const exec = await twoAccounts();
  await spendOnBoth(exec);
  await rolledBudget(exec, { accountIds: ['rcash', 'rcard'] });
  await exec("UPDATE budgets SET carry_forward = 7 WHERE id = 'b'");
  await applyMutation(exec, 'updateBudget', { id: 'b', patch: { name: 'New', accountIds: ['rcard', 'rcash'] } });
  expect(await carriedInMay(exec)).toBe(7);
  await exec("UPDATE budgets SET end_date = '2026-05-31' WHERE id = 'b'");
  await applyMutation(exec, 'updateBudget', { id: 'b', patch: { accountIds: ['rcard'] } });
  expect(await carriedInMay(exec)).toBe(7);
});

test('a budget that repeats again catches up with what changed while it did not', async () => {
  const exec = await twoAccounts();
  const id = await spend(exec, -60);
  await rolledBudget(exec);
  await applyMutation(exec, 'updateBudget', { id: 'b', patch: { isRecurring: 0 } });
  await applyMutation(exec, 'deleteTransaction', { id });
  expect(await carriedInMay(exec)).toBe(40);
  await applyMutation(exec, 'updateBudget', { id: 'b', patch: { isRecurring: 1 } });
  expect(await carriedInMay(exec)).toBe(100);
});

test('recalculating leaves an amount staged for the next period staged', async () => {
  const exec = await twoAccounts();
  const id = await spend(exec, -60);
  await rolledBudget(exec, { accountIds: ['rcash'] });
  await applyMutation(exec, 'updateBudget', { id: 'b', patch: { amount: 500 } });
  const staged = { amount: 100, pendingAmount: 500, lastRolledPeriod: '2026-04-01' };

  await applyMutation(exec, 'updateTransaction', { id, patch: { amount: -70 } });
  expect(await carriedInMay(exec)).toBe(30);
  expect(await readBudget(exec, 'b')).toMatchObject(staged);

  await applyMutation(exec, 'updateBudget', { id: 'b', patch: { accountIds: ['rcard'] } });
  expect(await carriedInMay(exec)).toBe(100);
  expect(await readBudget(exec, 'b')).toMatchObject(staged);

  await rollBudgetsIfDue(exec, '2026-06-15');
  expect(await readBudget(exec, 'b')).toMatchObject({ amount: 500, pendingAmount: null, carryForward: 200 });
});

test('confirmAllPending counts purchases in the period they closed in, and recalculates once', async () => {
  const exec = await twoAccounts();
  await spend(exec, -10, { status: 'pending' });
  await spend(exec, -20, { status: 'pending', merchant: 'Cafe', accountId: 'rcard' });
  await spend(exec, -30, { status: 'pending', merchant: 'Bar', date: '2026-04-20' });
  await rolledBudget(exec, { categoryIds: ['food'] });
  await applyMutation(exec, 'updateBudget', { id: 'b', patch: { amount: 500 } }); // staged: worked out on the spot
  let recalculated = 0;
  const counting: Exec = (sql, bind) => {
    if (sql.startsWith('UPDATE budgets')) recalculated++;
    return exec(sql, bind);
  };
  await applyMutation(counting, 'confirmAllPending', { ledgerId: 'personal' });
  expect(await carriedInMay(exec)).toBe(40);
  expect(recalculated).toBe(1);
});

test('confirming several rows leaves a budget alone that none of them falls under', async () => {
  const exec = await twoAccounts();
  // Between them they touch the budget's category and its account, but neither does both.
  await spend(exec, -10, { status: 'pending', accountId: 'rcard' });
  await spend(exec, -20, { status: 'pending', categoryId: 'trans' });
  await rolledBudget(exec, { categoryIds: ['food'], accountIds: ['rcash'] });
  await exec("UPDATE budgets SET carry_forward = 7 WHERE id = 'b'");
  await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });
  expect(await carriedInMay(exec)).toBe(7);
});

test('recategorizing several purchases refreshes the budget they leave and the one they join', async () => {
  for (const [categoryId, before, after] of [['food', 40, 100], ['trans', 100, 40]] as const) {
    const exec = await twoAccounts();
    const id = await spend(exec, -60);
    await rolledBudget(exec, { categoryIds: [categoryId] });
    expect(await carried(exec)).toBe(before);
    await applyMutation(exec, 'bulkRecategorize', { ids: [id], categoryId: 'trans' });
    expect(await carriedInMay(exec)).toBe(after);
  }
});

test('transfers and income leave a carry-over alone, whatever happens to them', async () => {
  const exec = await twoAccounts();
  await rolledBudget(exec);
  await exec("UPDATE budgets SET carry_forward = 7 WHERE id = 'b'");
  const income = await spend(exec, 25, { kind: 'income', status: 'pending' });
  await applyMutation(exec, 'createTransfer', { ledgerId: 'personal', fromAccountId: 'rcash', toAccountId: 'rcard', fromAmount: 5, date: '2026-04-10' });
  const [transfer] = await exec("SELECT id FROM entries WHERE kind = 'transfer' ORDER BY rowid DESC LIMIT 1");
  for (const id of [income, String(transfer.id)]) {
    await exec("UPDATE entries SET status = 'pending' WHERE id = ?", [id]);
    await applyMutation(exec, 'confirmTransaction', { id });
    await exec("UPDATE entries SET status = 'pending' WHERE id = ?", [id]);
    await applyMutation(exec, 'confirmPendingWithMerchant', { id });
    await applyMutation(exec, 'updateTransaction', { id, patch: { note: 'x' } });
  }
  await applyMutation(exec, 'bulkRecategorize', { ids: [income], categoryId: 'food' });
  await applyMutation(exec, 'deleteTransaction', { id: income });
  expect(await carriedInMay(exec)).toBe(7);
});

test('an expense turned into income, and back, is counted out and in again', async () => {
  const exec = await twoAccounts();
  const id = await spend(exec, -60);
  await rolledBudget(exec);
  await applyMutation(exec, 'updateTransaction', { id, patch: { kind: 'income' } });
  expect(await carriedInMay(exec)).toBe(100);
  await applyMutation(exec, 'updateTransaction', { id, patch: { kind: 'expense' } });
  expect(await carriedInMay(exec)).toBe(40);
});

// ---------------------------------------------------------------------------
// Changing the cycle: the budget starts over at the period in progress
// ---------------------------------------------------------------------------

const startOf = async (exec: Exec) => String((await exec("SELECT start_date AS d FROM budgets WHERE id = 'b'"))[0].d);

test('saving a budget cycle again starts it over at the current period, with nothing carried over', async () => {
  const exec = await twoAccounts();
  const old = await spend(exec, -50);
  await spend(exec, -30, { date: '2026-05-10' });
  await rolledBudget(exec);
  expect(await carried(exec)).toBe(50);

  await updateBudgetCycle(exec, 'b', { frequency: 'monthly', startDate: '2026-04-01' }, '2026-05-15');
  expect(await startOf(exec)).toBe('2026-05-01');
  // Not 100 (April again on top of the 50), and not 50 (April again).
  expect(await carriedInMay(exec)).toBe(0);
  const { budgets, transactions } = await projectState(exec);
  const chart = budgetCycleHistory(budgets.find((b) => b.id === 'b')!, transactions, '2026-05-15');
  expect(chart.map((c) => c.from)).toEqual(['2026-05-01']);

  // What used to bring the closed periods back.
  const touch = async () => {
    await applyMutation(exec, 'updateTransaction', { id: old, patch: { note: 'touched' } });
    await spend(exec, -5, { date: '2026-04-28', merchant: 'Late' });
    await applyMutation(exec, 'updateBudget', { id: 'b', patch: { categoryIds: ['food'] } });
    await applyMutation(exec, 'updateBudget', { id: 'b', patch: { categoryIds: [] } });
  };
  await touch();
  expect(await carriedInMay(exec)).toBe(0);

  // May is the first period to carry anything, and April still counts for nothing.
  await rollBudgetsIfDue(exec, '2026-06-15');
  expect(await readBudget(exec, 'b')).toMatchObject({ carryForward: 70, lastRolledPeriod: '2026-05-01' });
  await exec("DELETE FROM entries WHERE description = 'Late'");
  await touch();
  await rollBudgetsIfDue(exec, '2026-06-15');
  expect(await carried(exec)).toBe(70);
});

test('a new cycle starts at the period in progress if the budget runs, else on the day given', async () => {
  for (const [patch, start] of [
    [{ frequency: 'weekly', startDate: '2026-04-06' }, '2026-05-11'],
    [{ frequency: 'monthly', startDate: '2026-05-01' }, '2026-05-01'], // still in its first period
    [{ frequency: 'monthly', startDate: '2026-06-01' }, '2026-06-01'], // not started
    [{ frequency: 'monthly', startDate: '2026-03-01', endDate: '2026-04-30' }, '2026-03-01'], // ended
  ] as const) {
    const exec = await twoAccounts();
    await spend(exec, -50);
    await rolledBudget(exec);
    await updateBudgetCycle(exec, 'b', patch, '2026-05-15');
    await rollBudgetsIfDue(exec, '2026-05-15');
    expect(await startOf(exec)).toBe(start);
    expect(await readBudget(exec, 'b')).toMatchObject({ carryForward: 0, lastRolledPeriod: null });
  }
});

test('a budget that does not repeat keeps the start date it is given', async () => {
  const exec = await twoAccounts();
  await rolledBudget(exec);
  await applyMutation(exec, 'updateBudget', { id: 'b', patch: { isRecurring: 0 } });
  await updateBudgetCycle(exec, 'b', { frequency: 'monthly', startDate: '2026-03-01' }, '2026-05-15');
  expect(await startOf(exec)).toBe('2026-03-01');
});

test('starting over never moves the day the periods start on, also from the 29th to the 31st', async () => {
  const exec = await twoAccounts();
  await rolledBudget(exec);
  const day = (from: string, n: number) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  let shortened = 0;
  for (const frequency of ['weekly', 'biweekly', 'monthly', 'quarterly', 'yearly']) {
    for (const startDate of ['2024-01-28', '2024-01-29', '2024-01-30', '2024-01-31', '2024-02-29', '2023-11-30']) {
      for (let n = 40; n < 1500; n += 23) {
        const today = day(startDate, n);
        await updateBudgetCycle(exec, 'b', { frequency, startDate }, today);
        const start = await startOf(exec);
        const current = cycleWindow(frequency, startDate, today).from;
        // Every later period is the one it would have been.
        for (let m = 0; m < 800; m += 37) {
          expect(cycleWindow(frequency, start, day(today, m))).toEqual(cycleWindow(frequency, startDate, day(today, m)));
        }
        const { carryForward, lastRolledPeriod } = await readBudget(exec, 'b');
        expect(carryForward).toBe(0);
        if (start === current) expect(lastRolledPeriod).toBeNull();
        else {
          // A shortened period (Feb 28 for the 31st) can't be a start date: it is the last
          // full one before it, and the periods in between count as closed.
          shortened++;
          expect(start < current && start.slice(8) === startDate.slice(8) && current.slice(8) < startDate.slice(8)).toBe(true);
          expect(cycleWindow(frequency, start, day(current, -1)).from).toBe(lastRolledPeriod!);
        }
      }
    }
  }
  expect(shortened).toBeGreaterThan(20);
});

test('a cycle that would start on the same day as another budget of that name is refused as a duplicate', async () => {
  const exec = await twoAccounts();
  await rolledBudget(exec);
  const thisMonth = `${new Date().toISOString().slice(0, 7)}-01`;
  await applyMutation(exec, 'createBudget', { id: 'b2', ledgerId: 'personal', name: 'B', type: 'expense', amount: 100, frequency: 'monthly', startDate: thisMonth });
  await expect(applyMutation(exec, 'updateBudgetCycle', { id: 'b', patch: { frequency: 'monthly', startDate: '2026-04-01' } }))
    .rejects.toThrow('A budget with this name and cycle already exists.');
});

// ---------------------------------------------------------------------------
// Closed periods that change without a transaction being edited (#1063): a
// scheduled item posts into one, or a category is merged, moved or deleted.
// ---------------------------------------------------------------------------

const addTemplate = (exec: Exec, over: Record<string, unknown> = {}) => applyMutation(exec, 'createScheduled', {
  id: 'tpl', ledgerId: 'personal', name: 'Bill', type: 'expense', amount: 30, frequency: 'monthly', dayOfMonth: 20,
  accountId: 'rcash', category: 'food', startDate: '2026-04-20', autoPost: true, ...over,
});

/** `twoAccounts` with one template only: $30 of food from Cash on the 20th, from April on. */
async function withTemplate(over: Record<string, unknown> = {}): Promise<Exec> {
  const exec = await twoAccounts();
  await exec('DELETE FROM scheduled_templates');
  await addTemplate(exec, over);
  return exec;
}

type Filters = { accountIds?: string[]; categoryIds?: string[] };

for (const [action, args] of [
  ['postScheduled', { templateId: 'tpl', date: '2026-04-20' }],
  ['generateDueScheduled', { today: '2026-05-15' }],
] as const) {
  for (const [name, filters, after] of [
    ['its category', { categoryIds: ['food'] }, 70],
    ['its account', { accountIds: ['rcash'] }, 70],
    ['another category', { categoryIds: ['trans'] }, 7],
    ['another account', { accountIds: ['rcard'] }, 7],
  ] as [string, Filters, number][]) {
    test(`${action} into a closed period: a budget on ${name} ${after === 7 ? 'keeps its carry-over' : 'counts it'}`, async () => {
      const exec = await withTemplate();
      await rolledBudget(exec, filters);
      await exec("UPDATE budgets SET carry_forward = 7 WHERE id = 'b'");
      await applyMutation(exec, action, args);
      expect(await carriedInMay(exec)).toBe(after);
    });
  }

  test(`${action} leaves a carry-over alone when it posts income or a transfer`, async () => {
    for (const over of [{ type: 'income', category: null }, { type: 'transfer', category: null, fromAccountId: 'rcard' }]) {
      const exec = await withTemplate(over);
      await rolledBudget(exec);
      await exec("UPDATE budgets SET carry_forward = 7 WHERE id = 'b'");
      await applyMutation(exec, action, args);
      expect(await exec("SELECT id FROM entries WHERE source_template_id = 'tpl'")).toHaveLength(1);
      expect(await carriedInMay(exec)).toBe(7);
    }
  });
}

test('a generated row that waits to be confirmed counts once it is, not before', async () => {
  const exec = await withTemplate({ autoPost: false });
  await rolledBudget(exec);
  await exec("UPDATE budgets SET carry_forward = 7 WHERE id = 'b'");
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-15' });
  expect(await carriedInMay(exec)).toBe(7);
  const [row] = await exec("SELECT id FROM entries WHERE source_template_id = 'tpl'");
  await applyMutation(exec, 'confirmTransaction', { id: String(row.id) });
  expect(await carriedInMay(exec)).toBe(70);
});

test('a generator run counts the rows of every template, and recalculates once', async () => {
  const exec = await withTemplate();
  // Mondays: April 6, 13, 20 and 27, then May.
  await addTemplate(exec, { id: 'tpl2', name: 'Weekly', amount: 5, frequency: 'weekly', weekDay: 1, startDate: '2026-04-06', accountId: 'rcard' });
  await rolledBudget(exec, { categoryIds: ['food'], accountIds: ['rcard'] }); // the second template's
  await applyMutation(exec, 'updateBudget', { id: 'b', patch: { amount: 500 } }); // staged: worked out on the spot
  let recalculated = 0;
  const counting: Exec = (sql, bind) => {
    if (sql.startsWith('UPDATE budgets')) recalculated++;
    return exec(sql, bind);
  };
  await applyMutation(counting, 'generateDueScheduled', { today: '2026-05-15' });
  expect(await carried(exec)).toBe(80);
  expect(recalculated).toBe(1);
});

test('a generator run with nothing to book leaves alone what earlier runs booked', async () => {
  const exec = await withTemplate();
  await rolledBudget(exec);
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-15' });
  expect(await carriedInMay(exec)).toBe(70);
  await exec("UPDATE budgets SET carry_forward = 7 WHERE id = 'b'");
  await Bun.sleep(2); // a run knows its rows by the millisecond it started
  await applyMutation(exec, 'generateDueScheduled', { today: '2026-05-15' });
  expect(await carriedInMay(exec)).toBe(7);
});

test('what is booked before a budget starts leaves its carry-over alone', async () => {
  for (const [action, args] of [
    ['postScheduled', { templateId: 'tpl', date: '2026-03-31' }],
    ['generateDueScheduled', { today: '2026-05-15' }],
    ['addTransaction', { ledgerId: 'personal', accountId: 'rcash', amount: -30, merchant: 'Shop', categoryId: 'food', date: '2026-03-31' }],
  ] as const) {
    const exec = await withTemplate({ frequency: 'once', startDate: '2026-03-31' });
    await rolledBudget(exec, { categoryIds: ['food'] });
    await exec("UPDATE budgets SET carry_forward = 7 WHERE id = 'b'");
    await applyMutation(exec, action, args);
    expect(await exec("SELECT id FROM entries WHERE date = '2026-03-31' AND description IN ('Bill', 'Shop')")).toHaveLength(1);
    expect(await carriedInMay(exec)).toBe(7);
  }
});

test('what is booked on the day a budget starts counts', async () => {
  const exec = await withTemplate();
  await rolledBudget(exec, { categoryIds: ['food'] });
  await applyMutation(exec, 'postScheduled', { templateId: 'tpl', date: '2026-04-01' });
  expect(await carriedInMay(exec)).toBe(70);
});

/** Categories of their own, each with a purchase in April: Eating ($10) over Lunch ($20)
 *  over Sushi ($5), and Fun ($40), from Cash; and $1 of Lunch from Card. */
async function categoryTree(): Promise<Exec> {
  const exec = await twoAccounts();
  for (const [id, parent, amount] of [['eating', null, 10], ['lunch', 'eating', 20], ['sushi', 'lunch', 5], ['fun', null, 40]] as const) {
    await exec(
      `INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at)
       VALUES (?,'personal',?,?,'expense',90,datetime('now'),datetime('now'))`, [id, parent, id]);
    await spend(exec, -amount, { categoryId: id, merchant: id });
  }
  await spend(exec, -1, { categoryId: 'lunch', accountId: 'rcard', merchant: 'Card lunch' });
  return exec;
}

const place = (id: string, parentId: string | null) => ({ moves: [{ id, parentId, sortOrder: 0 }] });

for (const [name, action, args, categoryIds, before, after] of [
  ["merging into a budget's category", 'mergeCategory', { sourceId: 'lunch', targetId: 'fun' }, ['fun'], 60, 34],
  ["merging a budget's own category away", 'mergeCategory', { sourceId: 'fun', targetId: 'sushi' }, ['fun'], 60, 55],
  ['merging out from under a budget', 'mergeCategory', { sourceId: 'lunch', targetId: 'fun' }, ['eating'], 64, 90],
  ['merging several at once', 'mergeCategories', { sourceIds: ['lunch', 'eating'], targetId: 'fun' }, ['fun'], 60, 24],
  ['moving a category in', 'updateCategory', { id: 'lunch', patch: { parentId: 'fun' } }, ['fun'], 60, 34],
  ['moving a category out', 'updateCategory', { id: 'lunch', patch: { parentId: null } }, ['eating'], 64, 90],
  ['dragging a category in', 'setCategoryOrder', place('lunch', 'fun'), ['fun'], 60, 34],
  ['dragging a category out', 'setCategoryOrder', place('lunch', null), ['eating'], 64, 90],
  ["deleting one of a budget's categories", 'deleteCategory', { id: 'fun' }, ['fun', 'lunch'], 34, 74],
  // Sushi becomes a top-level category, so it leaves the budget too.
  ["deleting a category under a budget's", 'deleteCategory', { id: 'lunch' }, ['eating'], 64, 90],
] as [string, string, Record<string, unknown>, string[], number, number][]) {
  test(`${name} refreshes the carry-over`, async () => {
    const exec = await categoryTree();
    await rolledBudget(exec, { categoryIds });
    expect(await carried(exec)).toBe(before);
    await applyMutation(exec, action, args);
    expect(await carriedInMay(exec)).toBe(after);
  });

  test(`${name} refreshes it on the spot when an amount is staged, which stays staged`, async () => {
    const exec = await categoryTree();
    await rolledBudget(exec, { categoryIds });
    await applyMutation(exec, 'updateBudget', { id: 'b', patch: { amount: 500 } });
    await applyMutation(exec, action, args);
    expect(await readBudget(exec, 'b')).toEqual({ amount: 100, carryForward: after, pendingAmount: 500, lastRolledPeriod: '2026-04-01' });
  });

  test(`${name} leaves a budget that has ended alone`, async () => {
    const exec = await categoryTree();
    await rolledBudget(exec, { categoryIds });
    await exec("UPDATE budgets SET end_date = '2026-05-31' WHERE id = 'b'");
    await applyMutation(exec, action, args);
    expect(await readBudget(exec, 'b')).toMatchObject({ carryForward: before, lastRolledPeriod: '2026-04-01' });
  });
}

test('a budget left with no category is recalculated once it is given another', async () => {
  const exec = await categoryTree();
  await rolledBudget(exec, { categoryIds: ['fun'] });
  await applyMutation(exec, 'deleteCategory', { id: 'fun' });
  expect(await carriedInMay(exec)).toBe(60);
  await applyMutation(exec, 'updateBudget', { id: 'b', patch: { categoryIds: ['fun', 'lunch'] } });
  expect(await carriedInMay(exec)).toBe(74);
});

test('one merge refreshes every budget it affects', async () => {
  const exec = await categoryTree();
  await insertBudget(exec, 'b2', { amount: 100, rollover: 1, categoryIds: ['eating'] });
  await insertBudget(exec, 'b3', { amount: 100, rollover: 1, categoryIds: ['fun'] });
  await rolledBudget(exec, { categoryIds: ['fun'] });
  await applyMutation(exec, 'mergeCategory', { sourceId: 'lunch', targetId: 'fun' });
  await rollBudgetsIfDue(exec, '2026-05-15');
  const after = await Promise.all(['b', 'b2', 'b3'].map((id) => readBudget(exec, id)));
  expect(after.map((b) => b.carryForward)).toEqual([34, 90, 34]);
});

test('a category change that moves nothing does not look at the budgets', async () => {
  const exec = await categoryTree();
  await rolledBudget(exec, { categoryIds: ['eating'] });
  let read = 0;
  const counting: Exec = (sql, bind) => {
    if (sql.includes('FROM budgets')) read++;
    return exec(sql, bind);
  };
  await applyMutation(counting, 'setCategoryOrder', place('lunch', 'eating'));
  await applyMutation(counting, 'updateCategory', { id: 'lunch', patch: { parentId: 'eating', name: 'Lunches' } });
  await applyMutation(counting, 'updateCategory', { id: 'lunch', patch: { name: 'Lunch' } });
  expect(read).toBe(0);
  await applyMutation(counting, 'setCategoryOrder', place('lunch', null));
  expect(read).toBeGreaterThan(0);
});

test("a category change counts only what the budget's accounts paid", async () => {
  const exec = await categoryTree();
  await rolledBudget(exec, { categoryIds: ['fun'], accountIds: ['rcard'] });
  expect(await carried(exec)).toBe(100);
  await applyMutation(exec, 'mergeCategory', { sourceId: 'lunch', targetId: 'fun' });
  expect(await carriedInMay(exec)).toBe(99);
});

// A recalculation counts old periods with today's limit, so it runs only where the
// closed periods count other spending than before.
for (const [name, filters, action, args] of [
  ['merges two categories the budget covers', { categoryIds: ['eating'] }, 'mergeCategory', { sourceId: 'sushi', targetId: 'lunch' }],
  ['moves a category inside the budget', { categoryIds: ['eating'] }, 'updateCategory', { id: 'sushi', patch: { parentId: 'eating' } }],
  ['concerns a category outside the budget', { categoryIds: ['eating'] }, 'deleteCategory', { id: 'fun' }],
  ['concerns spending on another account', { categoryIds: ['eating'], accountIds: ['rcard'] }, 'updateCategory', { id: 'sushi', patch: { parentId: null } }],
  ["deletes the budget's only category", { categoryIds: ['fun'] }, 'deleteCategory', { id: 'fun' }],
  ['deletes, under a budget on every category', {}, 'deleteCategory', { id: 'fun' }],
  ['merges, under a budget on every category', {}, 'mergeCategory', { sourceId: 'lunch', targetId: 'fun' }],
] as [string, Filters, string, Record<string, unknown>][]) {
  test(`a category change that ${name} leaves the carry-over alone`, async () => {
    const exec = await categoryTree();
    await rolledBudget(exec, filters);
    await exec("UPDATE budgets SET carry_forward = 7 WHERE id = 'b'");
    await applyMutation(exec, action, args);
    expect(await carriedInMay(exec)).toBe(7);
  });
}

test('a category change leaves the carry-over alone when it moves only spending from outside the closed periods', async () => {
  for (const date of ['2026-03-31', '2026-05-01']) {
    const exec = await categoryTree();
    await exec("UPDATE entries SET date = ? WHERE description = 'fun'", [date]);
    await rolledBudget(exec, { categoryIds: ['eating'] });
    await exec("UPDATE budgets SET carry_forward = 7 WHERE id = 'b'");
    await applyMutation(exec, 'mergeCategory', { sourceId: 'fun', targetId: 'eating' });
    expect(await carriedInMay(exec)).toBe(7);
  }
});
