// Every amount is stored to its own currency's precision (#926): ISO 4217 minor
// units, 0 for JPY, 2 for USD, 3 for BHD. It used to be 2 decimals whatever the
// currency, so a 1.234-dinar purchase was saved as 1.23 and a converted amount
// in a yen ledger kept two decimals of yen. Dollars are exactly as before.
// Mirrored in FinchCore's MinorUnitStorageTests.
import { test, expect } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { freshDb } from '@/backend/db/core/test-utils';
import type { Exec } from '@/backend/db/core/repo';
import { listTransactions } from '@/backend/db/queries/transactions';
import { listAccounts } from '@/backend/db/queries/accounts';
import { auditLedger, postOpening } from '@/backend/db/core/entries';
import { reconcileState } from '@/lib/reconcile';
import { accountForecast, investmentAccountTotal, monthlySpending } from '@/shared/select';
import type { AccountRow } from '@/shared/types/accounts';
import type { Tx } from '@/shared/types/transactions';
import { rollBudgetsIfDue } from '@/backend/budgets/rollover';
import { categorySpend } from '@/backend/db/queries/categories';
import { CONTRACT_SCHEMA_DDL, CONTRACT_STEPS } from '@/backend/db/core/contract.generated';
import { balanceDigitsSql } from '@/shared/currency';

const N = "datetime('now')";

/** One ledger per precision: USD (2), JPY (0), BHD (3), each with two accounts
 *  in its own currency and two categories. The yen ledger also holds a dollar
 *  card and the dollar ledger a dinar one, for amounts that are converted. Rates
 *  (USD per unit): JPY 0.0067, BHD 2.65. */
async function db(): Promise<Exec> {
  const { exec } = await freshDb();
  const ledgers: [string, string][] = [['usd', 'USD'], ['yen', 'JPY'], ['dinar', 'BHD']];
  for (const [id, ccy] of ledgers) {
    await exec(`INSERT INTO ledgers (id,name,base_currency,is_default,created_at,updated_at) VALUES (?,?,?,?,${N},${N})`,
      [id, id, ccy, id === 'usd' ? 1 : 0]);
    await exec(`INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at) VALUES (?,?,NULL,'Food','expense',0,${N},${N})`,
      [`${id}-food`, id]);
    await exec(`INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at) VALUES (?,?,NULL,'Fun','expense',1,${N},${N})`,
      [`${id}-fun`, id]);
    for (const n of [1, 2]) await account(exec, `${id}-${n}`, id, ccy);
  }
  await account(exec, 'yen-usd', 'yen', 'USD');
  await account(exec, 'usd-bhd', 'usd', 'BHD');
  await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: 'JPY', rate: 0.0067 });
  await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: 'BHD', rate: 2.65 });
  return exec;
}

async function account(exec: Exec, id: string, ledgerId: string, currency: string) {
  await exec(`INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
              VALUES (?,?,?,'cash',?,0,0,1,1,${N},${N})`, [id, ledgerId, id, currency]);
}

/** A one-category purchase on `accountId`, returning its entry id. */
async function purchase(exec: Exec, ledgerId: string, accountId: string, amount: number, extra: Record<string, unknown> = {}) {
  await applyMutation(exec, 'addTransaction', {
    ledgerId, accountId, amount, merchant: 'Shop', categoryId: `${ledgerId}-food`,
    date: '2026-05-01', skipRules: true, ...extra,
  });
  const [r] = await exec('SELECT entry_id FROM postings WHERE account_id IS NOT NULL ORDER BY rowid DESC LIMIT 1');
  return String(r.entry_id);
}

/** An entry's postings, account leg first. */
const legs = (exec: Exec, entryId: string) => exec(
  'SELECT account_id, category_id, amount, amount_base FROM postings WHERE entry_id = ? ORDER BY (account_id IS NULL), sort_order',
  [entryId]);

