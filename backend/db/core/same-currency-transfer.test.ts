// A same-currency transfer's two sides are compared as they will be stored (#928):
// each rounded to its currency's minor units (#926) first, then they must be
// equal. They used to be compared as typed, within a flat 0.005, so 10.004 out
// and 10.006 in passed and were saved as 10.00 and 10.01; and a dinar 1.234 out,
// 1.230 in passed and was saved with a 0.004 fx leg.
// Mirrored in FinchCore's SameCurrencyTransferTests.
import { test, expect } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { freshDb } from '@/backend/db/core/test-utils';
import type { Exec } from '@/backend/db/core/repo';
import { ensureSystemCategories, postEntry, postTransfer, rebuildEntry, recomputeAccountFromPostings } from '@/backend/db/core/entries';
import { roundToMinorUnits } from '@/shared/round';

const N = "datetime('now')";

/** A dollar, a dinar and a yen ledger, two accounts each in its own currency. */
async function db(): Promise<Exec> {
  const { exec } = await freshDb();
  for (const [id, ccy] of [['usd', 'USD'], ['dinar', 'BHD'], ['jpy', 'JPY']]) {
    await exec(`INSERT INTO ledgers (id,name,base_currency,is_default,created_at,updated_at) VALUES (?,?,?,?,${N},${N})`,
      [id, id, ccy, id === 'usd' ? 1 : 0]);
    for (const n of [1, 2]) {
      await exec(`INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
                  VALUES (?,?,?,'cash',?,0,0,1,1,${N},${N})`, [`${id}-${n}`, id, `${id}-${n}`, ccy]);
    }
  }
  return exec;
}

const transfer = (exec: Exec, ledger: string, fromAmount: number, toAmount?: number) =>
  applyMutation(exec, 'createTransfer', {
    fromAccountId: `${ledger}-1`, toAccountId: `${ledger}-2`, fromAmount, toAmount, date: '2026-05-01',
  });

const errorCode = (p: Promise<unknown>) => p.then(() => null, (e) => (e as { code?: string }).code ?? String(e));

/** The last transfer's id and its two account legs' stored amounts, out then in. */
async function lastTransfer(exec: Exec) {
  const [t] = await exec("SELECT id FROM entries WHERE kind = 'transfer' ORDER BY rowid DESC LIMIT 1");
  const rows = await exec('SELECT amount FROM postings WHERE entry_id = ? AND account_id IS NOT NULL ORDER BY sort_order', [String(t.id)]);
  return { id: String(t.id), amounts: rows.map((r) => Number(r.amount)) };
}

/** Every same-currency transfer whose stored account legs are not equal and opposite. */
const unequalTransfers = (exec: Exec) => exec(`
  SELECT e.id FROM entries e
  JOIN postings a ON a.entry_id = e.id AND a.account_id IS NOT NULL
  JOIN postings b ON b.entry_id = e.id AND b.account_id IS NOT NULL AND b.sort_order > a.sort_order
  WHERE e.kind = 'transfer' AND a.currency = b.currency AND a.amount + b.amount <> 0`);

const transferCount = async (exec: Exec) =>
  Number((await exec("SELECT COUNT(*) AS n FROM entries WHERE kind = 'transfer'"))[0].n);

// --- create ---

test('a dollar transfer of 10.004 out and 10.006 in is refused: it would be saved as 10.00 and 10.01', async () => {
  const exec = await db();
  expect(await errorCode(transfer(exec, 'usd', 10.004, 10.006))).toBe('error.transfer.sameCurrencyMismatch');
  expect(await transferCount(exec)).toBe(0);
});

test('postTransfer itself refuses 10.004 / 10.006, not only the mutation handler', async () => {
  const exec = await db();
  await expect(postTransfer(exec, {
    fromAccountId: 'usd-1', toAccountId: 'usd-2', fromAmount: 10.004, toAmount: 10.006, date: '2026-05-01',
  })).rejects.toThrow('Same-currency transfer amounts must match');
  expect(await transferCount(exec)).toBe(0);
});

test('a dollar transfer of 10.00 / 10.00 still works', async () => {
  const exec = await db();
  await transfer(exec, 'usd', 10, 10);
  expect((await lastTransfer(exec)).amounts).toEqual([-10, 10]);
});

test('10.00 out and 10.004 in round to the same cents, so it is accepted and stored equal', async () => {
  const exec = await db();
  await transfer(exec, 'usd', 10, 10.004);
  expect((await lastTransfer(exec)).amounts).toEqual([-10, 10]);
});

