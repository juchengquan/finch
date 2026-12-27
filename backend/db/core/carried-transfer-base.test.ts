// A carried rebuild must keep a legacy off-precision transfer's base figures
// consistent with its amounts (#944).
//
// A pre-#926 yen transfer can be stored at the cent: −1000.49 / +1000.50, with
// the cent as an fx leg. A rebuild that carries the amounts through (a date edit,
// a base change, a note edit on iOS) used to round each leg's base figure to the
// yen while keeping its amount at the cent, so I9 (`amount == amount_base` in the
// base currency) failed and the audit reported `base-identity`. Changing a
// ledger's base away and back then failed with `error.ledger.recomputeFailed`.
//
// The fix: a carried leg whose currency IS the ledger base keeps `amount_base`
// equal to its amount (rate 1), and a carried rebuild books the exact residue
// (the seal trigger rounds to 2 decimals and would refuse a 0.01 yen leftover). A
// foreign leg keeps the base figure it was stored with too: a transfer's (#1097), and any
// other's (#1100).
// Mirrored in FinchCore's CarriedTransferBaseTests, SameCurrencyTransferTests and
// LegacyForeignExpenseTests.
import { test, expect } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { freshDb } from '@/backend/db/core/test-utils';
import type { Exec } from '@/backend/db/core/repo';
import { auditLedger, ensureSystemCategories, postEntry, recomputeAccountFromPostings } from '@/backend/db/core/entries';

const N = "datetime('now')";

/** A dollar and a yen ledger, two accounts each in its own currency. */
async function db(): Promise<Exec> {
  const { exec } = await freshDb();
  for (const [id, ccy] of [['usd', 'USD'], ['jpy', 'JPY']] as const) {
    await exec(`INSERT INTO ledgers (id,name,base_currency,is_default,created_at,updated_at) VALUES (?,?,?,?,${N},${N})`,
      [id, id, ccy, id === 'usd' ? 1 : 0]);
    for (const n of [1, 2]) {
      await exec(`INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
                  VALUES (?,?,?,'cash',?,0,0,1,1,${N},${N})`, [`${id}-${n}`, id, `${id}-${n}`, ccy]);
    }
  }
  // A foreign-currency account in the yen ledger, with no rate on or before the
  // transfer's date (a later row stops the static fallback from applying).
  await exec(`INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
              VALUES ('jpy-eur','jpy','jpy-eur','cash','EUR',0,0,1,1,${N},${N})`);
  return exec;
}

const transfer = (exec: Exec, ledger: string, fromAmount: number) =>
  applyMutation(exec, 'createTransfer', { fromAccountId: `${ledger}-1`, toAccountId: `${ledger}-2`, fromAmount, date: '2026-05-01' });

/** The last transfer's id and every posting as [amount, amount_base, currency]. */
async function lastTransfer(exec: Exec) {
  const [t] = await exec("SELECT id FROM entries WHERE kind = 'transfer' ORDER BY rowid DESC LIMIT 1");
  const rows = await exec('SELECT amount, amount_base, currency FROM postings WHERE entry_id = ? ORDER BY sort_order', [String(t.id)]);
  return { id: String(t.id), legs: rows.map((r) => [Number(r.amount), Number(r.amount_base), String(r.currency)]) };
}

/** A yen transfer stored the way the older code could save it: the two account
 *  legs a cent apart, kept to the cent whatever the currency, with the cent
 *  booked as an fx leg. The yen has no minor unit, so no write path saves this
 *  now — it is built by rewriting a posted transfer's legs. */
async function storedYenApart(exec: Exec, out: number, into: number) {
  await transfer(exec, 'jpy', out);
  const { id } = await lastTransfer(exec);
  const sys = await ensureSystemCategories(exec, 'jpy');
  await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [id]);
  await exec('UPDATE postings SET amount = ?, amount_base = ? WHERE entry_id = ? AND account_id IS NOT NULL AND amount > 0', [into, into, id]);
  await exec('UPDATE postings SET amount = ?, amount_base = ? WHERE entry_id = ? AND account_id IS NOT NULL AND amount < 0', [-out, -out, id]);
  const fx = out - into;
  await exec(`INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
              VALUES (?,?,NULL,?,?,?,?,1,2)`, [`${id}-fx`, id, sys.fx, fx, 'JPY', fx]);
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [id]);
  for (const a of ['jpy-1', 'jpy-2']) await recomputeAccountFromPostings(exec, a);
  return id;
}

const codes = async (exec: Exec) => (await auditLedger(exec, 'jpy')).map((p) => p.code);