const balance = async (exec: Exec, accountId: string) =>
  Number((await exec('SELECT current_balance AS b FROM accounts WHERE id = ?', [accountId]))[0].b);

// --- the acceptance cases ---

test('a 1.234 BHD purchase is stored and read back as 1.234', async () => {
  const exec = await db();
  const id = await purchase(exec, 'dinar', 'dinar-1', -1.234);
  const [acct, cat] = await legs(exec, id);
  expect(acct.amount).toBe(-1.234);
  expect(acct.amount_base).toBe(-1.234);
  expect(cat.amount_base).toBe(1.234);
  const [tx] = await listTransactions(exec, { ledgerId: 'dinar' });
  expect(tx.amount).toBe(-1.234);
  expect(tx.nativeAmount).toBe(-1.234);
  expect((await listAccounts(exec, 'dinar')).find((a) => a.id === 'dinar-1')?.balance).toBe(-1.234);
});

test('a dollar purchase in a yen ledger is stored as whole yen', async () => {
  // $10.01 at 149.2537 yen to the dollar is ¥1,494.0298: ¥1,494, not ¥1,494.03.
  const exec = await db();
  const id = await purchase(exec, 'yen', 'yen-usd', -10.01);
  const [acct, cat] = await legs(exec, id);
  expect(acct.amount).toBe(-10.01);
  expect(acct.amount_base).toBe(-1494);
  expect(cat.amount_base).toBe(1494);
});

test('dollars are unchanged: a half cent rounds away from zero, a dinar card converts to cents', async () => {
  const exec = await db();
  const plain = await purchase(exec, 'usd', 'usd-1', -10.125);
  const [p] = await legs(exec, plain);
  expect(p.amount).toBe(-10.13);
  expect(p.amount_base).toBe(-10.13);
  // 1.234 BHD × 2.65 = $3.2701 → $3.27; the dinar card itself keeps its fils.
  const converted = await purchase(exec, 'usd', 'usd-bhd', -1.234);
  const [c, cat] = await legs(exec, converted);
  expect(c.amount).toBe(-1.234);
  expect(c.amount_base).toBe(-3.27);
  expect(cat.amount_base).toBe(3.27);
});

test('the balance trigger rounds to the digits the audit and the re-derive use', () => {
  // The DDL writes the CASE out (a trigger cannot call a function); this pins
  // it to the minor-units table.
  expect(CONTRACT_SCHEMA_DDL).toContain(`ROUND(current_balance + NEW.amount, ${balanceDigitsSql('currency')})`);
});

// --- the rest of the write paths ---

test('a yen amount typed with a fraction is stored as whole yen', async () => {
  const exec = await db();
  const id = await purchase(exec, 'yen', 'yen-1', -1000.4);
  const [acct, cat] = await legs(exec, id);
  expect(acct.amount).toBe(-1000);
  expect(acct.amount_base).toBe(-1000);
  expect(cat.amount_base).toBe(1000);
  expect(await balance(exec, 'yen-1')).toBe(-1000);
});

test('a dinar account balance keeps its fils across several purchases', async () => {
  // A running total rounded to the cent at each purchase drifted: -1.23, -2.46, -3.69.
  const exec = await db();
  for (let i = 0; i < 3; i++) await purchase(exec, 'dinar', 'dinar-1', -1.234, { merchant: `Shop ${i}` });
  expect(await balance(exec, 'dinar-1')).toBe(-3.702);
});

test('the balance trigger alone keeps a dinar account to the fils', async () => {
  // Written straight into the database, with no app code after it: the trigger
  // is the only thing that moves the cached balance, as it is for an import or
  // any future writer (#935).
  const exec = await db();
  await exec(`INSERT INTO entries (id,ledger_id,date,kind,status,created_at,updated_at)
              VALUES ('e-trig', 'dinar', '2026-05-01', 'expense', 'confirmed', ${N}, ${N})`);
  await exec(`INSERT INTO postings (id,entry_id,account_id,amount,currency,amount_base,exchange_rate)
              VALUES ('p-trig', 'e-trig', 'dinar-1', -1.234, 'BHD', -1.234, 1)`);
  expect(await balance(exec, 'dinar-1')).toBe(-1.234);
});