test('a dinar transfer of 1.234 out and 1.230 in is refused (it was saved with a 0.004 fx leg)', async () => {
  const exec = await db();
  expect(await errorCode(transfer(exec, 'dinar', 1.234, 1.23))).toBe('error.transfer.sameCurrencyMismatch');
  expect(await transferCount(exec)).toBe(0);
});

test('a dinar transfer of 1.234 / 1.234 works, with no fx leg', async () => {
  const exec = await db();
  await transfer(exec, 'dinar', 1.234, 1.234);
  const t = await lastTransfer(exec);
  expect(t.amounts).toEqual([-1.234, 1.234]);
  const [n] = await exec('SELECT COUNT(*) AS n FROM postings WHERE entry_id = ?', [t.id]);
  expect(Number(n.n)).toBe(2);
});

// --- update ---

test('editing both sides of a dollar transfer to 10.004 / 10.006 is refused', async () => {
  const exec = await db();
  await transfer(exec, 'usd', 5);
  const { id } = await lastTransfer(exec);
  expect(await errorCode(applyMutation(exec, 'updateTransfer', { id, patch: { fromAmount: 10.004, toAmount: 10.006 } })))
    .toBe('error.transfer.sameCurrencyMismatch');
  expect((await lastTransfer(exec)).amounts).toEqual([-5, 5]);
});

test('editing both sides to 10.00 / 10.004 is accepted and stored equal', async () => {
  const exec = await db();
  await transfer(exec, 'usd', 5);
  const { id } = await lastTransfer(exec);
  await applyMutation(exec, 'updateTransfer', { id, patch: { fromAmount: 10, toAmount: 10.004 } });
  expect((await lastTransfer(exec)).amounts).toEqual([-10, 10]);
});

test('editing both sides of a dinar transfer to 1.234 / 1.230 is refused', async () => {
  const exec = await db();
  await transfer(exec, 'dinar', 1);
  const { id } = await lastTransfer(exec);
  expect(await errorCode(applyMutation(exec, 'updateTransfer', { id, patch: { fromAmount: 1.234, toAmount: 1.23 } })))
    .toBe('error.transfer.sameCurrencyMismatch');
  expect((await lastTransfer(exec)).amounts).toEqual([-1, 1]);
});

test('editing one side of a same-currency transfer moves the other to the same stored amount', async () => {
  // 3.00 / 3.00, out edited to 0.105: scaling the in side by 0.105 / 3 gives
  // 0.10499999999999998, which rounds to 0.10 while 0.105 rounds to 0.11.
  const exec = await db();
  await transfer(exec, 'usd', 3);
  const { id } = await lastTransfer(exec);
  await applyMutation(exec, 'updateTransfer', { id, patch: { fromAmount: 0.105 } });
  expect((await lastTransfer(exec)).amounts).toEqual([-0.11, 0.11]);
  await applyMutation(exec, 'updateTransfer', { id, patch: { toAmount: 0.225 } });
  expect((await lastTransfer(exec)).amounts).toEqual([-0.23, 0.23]);
});

// --- one amount, valued once ---

/** Two dollar accounts in the dinar ledger, BHD at $2.65. */
async function dollarsInDinarLedger(exec: Exec) {
  for (const id of ['dinar-usd1', 'dinar-usd2']) {
    await exec(`INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
                VALUES (?,'dinar',?,'cash','USD',0,0,1,1,${N},${N})`, [id, id]);
  }
  await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: 'BHD', rate: 2.65 });
}

const legsOf = (exec: Exec, entryId: string) =>
  exec('SELECT amount, amount_base FROM postings WHERE entry_id = ? ORDER BY sort_order', [entryId]);