test('a legacy yen transfer survives a date edit with a clean audit', async () => {
  const exec = await db();
  const id = await storedYenApart(exec, 1000.49, 1000.5);
  await applyMutation(exec, 'updateTransfer', { id, patch: { date: '2026-05-02' } });

  // The amounts are untouched, each base figure equals its amount, and the cent
  // rides as an fx leg (sub-minor in yen, but it is what keeps the entry exact).
  const { legs } = await lastTransfer(exec);
  expect(legs.filter((l) => l[2] === 'JPY').map((l) => l[0])).toEqual([-1000.49, 1000.5, -0.01]);
  expect(legs.every(([amount, base]) => amount === base)).toBe(true);
  expect(await codes(exec)).toEqual([]);
});

test("a legacy yen transfer survives a base change away and back", async () => {
  const exec = await db();
  await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: 'EUR', rate: 1.087 });
  await storedYenApart(exec, 1000.49, 1000.5);

  await applyMutation(exec, 'changeLedgerBase', { ledgerId: 'jpy', newBase: 'EUR' });
  expect(await codes(exec)).toEqual([]);

  await applyMutation(exec, 'changeLedgerBase', { ledgerId: 'jpy', newBase: 'JPY' });
  const [l] = await exec('SELECT base_currency AS c FROM ledgers WHERE id = ?', ['jpy']);
  expect(String(l.c)).toBe('JPY');
  expect((await lastTransfer(exec)).legs.filter((l) => l[2] === 'JPY').map((l) => l[0])).toEqual([-1000.49, 1000.5, -0.01]);
  expect(await codes(exec)).toEqual([]);
});

test('a note-only edit leaves the legacy yen transfer untouched and the audit clean', async () => {
  const exec = await db();
  const id = await storedYenApart(exec, 1000.49, 1000.5);
  await applyMutation(exec, 'updateTransfer', { id, patch: { note: 'rent deposit' } });
  // Web's updateTransfer rebuilds only on amounts or a date, so the stored legs
  // (including the original cent fx leg, with its float dust) are unchanged.
  expect((await lastTransfer(exec)).legs.filter((l) => l[2] === 'JPY').map((l) => Math.round(Number(l[0]) * 100) / 100)).toEqual([-1000.49, 1000.5, -0.01]);
  expect(await codes(exec)).toEqual([]);
});

test('a precision-clean transfer gets no sub-minor fx leg on a date edit', async () => {
  const exec = await db();
  await transfer(exec, 'usd', 10);
  const id = (await lastTransfer(exec)).id;
  await applyMutation(exec, 'updateTransfer', { id, patch: { date: '2026-05-02' } });
  expect((await lastTransfer(exec)).legs.length).toBe(2);
  expect(await codes(exec)).toEqual([]);
});

/** A JPY ledger transfer to an unrated EUR account, stored the legacy way:
 *  the JPY side at −1000.49 against a whole-yen −1000 base, the EUR side
 *  +7.11 valued at the partner's whole-yen 1000. A EUR rate exists, but only
 *  after the transfer's date, so the EUR leg has no rate on or before it. */
async function storedPartnerValuedApart(exec: Exec) {
  await applyMutation(exec, 'setExchangeRate', { date: '2026-06-01', currency: 'EUR', rate: 1.087 });
  await applyMutation(exec, 'createTransfer', { fromAccountId: 'jpy-1', toAccountId: 'jpy-eur', fromAmount: 1000, toAmount: 7.11, date: '2026-05-01' });
  const { id } = await lastTransfer(exec);
  await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [id]);
  await exec("UPDATE postings SET amount = -1000.49, amount_base = -1000 WHERE entry_id = ? AND account_id = 'jpy-1'", [id]);
  await exec("UPDATE postings SET amount = 7.11, amount_base = 1000 WHERE entry_id = ? AND account_id = 'jpy-eur'", [id]);
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [id]);
  for (const a of ['jpy-1', 'jpy-eur']) await recomputeAccountFromPostings(exec, a);
  return id;
}

test('a date edit of a partner-valued legacy transfer keeps no fx leg (updateTransfer)', async () => {
  const exec = await db();
  const id = await storedPartnerValuedApart(exec);
  await applyMutation(exec, 'updateTransfer', { id, patch: { date: '2026-05-02' } });

  // Both legs only: the unrated EUR leg is worth exactly the JPY leg's exact
  // base (1000.49), not a whole-yen 1000 that would leave a +0.49 fx leg.
  const { legs } = await lastTransfer(exec);
  expect(legs).toEqual([[-1000.49, -1000.49, 'JPY'], [7.11, 1000.49, 'EUR']]);
  expect(await codes(exec)).toEqual([]);
});