test('the balance step puts a cent-rounded dinar cache back to the fils, and the new rule keeps them', async () => {
  const exec = await db();
  await exec(`INSERT INTO entries (id,ledger_id,date,kind,status,created_at,updated_at)
              VALUES ('e-old', 'dinar', '2026-05-01', 'expense', 'confirmed', ${N}, ${N})`);
  await exec(`INSERT INTO postings (id,entry_id,account_id,amount,currency,amount_base,exchange_rate)
              VALUES ('p-old', 'e-old', 'dinar-1', -1.234, 'BHD', -1.234, 1)`);
  // What the cent-rounded rule left behind before #926.
  await exec("UPDATE accounts SET current_balance = -1.23 WHERE id = 'dinar-1'");
  const step = CONTRACT_STEPS.find((s) => s.sql?.includes('DROP TRIGGER IF EXISTS tr_post_balance'));
  expect(step).toBeDefined();
  await exec(step!.sql!);
  expect(await balance(exec, 'dinar-1')).toBe(-1.234);
  // A posting after the step keeps its fils from the trigger alone.
  await exec(`INSERT INTO entries (id,ledger_id,date,kind,status,created_at,updated_at)
              VALUES ('e-new', 'dinar', '2026-05-01', 'expense', 'confirmed', ${N}, ${N})`);
  await exec(`INSERT INTO postings (id,entry_id,account_id,amount,currency,amount_base,exchange_rate)
              VALUES ('p-new', 'e-new', 'dinar-1', -0.001, 'BHD', -0.001, 1)`);
  expect(await balance(exec, 'dinar-1')).toBe(-1.235);
});

test('a dinar opening balance keeps its fils', async () => {
  const exec = await db();
  await postOpening(exec, { ledgerId: 'dinar', accountId: 'dinar-2', amount: 12.345, date: '2026-01-01' });
  expect(await balance(exec, 'dinar-2')).toBe(12.345);
});

test('a dinar balance adjustment keeps its fils', async () => {
  const exec = await db();
  await purchase(exec, 'dinar', 'dinar-1', -1.234);
  await applyMutation(exec, 'adjustAccountBalance', { accountId: 'dinar-1', targetBalance: -5.555, date: '2026-05-02' });
  const [adj] = await exec(
    "SELECT p.amount FROM postings p JOIN entries e ON e.id = p.entry_id WHERE e.kind = 'adjustment' AND p.account_id = 'dinar-1'");
  expect(adj.amount).toBe(-4.321);
  expect(await balance(exec, 'dinar-1')).toBe(-5.555);
});

test('a dinar reconcile posts a one-fils adjustment', async () => {
  const exec = await db();
  await purchase(exec, 'dinar', 'dinar-1', -1.234, { cleared: true });
  await applyMutation(exec, 'reconcileAccount', {
    accountId: 'dinar-1', statementBalance: -1.235, statementDate: '2026-05-31', postAdjustment: true,
  });
  const [adj] = await exec(
    "SELECT p.amount FROM postings p JOIN entries e ON e.id = p.entry_id WHERE e.kind = 'adjustment' AND p.account_id = 'dinar-1'");
  expect(adj.amount).toBe(-0.001);
  expect(await balance(exec, 'dinar-1')).toBe(-1.235);
});

test('a dinar split keeps its fils', async () => {
  const exec = await db();
  const id = await purchase(exec, 'dinar', 'dinar-1', -1.234);
  await applyMutation(exec, 'setTransactionSplits', {
    id, splits: [{ categoryId: 'dinar-food', amount: -0.611 }, { categoryId: 'dinar-fun', amount: -0.623 }],
  });
  const cats = (await legs(exec, id)).slice(1).map((l) => l.amount_base);
  expect(cats).toEqual([0.611, 0.623]);
});