test('a same-currency transfer is valued once, so a dollar transfer in a dinar ledger has no fx leg', async () => {
  // 10.00 / 10.004 is $10.00 both ways. Valued side by side, 10.004 / 2.65 was
  // 3.775 against 10.00's 3.774: a one-fils fx leg between two dollar accounts.
  const exec = await db();
  await dollarsInDinarLedger(exec);
  await applyMutation(exec, 'createTransfer', {
    fromAccountId: 'dinar-usd1', toAccountId: 'dinar-usd2', fromAmount: 10, toAmount: 10.004, date: '2026-05-01',
  });
  const { id } = await lastTransfer(exec);
  expect((await legsOf(exec, id)).map((l) => [l.amount, l.amount_base])).toEqual([[-10, -3.774], [10, 3.774]]);

  // Only the out side typed, 10.004: it was valued at 3.775 and the in side,
  // converted to $10.00 first, at 3.774.
  await applyMutation(exec, 'createTransfer', {
    fromAccountId: 'dinar-usd1', toAccountId: 'dinar-usd2', fromAmount: 10.004, date: '2026-05-01',
  });
  const second = await lastTransfer(exec);
  expect((await legsOf(exec, second.id)).map((l) => [l.amount, l.amount_base])).toEqual([[-10, -3.774], [10, 3.774]]);

  // Edited on both sides the same way; the pinned rate is kept (3.774 × 2).
  await applyMutation(exec, 'updateTransfer', { id, patch: { fromAmount: 20, toAmount: 20.004 } });
  expect((await legsOf(exec, id)).map((l) => [l.amount, l.amount_base])).toEqual([[-20, -7.548], [20, 7.548]]);
});

// --- a transfer that would store 0 (#937) ---

test('a dollar transfer of 0.004 is refused: it would be stored as 0 / 0', async () => {
  const exec = await db();
  expect(await errorCode(transfer(exec, 'usd', 0.004))).toBe('error.transfer.amountGt0');
  expect(await transferCount(exec)).toBe(0);
});

test('a yen transfer of 0.4 is refused, and 0.5 is saved as 1', async () => {
  const exec = await db();
  expect(await errorCode(transfer(exec, 'jpy', 0.4))).toBe('error.transfer.amountGt0');
  expect(await transferCount(exec)).toBe(0);
  await transfer(exec, 'jpy', 0.5);
  expect((await lastTransfer(exec)).amounts).toEqual([-1, 1]);
});

test('a dollar transfer of 0.005 is kept, as 0.01', async () => {
  const exec = await db();
  await transfer(exec, 'usd', 0.005);
  expect((await lastTransfer(exec)).amounts).toEqual([-0.01, 0.01]);
});

test('editing a transfer to 0.004 is refused and leaves it unchanged', async () => {
  const exec = await db();
  await transfer(exec, 'usd', 5);
  const { id } = await lastTransfer(exec);
  expect(await errorCode(applyMutation(exec, 'updateTransfer', { id, patch: { fromAmount: 0.004 } })))
    .toBe('error.transfer.amountGt0');
  expect((await lastTransfer(exec)).amounts).toEqual([-5, 5]);
});

test('editing a transfer to 0.005 stores 0.01', async () => {
  const exec = await db();
  await transfer(exec, 'usd', 5);
  const { id } = await lastTransfer(exec);
  await applyMutation(exec, 'updateTransfer', { id, patch: { fromAmount: 0.005 } });
  expect((await lastTransfer(exec)).amounts).toEqual([-0.01, 0.01]);
});

test('editing a yen transfer to 0.4 is refused and leaves it unchanged, and 0.5 stores 1', async () => {
  const exec = await db();
  await transfer(exec, 'jpy', 5);
  const { id } = await lastTransfer(exec);
  expect(await errorCode(applyMutation(exec, 'updateTransfer', { id, patch: { fromAmount: 0.4 } })))
    .toBe('error.transfer.amountGt0');
  expect((await lastTransfer(exec)).amounts).toEqual([-5, 5]);
  await applyMutation(exec, 'updateTransfer', { id, patch: { fromAmount: 0.5 } });
  expect((await lastTransfer(exec)).amounts).toEqual([-1, 1]);
});

test('an explicit received amount that would store 0 is refused: 5 USD out, 0.004 USD in', async () => {
  const exec = await db();
  expect(await errorCode(transfer(exec, 'usd', 5, 0.004))).toBe('error.transfer.receivedGt0');
  expect(await transferCount(exec)).toBe(0);
});

test('a cross-currency transfer whose converted side rounds to 0 is refused', async () => {
  // 0.001 BHD out of a BHD account into a USD account is $0.00265, stored as $0.00.
  const exec = await db();
  await dollarsInDinarLedger(exec);
  expect(await errorCode(applyMutation(exec, 'createTransfer', {
    fromAccountId: 'dinar-1', toAccountId: 'dinar-usd1', fromAmount: 0.001, date: '2026-05-01',
  }))).toBe('error.transfer.amountGt0');
  expect(await transferCount(exec)).toBe(0);
});