test('a date edit of a partner-valued legacy transfer through updateTransaction keeps no fx leg', async () => {
  const exec = await db();
  const id = await storedPartnerValuedApart(exec);
  await applyMutation(exec, 'updateTransaction', { id, patch: { date: '2026-05-02' } });

  const { legs } = await lastTransfer(exec);
  expect(legs).toEqual([[-1000.49, -1000.49, 'JPY'], [7.11, 1000.49, 'EUR']]);
  expect(await codes(exec)).toEqual([]);
});

test('a date edit of a legacy yen expense keeps its cent and no fx leg', async () => {
  const exec = await db();
  await exec(`INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at)
              VALUES ('jpy-food','jpy',NULL,'Food','expense',0,${N},${N})`);
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'jpy', accountId: 'jpy-1', amount: -5, merchant: 'Shop', categoryId: 'jpy-food', date: '2026-05-01', skipRules: true,
  });
  const [row] = await exec("SELECT id FROM entries WHERE kind = 'expense' ORDER BY rowid DESC LIMIT 1");
  const id = String(row.id);
  // Rewrite to the legacy shape: account and category both at −1000.49 / +1000.49.
  await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [id]);
  await exec("UPDATE postings SET amount = -1000.49, amount_base = -1000.49 WHERE entry_id = ? AND account_id IS NOT NULL", [id]);
  await exec("UPDATE postings SET amount = 1000.49, amount_base = 1000.49 WHERE entry_id = ? AND account_id IS NULL", [id]);
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [id]);
  await recomputeAccountFromPostings(exec, 'jpy-1');

  await applyMutation(exec, 'updateTransaction', { id, patch: { date: '2026-05-02' } });
  const rows = await exec('SELECT account_id, amount, amount_base, currency FROM postings WHERE entry_id = ? ORDER BY sort_order', [id]);
  expect(rows.map((r) => [r.account_id == null ? 'category' : String(r.account_id), Number(r.amount), Number(r.amount_base), String(r.currency)]))
    .toEqual([['jpy-1', -1000.49, -1000.49, 'JPY'], ['category', 1000.49, 1000.49, 'JPY']]);
  expect(await codes(exec)).toEqual([]);
});

/** An entry's postings as [account or 'category', amount, amount_base]. */
const legsOf = async (exec: Exec, id: string) =>
  (await exec('SELECT account_id, amount, amount_base FROM postings WHERE entry_id = ? ORDER BY sort_order', [id]))
    .map((r) => [r.account_id == null ? 'category' : String(r.account_id), Number(r.amount), Number(r.amount_base)]);

/** The yen ledger with a dollar account, and a dollar rate from before the entries' date:
 *  the dollar leg is pinned, not valued from its partner. */
async function yenWithDollars(): Promise<Exec> {
  const exec = await db();
  await exec(`INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
              VALUES ('jpy-usd','jpy','jpy-usd','cash','USD',0,0,1,1,${N},${N})`);
  await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: 'JPY', rate: 0.0064 });
  return exec;
}

/** Rewrites an entry of USD -10 to the legacy shape: worth 1562.53 yen on both sides, in a
 *  ledger that has no smaller unit than the yen. */
async function storeAtTheCent(exec: Exec, id: string) {
  await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [id]);
  await exec("UPDATE postings SET amount = -10, amount_base = -1562.53, exchange_rate = 156.253 WHERE entry_id = ? AND account_id = 'jpy-usd'", [id]);
  await exec("UPDATE postings SET amount = 1562.53, amount_base = 1562.53, exchange_rate = 1 WHERE entry_id = ? AND account_id IS NOT 'jpy-usd'", [id]);
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [id]);
  for (const a of ['jpy-usd', 'jpy-1']) await recomputeAccountFromPostings(exec, a);
}

async function storedDollarSide(exec: Exec) {
  await applyMutation(exec, 'createTransfer', { fromAccountId: 'jpy-usd', toAccountId: 'jpy-1', fromAmount: 10, toAmount: 1563, date: '2026-05-01' });
  const { id } = await lastTransfer(exec);
  await storeAtTheCent(exec, id);
  return id;
}