test('a dinar split, rescaled by a new amount, keeps its fils', async () => {
  const exec = await db();
  const id = await purchase(exec, 'dinar', 'dinar-1', -1.234);
  await applyMutation(exec, 'setTransactionSplits', {
    id, splits: [{ categoryId: 'dinar-food', amount: -0.617 }, { categoryId: 'dinar-fun', amount: -0.617 }],
  });
  await applyMutation(exec, 'updateTransaction', { id, patch: { amount: -2.469 } });
  const [acct, ...cats] = await legs(exec, id);
  expect(acct.amount).toBe(-2.469);
  // 0.617 / 1.234 of 2.469 is 1.2345 each: one takes 1.235 and the other the rest.
  expect(cats.map((l) => l.amount_base).sort()).toEqual([1.234, 1.235]);
});

test('a dinar transfer, rescaled from one side, keeps its fils and needs no FX leg', async () => {
  const exec = await db();
  await applyMutation(exec, 'createTransfer', {
    fromAccountId: 'dinar-1', toAccountId: 'dinar-2', fromAmount: 1.234, date: '2026-05-01',
  });
  const [t] = await exec("SELECT id FROM entries WHERE kind = 'transfer'");
  await applyMutation(exec, 'updateTransfer', { id: String(t.id), patch: { fromAmount: 2.468 } });
  const rows = await legs(exec, String(t.id));
  expect(rows.map((l) => [l.amount, l.amount_base])).toEqual([[-2.468, -2.468], [2.468, 2.468]]);
  expect(await balance(exec, 'dinar-2')).toBe(2.468);
});

test('a transfer into a dinar ledger converts to fils', async () => {
  // $10.00 → 10 / 2.65 = 3.77358… BHD: 3.774, not 3.77.
  const exec = await db();
  await account(exec, 'dinar-usd', 'dinar', 'USD');
  await applyMutation(exec, 'createTransfer', {
    fromAccountId: 'dinar-usd', toAccountId: 'dinar-1', fromAmount: 10, date: '2026-05-01',
  });
  const [t] = await exec("SELECT id FROM entries WHERE kind = 'transfer'");
  const rows = await legs(exec, String(t.id));
  expect(rows.map((l) => [l.amount, l.amount_base])).toEqual([[-10, -3.774], [3.774, 3.774]]);
});

/** The fx residue leg of an entry, if any, and Σ amount_base (balanced = 0). */
async function residue(exec: Exec, entryId: string) {
  const [fx] = await exec(
    "SELECT p.amount_base FROM postings p JOIN categories c ON c.id = p.category_id WHERE p.entry_id = ? AND c.system = 'fx'", [entryId]);
  const [sum] = await exec('SELECT SUM(amount_base) AS s FROM postings WHERE entry_id = ?', [entryId]);
  return { fx: fx ? Number(fx.amount_base) : null, sum: Number(sum.s) };
}

test('a dinar ledger keeps a one-fils fx residue as its own leg, so the entry balances', async () => {
  // $10.00 → 3.774 BHD out; €9.21 × 1.087 / 2.65 = 3.778 BHD in: 4 fils of fx.
  const exec = await db();
  await account(exec, 'dinar-usd', 'dinar', 'USD');
  await account(exec, 'dinar-eur', 'dinar', 'EUR');
  await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: 'EUR', rate: 1.087 });
  await applyMutation(exec, 'createTransfer', {
    fromAccountId: 'dinar-usd', toAccountId: 'dinar-eur', fromAmount: 10, toAmount: 9.21, date: '2026-05-01',
  });
  const [t] = await exec("SELECT id FROM entries WHERE kind = 'transfer'");
  const r = await residue(exec, String(t.id));
  expect(r.fx).toBe(-0.004);
  expect(Math.abs(r.sum)).toBeLessThan(1e-9);
});