test('the entry engine refuses a transfer with the same account, a zero leg or same-sign legs', async () => {
  const exec = await db();
  const post = (legs: { accountId: string; amount: number }[]) => postEntry(exec, {
    ledgerId: 'usd', date: '2026-05-01', description: 'Transfer', kind: 'transfer', counterpartyId: null, skipRules: true, legs,
  });
  await expect(post([{ accountId: 'usd-1', amount: -5 }, { accountId: 'usd-1', amount: 5 }]))
    .rejects.toThrow('Pick two different accounts');
  await expect(post([{ accountId: 'usd-1', amount: -0.001 }, { accountId: 'usd-2', amount: 0.001 }]))
    .rejects.toThrow('Transfer amount must be greater than 0');
  await expect(post([{ accountId: 'usd-1', amount: -5 }, { accountId: 'usd-2', amount: -5 }]))
    .rejects.toThrow('Received amount must be greater than 0');
  await transfer(exec, 'usd', 5);
  const { id } = await lastTransfer(exec);
  await expect(rebuildEntry(exec, id, {
    legs: [{ accountId: 'usd-1', amount: -0.001 }, { accountId: 'usd-2', amount: 0.001 }],
  })).rejects.toThrow('Transfer amount must be greater than 0');
  expect((await lastTransfer(exec)).amounts).toEqual([-5, 5]);
});

// --- the stored legs ---

test('the entry engine refuses a same-currency transfer whose stored legs differ, on post and on rebuild', async () => {
  const exec = await db();
  await expect(postEntry(exec, {
    ledgerId: 'dinar', date: '2026-05-01', description: 'Transfer', kind: 'transfer', counterpartyId: null, skipRules: true,
    legs: [{ accountId: 'dinar-1', amount: -1.234 }, { accountId: 'dinar-2', amount: 1.23 }],
  })).rejects.toThrow('Same-currency transfer amounts must match');

  await transfer(exec, 'usd', 10);
  const { id } = await lastTransfer(exec);
  await expect(rebuildEntry(exec, id, {
    legs: [{ accountId: 'usd-1', amount: -10 }, { accountId: 'usd-2', amount: 10.01 }],
  })).rejects.toThrow('Same-currency transfer amounts must match');
  expect((await lastTransfer(exec)).amounts).toEqual([-10, 10]);
});

test('no saved same-currency transfer has unequal stored legs', async () => {
  const exec = await db();
  const attempts: [string, number, number | undefined][] = [
    ['usd', 10.004, 10.006], ['usd', 10, 10], ['usd', 10, 10.004], ['usd', 0.105, 0.104], ['usd', 0.105, undefined],
    ['usd', 7.995, 7.994], ['dinar', 1.234, 1.23], ['dinar', 1.234, 1.234], ['dinar', 1.2345, 1.2341],
    ['dinar', 0.0005, 0.0014], ['dinar', 2.468, undefined],
  ];
  for (const [ledger, from, to] of attempts) await transfer(exec, ledger, from, to).catch(() => {});
  const ids = (await exec("SELECT id FROM entries WHERE kind = 'transfer'")).map((r) => String(r.id));
  for (const [i, id] of ids.entries()) {
    const patch = i % 2 ? { fromAmount: 0.105 } : { fromAmount: 1.2345, toAmount: 1.2341 };
    await applyMutation(exec, 'updateTransfer', { id, patch }).catch(() => {});
  }
  expect(ids.length).toBeGreaterThan(3);
  expect(await unequalTransfers(exec)).toEqual([]);
});

// --- older transfers, saved a cent apart before this rule ---

/** A transfer `out` → `into` stored the way the older code could save it: the
 *  two account legs unequal and an fx leg for the difference. Built by posting
 *  an equal transfer and rewriting its in leg, since no write path saves this now. */
async function storedApart(exec: Exec, ledger: string, out: number, into: number) {
  await transfer(exec, ledger, out);
  const { id } = await lastTransfer(exec);
  const [base] = await exec('SELECT base_currency AS c FROM ledgers WHERE id = ?', [ledger]);
  const ccy = String(base.c);
  const sys = await ensureSystemCategories(exec, ledger);
  await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [id]);
  await exec('UPDATE postings SET amount = ?, amount_base = ? WHERE entry_id = ? AND amount > 0', [into, into, id]);
  const fx = roundToMinorUnits(out - into, ccy);
  await exec(`INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
              VALUES (?,?,NULL,?,?,?,?,1,2)`, [`${id}-fx`, id, sys.fx, fx, ccy, fx]);
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [id]);
  for (const a of [`${ledger}-1`, `${ledger}-2`]) await recomputeAccountFromPostings(exec, a);
  return id;
}