for (const [how, action, args] of [
  ['updateTransfer', 'updateTransfer', { patch: { date: '2026-05-02' } }],
  ['the transaction view', 'editTransaction', { transfer: { date: '2026-05-02' } }],
] as const) {
  test(`a date edit of a legacy yen-ledger transfer keeps its dollar leg's base and books no fx leg (${how})`, async () => {
    const exec = await yenWithDollars();
    const id = await storedDollarSide(exec);
    const legacy = [['jpy-usd', -10, -1562.53], ['jpy-1', 1562.53, 1562.53]];
    expect(await legsOf(exec, id)).toEqual(legacy); // it really is stored that way
    await applyMutation(exec, action, { id, ...args } as never);
    expect(await legsOf(exec, id)).toEqual(legacy);
    const [entry] = await exec('SELECT date FROM entries WHERE id = ?', [id]);
    expect(String(entry.date)).toBe('2026-05-02');
    expect(await codes(exec)).toEqual([]);
  });
}

test('a new transfer is still rounded: only a stored figure is kept at the cent', async () => {
  const exec = await yenWithDollars();
  const posted = await postEntry(exec, {
    ledgerId: 'jpy', date: '2026-05-01', description: 'Transfer', kind: 'transfer', skipRules: true,
    legs: [
      { accountId: 'jpy-usd', amount: -10, amountBase: -1562.53, exchangeRate: 156.253 },
      { accountId: 'jpy-1', amount: 1562.53, amountBase: 1562.53, exchangeRate: 1 },
    ],
  });
  expect(await legsOf(exec, posted!.entryId)).toEqual([['jpy-usd', -10, -1563], ['jpy-1', 1563, 1563]]);
});

/** A dollar expense in the yen ledger, stored at the cent: -10 dollars, worth 1562.53 yen on
 *  both sides. */
const AT_THE_CENT = [['jpy-usd', -10, -1562.53], ['category', 1562.53, 1562.53]];
async function storedDollarExpense(): Promise<{ exec: Exec; id: string }> {
  const exec = await yenWithDollars();
  for (const c of ['food', 'fun']) {
    await exec(`INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at)
                VALUES (?,'jpy',NULL,?,'expense',0,${N},${N})`, [`jpy-${c}`, c]);
  }
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'jpy', accountId: 'jpy-usd', amount: -10, merchant: 'Market', categoryId: 'jpy-food', date: '2026-05-01', skipRules: true,
  });
  const [row] = await exec("SELECT id FROM entries WHERE kind = 'expense' ORDER BY rowid DESC LIMIT 1");
  const id = String(row.id);
  await storeAtTheCent(exec, id);
  expect(await legsOf(exec, id)).toEqual(AT_THE_CENT); // it really is stored that way
  return { exec, id };
}
const categoriesOf = async (exec: Exec, id: string) =>
  (await exec('SELECT category_id FROM postings WHERE entry_id = ? AND account_id IS NULL ORDER BY sort_order', [id])).map((r) => r.category_id);
const market = { field: 'merchant', op: 'contains', value: 'market' };
async function applyRule(exec: Exec, actions: unknown[]) {
  await applyMutation(exec, 'createRule', { id: 'r1', ledgerId: 'jpy', name: 'Market', condition: market, actions } as never);
  await applyMutation(exec, 'backfillRule', { id: 'r1' } as never);
}

// The category is what changes, not the money (#1100; finch-ios #43).
for (const [how, change, category] of [
  ['in bulk', (exec, id) => applyMutation(exec, 'bulkRecategorize', { ids: [id], categoryId: 'jpy-fun' }), 'jpy-fun'],
  ['by itself', (exec, id) => applyMutation(exec, 'updateTransaction', { id, patch: { category: 'jpy-fun' } }), 'jpy-fun'],
  ['by a rule', (exec) => applyRule(exec, [{ type: 'set_category', categoryId: 'jpy-fun' }]), 'jpy-fun'],
  ['by taking its splits off', (exec, id) => applyMutation(exec, 'setTransactionSplits', { id, splits: [] }), null],
] as [string, (exec: Exec, id: string) => Promise<unknown>, string | null][]) {
  test(`changing the category of a legacy yen-ledger dollar expense keeps its figures and books no fx leg: ${how}`, async () => {
    const { exec, id } = await storedDollarExpense();
    await change(exec, id);
    expect(await categoriesOf(exec, id)).toEqual([category]);
    expect(await legsOf(exec, id)).toEqual(AT_THE_CENT);
    expect(await codes(exec)).toEqual([]);
  });
}