test('a transfer leg with no rate is valued from its partner to the fils', async () => {
  // KRW has no rate (and no fallback): the won side is worth what $10.00 is, 3.774 BHD.
  const exec = await db();
  await account(exec, 'dinar-usd', 'dinar', 'USD');
  await account(exec, 'dinar-krw', 'dinar', 'KRW');
  await applyMutation(exec, 'createTransfer', {
    fromAccountId: 'dinar-usd', toAccountId: 'dinar-krw', fromAmount: 10, toAmount: 13700, date: '2026-05-01',
  });
  const [t] = await exec("SELECT id FROM entries WHERE kind = 'transfer'");
  const rows = await legs(exec, String(t.id));
  expect(rows.map((l) => l.amount_base)).toEqual([-3.774, 3.774]);
  expect((await residue(exec, String(t.id))).fx).toBeNull();
});

test('a rule that splits a dinar purchase keeps each share to the fils', async () => {
  const exec = await db();
  await applyMutation(exec, 'createRule', {
    id: 'r1', ledgerId: 'dinar', condition: { field: 'merchant', op: 'contains', value: 'souq' },
    actions: [{ type: 'split', splits: [{ fraction: 0.5, categoryId: 'dinar-food' }, { fraction: 0.5, categoryId: 'dinar-fun' }] }],
  });
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'dinar', accountId: 'dinar-1', amount: -1.235, merchant: 'Souq', categoryId: 'dinar-food', date: '2026-05-01',
  });
  const [r] = await exec('SELECT entry_id FROM postings WHERE account_id IS NOT NULL ORDER BY rowid DESC LIMIT 1');
  const cats = (await legs(exec, String(r.entry_id))).slice(1).map((l) => Number(l.amount_base)).sort();
  expect(cats).toEqual([0.617, 0.618]);
});

test('moving a converted dinar purchase to a new date re-values it to the fils, with no fx leg', async () => {
  // $10.00 at 2.60 is 3.846 BHD (it was 3.774 at 2.65); the category leg follows exactly.
  const exec = await db();
  await account(exec, 'dinar-usd', 'dinar', 'USD');
  const id = await purchase(exec, 'dinar', 'dinar-usd', -10);
  await applyMutation(exec, 'setExchangeRate', { date: '2026-05-10', currency: 'BHD', rate: 2.6 });
  const [p] = await exec("SELECT id FROM postings WHERE entry_id = ? AND account_id IS NOT NULL", [id]);
  await applyMutation(exec, 'updateTransaction', { id: String(p.id), patch: { date: '2026-05-15' } });
  const rows = await legs(exec, id);
  expect(rows.map((l) => l.amount_base)).toEqual([-3.846, 3.846]);
  expect((await residue(exec, id)).fx).toBeNull();
});

test('changing a dollar ledger to a dinar base converts its figures to the fils', async () => {
  // $10.01 / 2.65 = 3.7774 BHD: 3.777 on both legs, so no fx leg.
  const exec = await db();
  await purchase(exec, 'usd', 'usd-1', -10.01);
  await applyMutation(exec, 'changeLedgerBase', { ledgerId: 'usd', newBase: 'BHD' });
  const [r] = await exec("SELECT entry_id FROM postings WHERE account_id = 'usd-1'");
  const rows = await legs(exec, String(r.entry_id));
  expect(rows.map((l) => l.amount_base)).toEqual([-3.777, 3.777]);
  expect((await residue(exec, String(r.entry_id))).fx).toBeNull();
});

