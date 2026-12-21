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
// (the seal trigger rounds to 2 decimals and would refuse a 0.01 yen leftover).
// Mirrored in FinchCore's SameCurrencyTransferTests.
import { test, expect } from 'bun:test';
import { applyMutation } from '@/lib/db/mutate';
import { freshDb } from '@/lib/db/core/test-utils';
import type { Exec } from '@/lib/db/core/repo';
import { auditLedger, ensureSystemCategories, recomputeAccountFromPostings } from '@/lib/db/core/entries';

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
  const id = await storedYenApart(exec, 1000.49, 1000.5);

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