const SPLIT = [['jpy-usd', -10, -1562.53], ['category', 1000, 1000], ['category', 562.53, 562.53]];
for (const [how, split] of [
  ['by hand', (exec, id) => applyMutation(exec, 'setTransactionSplits', {
    id, splits: [{ categoryId: 'jpy-food', amount: 6.4 }, { categoryId: 'jpy-fun', amount: 3.6 }],
  })],
  ['by a rule', (exec) => applyRule(exec, [{ type: 'split', splits: [{ categoryId: 'jpy-food', fraction: 0.64 }, { categoryId: 'jpy-fun', fraction: 0.36 }] }])],
] as [string, (exec: Exec, id: string) => Promise<unknown>][]) {
  test(`splitting such an expense keeps its account side, and its last part takes the exact rest: ${how}`, async () => {
    const { exec, id } = await storedDollarExpense();
    await split(exec, id);
    expect(await categoriesOf(exec, id)).toEqual(['jpy-food', 'jpy-fun']);
    expect(await legsOf(exec, id)).toEqual(SPLIT);
    expect(await codes(exec)).toEqual([]);
    // Once split, a category sent with the rest of the form changes no figure either.
    await applyMutation(exec, 'updateTransaction', { id, patch: { category: 'jpy-fun', note: 'x' } });
    expect(await categoriesOf(exec, id)).toEqual(['jpy-food', 'jpy-fun']);
    expect(await legsOf(exec, id)).toEqual(SPLIT);
    expect(await codes(exec)).toEqual([]);
  });
}

test('a new amount on such an expense is rounded to the yen on every side, split or not', async () => {
  for (const split of [false, true]) {
    const { exec, id } = await storedDollarExpense();
    if (split) await applyMutation(exec, 'setTransactionSplits', { id, splits: [{ categoryId: 'jpy-food', amount: 6.4 }, { categoryId: 'jpy-fun', amount: 3.6 }] });
    await applyMutation(exec, 'updateTransaction', { id, patch: { amount: -20.01 } });
    const legs = await legsOf(exec, id);
    expect(legs.map(([side]) => side)).toEqual(['jpy-usd', ...(split ? ['category', 'category'] : ['category'])]);
    expect(legs[0][1]).toBe(-20.01);
    expect(legs.every((l) => Number.isInteger(l[2]))).toBe(true);
    expect(legs.reduce((sum, l) => sum + Number(l[2]), 0)).toBe(0);
    expect(await codes(exec)).toEqual([]);
  }
});

test('a typed amount with many decimals is rounded once, the same on both sides', async () => {
  const exec = await db();
  await applyMutation(exec, 'addTransaction', { ledgerId: 'usd', accountId: 'usd-1', amount: -5, merchant: 'Shop', categoryId: null, date: '2026-05-01', skipRules: true } as never);
  const [row] = await exec("SELECT id FROM entries WHERE kind = 'expense' ORDER BY rowid DESC LIMIT 1");
  await applyMutation(exec, 'updateTransaction', { id: String(row.id), patch: { amount: -10.0049999 } });
  expect(await legsOf(exec, String(row.id))).toEqual([['usd-1', -10, -10], ['category', 10, 10]]);
});

test('an adjustment stored at the cent keeps its figures through a form save that changes no money', async () => {
  const { exec, id } = await storedDollarExpense();
  const [adjustment] = await exec("SELECT id FROM categories WHERE ledger_id = 'jpy' AND system = 'adjustment'");
  const equity = adjustment ? String(adjustment.id) : (await ensureSystemCategories(exec, 'jpy')).adjustment;
  await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [id]);
  await exec('UPDATE postings SET category_id = ? WHERE entry_id = ? AND account_id IS NULL', [equity, id]);
  await exec("UPDATE entries SET kind = 'adjustment', sealed = 1 WHERE id = ?", [id]);
  await applyMutation(exec, 'updateTransaction', { id, patch: { amount: -10, category: null, note: 'x' } });
  expect(await legsOf(exec, id)).toEqual(AT_THE_CENT);
  expect(await codes(exec)).toEqual([]);
});

test('moving a rated transfer to a date before its first rate row keeps its pinned legs', async () => {
  const exec = await db();
  await exec(`INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
              VALUES ('usd-eur','usd','usd-eur','cash','EUR',0,0,1,1,${N},${N})`);
  // The only EUR rate is on the transfer's own date; moving the date earlier
  // must not treat the rated EUR leg as unrated and re-pair it from USD.
  await applyMutation(exec, 'setExchangeRate', { date: '2026-05-01', currency: 'EUR', rate: 0.9 });
  await applyMutation(exec, 'createTransfer', { fromAccountId: 'usd-1', toAccountId: 'usd-eur', fromAmount: 100, toAmount: 92.6, date: '2026-05-01' });
  const before = await lastTransfer(exec);
  expect(before.legs.length).toBe(3);
  await applyMutation(exec, 'updateTransfer', { id: before.id, patch: { date: '2026-03-01' } });
  const after = await lastTransfer(exec);
  expect(after.legs).toEqual(before.legs);
  expect(await codes(exec)).toEqual([]);
});