test('a dinar budget carries its leftover forward to the fils (web rollover)', async () => {
  const exec = await db();
  await exec(
    `INSERT INTO budgets (id, ledger_id, name, kind, amount, carry_forward, frequency, start_date, is_recurring,
       rollover, rollover_limit, account_ids, category_ids, warning_pct, created_at, updated_at)
     VALUES ('b', 'dinar', 'b', 'expense', 10, 0, 'monthly', '2026-04-01', 1, 1, NULL, NULL, '["dinar-food"]', 80, ${N}, ${N})`);
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'dinar', accountId: 'dinar-1', amount: -1.234, merchant: 'Shop', categoryId: 'dinar-food',
    date: '2026-04-05', skipRules: true,
  });
  await rollBudgetsIfDue(exec, '2026-05-15');
  const [b] = await exec("SELECT carry_forward FROM budgets WHERE id = 'b'");
  expect(b.carry_forward).toBe(8.766);
});

test('a dinar ledger\'s category spend keeps the fils (web query)', async () => {
  const exec = await db();
  await purchase(exec, 'dinar', 'dinar-1', -1.234, { merchant: 'A' });
  await purchase(exec, 'dinar', 'dinar-1', -1.234, { merchant: 'B' });
  expect((await categorySpend(exec, 'dinar'))['dinar-food']).toBe(2.468);
});

// --- the audit agrees with a balance kept to the fils ---

test('the audit finds nothing wrong with dinar balances ending in a half cent', async () => {
  // -0.125 and -15.955 are exact in fils; rounded to cents they are a cent off
  // (-0.13, -15.96), which the balance-drift check used to report.
  const exec = await db();
  await purchase(exec, 'dinar', 'dinar-1', -0.125);
  await purchase(exec, 'dinar', 'dinar-2', -15.955);
  expect(await balance(exec, 'dinar-1')).toBe(-0.125);
  expect(await balance(exec, 'dinar-2')).toBe(-15.955);
  expect(await auditLedger(exec)).toEqual([]);
  expect(await auditLedger(exec, 'dinar')).toEqual([]);
});

test('the audit still reports a dinar balance one fils off', async () => {
  const exec = await db();
  await purchase(exec, 'dinar', 'dinar-1', -0.125);
  await exec("UPDATE accounts SET current_balance = -0.126 WHERE id = 'dinar-1'");
  expect((await auditLedger(exec, 'dinar')).map((p) => p.detail)).toEqual(['account dinar-1: cached -0.126 vs derived -0.125']);
});

// --- what the screens read: selectors over dinar figures keep the fils ---

const dinarAccount = (over: Partial<AccountRow> = {}): AccountRow => ({
  id: 'a', ledgerId: 'dinar', name: 'A', type: 'cash', currency: 'BHD', balance: -1.234, openingBalance: -1.234,
  openingBalanceBase: -1.234, groupId: null, groupName: null, includeInNetWorth: 1, isActive: true,
  color: null, sortOrder: 0, lastReconciledAt: null, lastReconciledBalance: null, archivedAt: null, ...over,
});

test('reconcileState: a dinar account one fils off its statement is not balanced, and says so in fils', () => {
  const s = reconcileState(dinarAccount(), [], -1.235);
  expect(s.clearedBalance).toBe(-1.234);
  expect(s.statementBalance).toBe(-1.235);
  expect(s.difference).toBe(-0.001);
  expect(s.balanced).toBe(false);
});

test('monthlySpending: two 1.234-dinar purchases make 2.468', () => {
  const tx = (id: string): Tx => ({ id, merchant: 'm', category: 'food', amount: -1.234, account: 'a', date: '2026-05-01', pending: false, ledgerId: 'dinar' });
  expect(monthlySpending([tx('1'), tx('2')], 'dinar', '2026-05', 1)[0].v).toBe(2.468);
});

test('accountForecast and investmentAccountTotal keep a dinar balance to the fils', () => {
  const f = accountForecast(dinarAccount(), [], '2026-06-01', 3);
  expect([f.startingBalance, f.endingBalance, f.trough.balance]).toEqual([-1.234, -1.234, -1.234]);
  expect(investmentAccountTotal(dinarAccount({ type: 'investment' }), [])).toBe(-1.234);
});