const olderTransfers: [string, number, number][] = [['usd', 10, 10.01], ['dinar', 1.234, 1.23]];

test('an older transfer stored a cent (or a few fils) apart survives a date edit and a note edit, unchanged', async () => {
  for (const [ledger, out, into] of olderTransfers) {
    const exec = await db();
    const id = await storedApart(exec, ledger, out, into);
    await applyMutation(exec, 'updateTransfer', { id, patch: { date: '2026-05-02' } });
    await applyMutation(exec, 'updateTransfer', { id, patch: { note: 'rent' } });
    expect((await lastTransfer(exec)).amounts).toEqual([-out, into]);
    const [e] = await exec('SELECT date, notes FROM entries WHERE id = ?', [id]);
    expect([e.date, e.notes]).toEqual(['2026-05-02', 'rent']);
  }
});

test("an older transfer stored a cent (or a few fils) apart does not block a change of its ledger's base currency", async () => {
  for (const [ledger, out, into, newBase, rate] of [['usd', 10, 10.01, 'EUR', 1.1], ['dinar', 1.234, 1.23, 'USD', 0]] as const) {
    const exec = await db();
    await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: 'BHD', rate: 2.65 });
    if (rate) await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: newBase, rate });
    await storedApart(exec, ledger, out, into);
    await applyMutation(exec, 'changeLedgerBase', { ledgerId: ledger, newBase });
    const [l] = await exec('SELECT base_currency AS c FROM ledgers WHERE id = ?', [ledger]);
    expect(String(l.c)).toBe(newBase);
    expect((await lastTransfer(exec)).amounts).toEqual([-out, into]);
  }
});

test('editing an amount of an older transfer a cent apart repairs it', async () => {
  const exec = await db();
  const id = await storedApart(exec, 'usd', 10, 10.01);
  await applyMutation(exec, 'updateTransfer', { id, patch: { fromAmount: 12 } });
  expect((await lastTransfer(exec)).amounts).toEqual([-12, 12]);
  expect((await legsOf(exec, id)).length).toBe(2);
});

test('editing one side of an older same-currency transfer saved with an fx leg gives both sides one value', async () => {
  // $10.00 / $10.00 in a dinar ledger, valued 3.774 and 3.775 by the older code
  // (a −0.001 fx leg). Edited to $20, each side scaled by its own pinned rate
  // gave 7.548 against 7.55: a −0.002 fx leg.
  const exec = await db();
  await dollarsInDinarLedger(exec);
  const { entryId } = await postEntry(exec, {
    ledgerId: 'dinar', date: '2026-05-01', description: 'Transfer', kind: 'transfer', counterpartyId: null, skipRules: true,
    legs: [
      { accountId: 'dinar-usd1', amount: -10, amountBase: -3.774, exchangeRate: 0.3774 },
      { accountId: 'dinar-usd2', amount: 10, amountBase: 3.775, exchangeRate: 0.3775 },
    ],
  });
  expect((await legsOf(exec, entryId)).length).toBe(3);
  await applyMutation(exec, 'updateTransfer', { id: entryId, patch: { fromAmount: 20 } });
  expect((await legsOf(exec, entryId)).map((l) => [l.amount, l.amount_base])).toEqual([[-20, -7.548], [20, 7.548]]);
});

// --- an old yen transfer saved with cents (#936) ---

/** A yen transfer stored the way the older code could save it: the two account
 *  legs a cent apart, kept to the cent whatever the currency, with the cent
 *  booked as an fx leg. The yen has no minor unit, so no write path saves this
 *  now — it is built by rewriting a posted transfer's legs. */
async function storedYenApart(exec: Exec, ledger: string, out: number, into: number) {
  await transfer(exec, ledger, out);
  const { id } = await lastTransfer(exec);
  const [base] = await exec('SELECT base_currency AS c FROM ledgers WHERE id = ?', [ledger]);
  const ccy = String(base.c);
  const sys = await ensureSystemCategories(exec, ledger);
  await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [id]);
  await exec('UPDATE postings SET amount = ?, amount_base = ? WHERE entry_id = ? AND account_id IS NOT NULL AND amount > 0', [into, into, id]);
  await exec('UPDATE postings SET amount = ?, amount_base = ? WHERE entry_id = ? AND account_id IS NOT NULL AND amount < 0', [-out, -out, id]);
  const fx = out - into;   // the cent the two sides differ by
  await exec(`INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
              VALUES (?,?,NULL,?,?,?,?,1,2)`, [`${id}-fx`, id, sys.fx, fx, ccy, fx]);
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [id]);
  for (const a of [`${ledger}-1`, `${ledger}-2`]) await recomputeAccountFromPostings(exec, a);
  return id;
}

test('an old yen transfer saved with cents survives a date edit, unchanged', async () => {
  const exec = await db();
  const id = await storedYenApart(exec, 'jpy', 1000.49, 1000.5);
  await applyMutation(exec, 'updateTransfer', { id, patch: { date: '2026-05-02' } });
  expect((await lastTransfer(exec)).amounts).toEqual([-1000.49, 1000.5]);
  const [e] = await exec('SELECT date FROM entries WHERE id = ?', [id]);
  expect(String(e.date)).toBe('2026-05-02');
});

test("an old yen transfer saved with cents does not block a change of its ledger's base currency", async () => {
  const exec = await db();
  await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: 'EUR', rate: 1.087 });
  await storedYenApart(exec, 'jpy', 1000.49, 1000.5);
  await applyMutation(exec, 'changeLedgerBase', { ledgerId: 'jpy', newBase: 'EUR' });
  const [l] = await exec('SELECT base_currency AS c FROM ledgers WHERE id = ?', ['jpy']);
  expect(String(l.c)).toBe('EUR');
  expect((await lastTransfer(exec)).amounts).toEqual([-1000.49, 1000.5]);
});

test('editing an amount of an old yen transfer saved with cents repairs it', async () => {
  const exec = await db();
  const id = await storedYenApart(exec, 'jpy', 1000.49, 1000.5);
  await applyMutation(exec, 'updateTransfer', { id, patch: { fromAmount: 2000 } });
  expect((await lastTransfer(exec)).amounts).toEqual([-2000, 2000]);
  expect((await legsOf(exec, id)).length).toBe(2);
});

/** A pre-#926 yen transfer stored BELOW one yen: both legs at the cent, which
 *  the yen's precision rounds to 0. Built by posting a whole-yen transfer and
 *  rewriting its legs, since no write path saves this now. */
async function storedYenBelowOne(exec: Exec, ledger: string, amount: number) {
  await transfer(exec, ledger, 5);
  const { id } = await lastTransfer(exec);
  await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [id]);
  await exec('UPDATE postings SET amount = ?, amount_base = ? WHERE entry_id = ? AND account_id IS NOT NULL AND amount > 0', [amount, amount, id]);
  await exec('UPDATE postings SET amount = ?, amount_base = ? WHERE entry_id = ? AND account_id IS NOT NULL AND amount < 0', [-amount, -amount, id]);
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [id]);
  for (const a of [`${ledger}-1`, `${ledger}-2`]) await recomputeAccountFromPostings(exec, a);
  return id;
}

test('a legacy yen transfer stored below one yen survives a date edit and a base change', async () => {
  // Its amount rounds to 0 yen, so the zero-amount check would refuse the
  // rebuild of a transfer nobody is editing (#936 review round 1).
  const exec = await db();
  await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: 'EUR', rate: 1.087 });
  const id = await storedYenBelowOne(exec, 'jpy', 0.01);
  await applyMutation(exec, 'updateTransfer', { id, patch: { date: '2026-05-02' } });
  expect((await lastTransfer(exec)).amounts).toEqual([-0.01, 0.01]);
  await applyMutation(exec, 'changeLedgerBase', { ledgerId: 'jpy', newBase: 'EUR' });
  const [l] = await exec('SELECT base_currency AS c FROM ledgers WHERE id = ?', ['jpy']);
  expect(String(l.c)).toBe('EUR');
  expect((await lastTransfer(exec)).amounts).toEqual([-0.01, 0.01]);
});

test('a write that sets a zero leg is still refused', async () => {
  const exec = await db();
  const id = await storedYenBelowOne(exec, 'jpy', 0.01);
  // Amounts the write sets, not the stored ones: not carried, so still judged.
  await expect(rebuildEntry(exec, id, {
    legs: [{ accountId: 'jpy-1', amount: -0.4 }, { accountId: 'jpy-2', amount: 0.4 }],
  })).rejects.toThrow('Transfer amount must be greater than 0');
  expect((await lastTransfer(exec)).amounts).toEqual([-0.01, 0.01]);
});
