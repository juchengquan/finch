import { test, expect } from 'bun:test';
import { newDb, addAccount, rawEntry, rawLeg, seal } from './entries.test';
import { postEntry, auditLedger } from './core/entries';
import { listTransactions, updateTransaction } from './queries/transactions';
import type { Exec } from './core/repo';
import { I18nError } from '@/shared/i18n-error';

const createSplitRule = (
  exec: Exec,
  id: string,
  ledgerId: string,
  merchant: string,
  splits: Array<{ categoryId: string; fraction: number }>,
) => exec(
  `INSERT INTO rules (id,ledger_id,name,priority,condition,actions,is_active,run_on_edit,created_at,updated_at)
   VALUES (?,?,?,100,?,?,1,0,datetime('now'),datetime('now'))`,
  [
    id, ledgerId, `split ${merchant}`,
    JSON.stringify({ field: 'merchant', op: 'contains', value: merchant }),
    JSON.stringify([{ type: 'split', splits }]),
  ],
);

test('a purchase paid from two accounts is a legal shape', async () => {
  const exec = await newDb();
  await addAccount(exec, 'card', 'SGD', 'personal');
  await addAccount(exec, 'cash', 'SGD', 'personal');

  await postEntry(exec, {
    ledgerId: 'personal', date: '2026-06-01', time: '12:00',
    description: 'Market', kind: 'expense',
    legs: [
      { accountId: 'card', amount: -60 },
      { accountId: 'cash', amount: -40 },
      { categoryId: 'food', amountBase: 100 },
    ],
  });

  const problems = await auditLedger(exec, 'personal');
  expect(problems.filter((p) => p.code === 'kind-shape')).toEqual([]);
});

// This can't be built through postEntry: validateShape's `.transfer` branch
// is untouched by this task (I7 still pins transfers at exactly two account
// legs) and throws `error.transfer.twoLegs` before any row is written — the
// same write-path guard iOS's MultiAccountShapeTests ran into (see task-1's
// report). So the illegal shape is built directly via raw SQL + a manual
// seal (tr_entry_seal only checks balance/count, no per-kind opinion), the
// same technique iOS's audit-only test uses, to prove the audit clause
// alone still rejects it.
test('a transfer with three account legs is still a defect', async () => {
  const exec = await newDb();
  await addAccount(exec, 'a', 'SGD', 'personal');
  await addAccount(exec, 'b', 'SGD', 'personal');
  await addAccount(exec, 'c', 'SGD', 'personal');

  await rawEntry(exec, 'e-sweep', 'transfer');
  await rawLeg(exec, 'p-sweep-a', 'e-sweep', 'a', null, -100);
  await rawLeg(exec, 'p-sweep-b', 'e-sweep', 'b', null, 40);
  await rawLeg(exec, 'p-sweep-c', 'e-sweep', 'c', null, 60);
  await seal(exec, 'e-sweep');

  const problems = await auditLedger(exec, 'personal');
  expect(problems.some((p) => p.code === 'kind-shape')).toBe(true);
});

// Split tender means the refund positivity check must cover EVERY account
// leg, not just acct[0]. Card leg (first) is positive and would pass the old
// `acct[0].amount <= 0` check trivially; cash (second) is negative — the
// exact shape the old code would have waved through.
test('a refund across two accounts needs every leg positive, not just the first', async () => {
  const exec = await newDb();
  await addAccount(exec, 'card', 'SGD', 'personal');
  await addAccount(exec, 'cash', 'SGD', 'personal');

  await expect(postEntry(exec, {
    ledgerId: 'personal', date: '2026-06-01', time: '12:10',
    description: 'Bad refund', kind: 'refund', skipRules: true,
    legs: [
      { accountId: 'card', amount: 60 },
      { accountId: 'cash', amount: -40 },
      { categoryId: 'food', amountBase: -20 },
    ],
  })).rejects.toThrow('A refund must be positive');
});

// Mirrors iOS's MultiAccountRulesTests. A rule's `split` action is SKIPPED on a
// purchase paid from several accounts, because that is the rule the rest of the
// app already enforces: setTransactionSplits refuses such an entry in as many
// words, and the Add sheet makes the two mutually exclusive. Only the rules
// engine broke it.
//
// It matters because the projection copies an entry's whole `splits` array onto
// EVERY account-leg row, so a both-axes entry has its categories summed once per
// payment leg — categorySpend reported food:140/shop:60 for a 100 purchase, and a
// budget alert fired at twice the real spend.
//
// This test previously asserted the opposite: that the split distributed 70/30
// over the total. That shape is now refused, so the entry keeps the single
// category it was posted with.
test('a splits rule on a two-account entry is skipped, keeping the posted category', async () => {
  const exec = await newDb();
  // Both accounts in the ledger's own base (USD) — no fx conversion in play,
  // so the asserted amounts are exact, not rate-dependent.
  await addAccount(exec, 'card', 'USD', 'personal');
  await addAccount(exec, 'cash', 'USD', 'personal');
  await createSplitRule(exec, 'rule-split2', 'personal', 'Market', [
    { categoryId: 'food', fraction: 0.7 },
    { categoryId: 'shop', fraction: 0.3 },
  ]);

  const { entryId } = await postEntry(exec, {
    ledgerId: 'personal', date: '2026-06-01', time: '12:15',
    description: 'Market', kind: 'expense',
    legs: [
      { accountId: 'card', amount: -60 },
      { accountId: 'cash', amount: -40 },
      { categoryId: 'food', amountBase: 100 },
    ],
  });

  const rows = await exec(
    'SELECT category_id, ROUND(amount_base, 2) AS b FROM postings WHERE entry_id = ? AND account_id IS NULL',
    [entryId],
  );
  const byCat = new Map(rows.map((r) => [String(r.category_id), Number(r.b)]));
  expect(byCat.size).toBe(1);
  expect(byCat.get('food')).toBeCloseTo(100, 2);   // the whole purchase, undivided
  expect(byCat.get('shop')).toBeUndefined();       // the rule's second category was never created
  const fxLegs = await exec(
    `SELECT COUNT(*) AS n FROM postings p JOIN categories c ON c.id = p.category_id
      WHERE p.entry_id = ? AND c.system = 'fx'`,
    [entryId],
  );
  expect(Number(fxLegs[0].n)).toBe(0);
});

// Mirrors iOS's mixed-currency rules test (Task 3 fix round 1): the
// synthetic Tx used for rule MATCHING must be currency-coherent. -50 USD +
// -50 EUR (EUR rate 1.10) sums to a base total of -105, but a raw
// mixed-currency native sum would be -100 — not a real quantity in any
// currency. A threshold of 101 sits strictly between the two, so this only
// fires if the engine used the coherent base total, not the raw native sum.
test('a rule condition matches the base-currency total across mixed-currency legs, not the raw native sum', async () => {
  const exec = await newDb();
  await addAccount(exec, 'usd-acct', 'USD', 'personal');
  await addAccount(exec, 'eur-acct', 'EUR', 'personal');
  await exec(
    "INSERT OR REPLACE INTO exchange_rates (date,currency,rate,source) VALUES ('2026-06-01','EUR',1.10,'manual')",
  );
  await exec(
    `INSERT INTO rules (id,ledger_id,name,priority,condition,actions,is_active,run_on_edit,created_at,updated_at)
     VALUES ('rule-mixed','personal','mixed ccy',100,?,?,1,0,datetime('now'),datetime('now'))`,
    [
      JSON.stringify({ field: 'amount', op: 'gte', value: 101 }),
      JSON.stringify([{ type: 'mark_reviewed' }]),
    ],
  );

  const { entryId } = await postEntry(exec, {
    ledgerId: 'personal', date: '2026-06-01', time: '13:00',
    description: 'Trip supplies', kind: 'expense',
    legs: [
      { accountId: 'usd-acct', amount: -50 },
      { accountId: 'eur-acct', amount: -50 },
      { categoryId: 'food', amountBase: 105 },
    ],
  });

  const [row] = await exec('SELECT reviewed_at FROM entries WHERE id = ?', [entryId]);
  expect(row.reviewed_at).not.toBeNull();
});

// Mirrors iOS's MultiAccountShapeTests projection pair: `enrichLegTxs` must
// key transferGroupId off `kind`, not the account-leg count — since split
// tender, `acct >= 2` no longer implies transfer.
test('a split-tender expense across two accounts is not presented as a transfer', async () => {
  const exec = await newDb();
  await addAccount(exec, 'card', 'USD', 'personal');
  await addAccount(exec, 'cash', 'USD', 'personal');

  await postEntry(exec, {
    ledgerId: 'personal', date: '2026-06-01', time: '14:00',
    description: 'Market run', kind: 'expense', skipRules: true,
    legs: [
      { accountId: 'card', amount: -60 },
      { accountId: 'cash', amount: -40 },
      { categoryId: 'food', amountBase: 100 },
    ],
  });

  const rows = (await listTransactions(exec, { ledgerId: 'personal' }))
    .filter((t) => t.merchant === 'Market run');
  expect(rows.length).toBe(2);
  expect(rows.every((t) => t.transferGroupId === undefined)).toBe(true);
});

// A genuine transfer must keep its grouping.
test('a genuine two-account transfer still carries transferGroupId', async () => {
  const exec = await newDb();
  await addAccount(exec, 'from-acct', 'USD', 'personal');
  await addAccount(exec, 'to-acct', 'USD', 'personal');

  await postEntry(exec, {
    ledgerId: 'personal', date: '2026-06-02', time: '09:00',
    description: 'Move funds', kind: 'transfer', skipRules: true,
    legs: [
      { accountId: 'from-acct', amount: -50 },
      { accountId: 'to-acct', amount: 50 },
    ],
  });

  const rows = (await listTransactions(exec, { ledgerId: 'personal' }))
    .filter((t) => t.merchant === 'Move funds');
  expect(rows.length).toBe(2);
  expect(rows.every((t) => t.transferGroupId != null)).toBe(true);
});

// Mirrors iOS's MultiAccountEditTests: updateTransaction's multi-account-leg
// guard used to read "more than one account leg" as "this is a transfer" and
// refuse every money edit with the Transfers-screen message. A split-tender
// purchase has more than one account leg too, so its user was wrongly sent to
// a screen that has nothing to do with their purchase. Header-only patches
// must keep succeeding on both shapes; a money patch on a split gets its own
// message instead of the transfer one.

test('a header-only patch on a split-tender purchase succeeds', async () => {
  const exec = await newDb();
  await addAccount(exec, 'card', 'USD', 'personal');
  await addAccount(exec, 'cash', 'USD', 'personal');

  const { entryId } = await postEntry(exec, {
    ledgerId: 'personal', date: '2026-06-01', time: '12:00',
    description: 'Market', kind: 'expense', skipRules: true,
    legs: [
      { accountId: 'card', amount: -60 },
      { accountId: 'cash', amount: -40 },
      { categoryId: 'food', amountBase: 100 },
    ],
  });

  await updateTransaction(exec, entryId, { merchant: 'Waitrose' });

  const [row] = await exec('SELECT description FROM entries WHERE id = ?', [entryId]);
  expect(row.description).toBe('Waitrose');
});

test('a money patch on a split-tender purchase throws the split message, not the transfer one', async () => {
  const exec = await newDb();
  await addAccount(exec, 'card', 'USD', 'personal');
  await addAccount(exec, 'cash', 'USD', 'personal');

  const { entryId } = await postEntry(exec, {
    ledgerId: 'personal', date: '2026-06-01', time: '12:00',
    description: 'Market', kind: 'expense', skipRules: true,
    legs: [
      { accountId: 'card', amount: -60 },
      { accountId: 'cash', amount: -40 },
      { categoryId: 'food', amountBase: 100 },
    ],
  });

  expect.assertions(1);
  try {
    await updateTransaction(exec, entryId, { amount: -120 });
  } catch (e) {
    expect((e as I18nError).code).toBe('error.entry.splitLegEdit');
  }
});

// A real transfer must keep the transfer message.
test('a money patch on a genuine transfer still throws the transfer message', async () => {
  const exec = await newDb();
  await addAccount(exec, 'from-acct', 'USD', 'personal');
  await addAccount(exec, 'to-acct', 'USD', 'personal');

  const { entryId } = await postEntry(exec, {
    ledgerId: 'personal', date: '2026-06-02', time: '09:00',
    description: 'Move funds', kind: 'transfer', skipRules: true,
    legs: [
      { accountId: 'from-acct', amount: -50 },
      { accountId: 'to-acct', amount: 50 },
    ],
  });

  expect.assertions(1);
  try {
    await updateTransaction(exec, entryId, { amount: -70 });
  } catch (e) {
    expect((e as I18nError).code).toBe('error.entry.transferLegEdit');
  }
});

// updateTransfer — the fifth unguarded-rebuild site (final review, Fix 1).
//
// updateTransfer selects ALL account legs, picks fromLeg = first(amount<0) ??
// postings[0] and toLeg = first(amount>0) ?? postings[last], then rewrites the
// entry's ENTIRE leg set with just those two. Its only precondition was
// postings.length >= 2, which a split purchase now satisfies too — so routing
// a split purchase through updateTransfer would drop the category leg and any
// account leg beyond two. Refuse it the same way updateTransaction does.

test('a split-tender purchase routed through updateTransfer throws the split message, not a silent rebuild', async () => {
  const exec = await newDb();
  await addAccount(exec, 'card', 'USD', 'personal');
  await addAccount(exec, 'cash', 'USD', 'personal');

  const { updateTransfer } = await import('@/backend/db/queries/transfers');
  const { entryId } = await postEntry(exec, {
    ledgerId: 'personal', date: '2026-06-01', time: '12:00',
    description: 'Market', kind: 'expense', skipRules: true,
    legs: [
      { accountId: 'card', amount: -60 },
      { accountId: 'cash', amount: -40 },
      { categoryId: 'food', amountBase: 100 },
    ],
  });

  expect.assertions(2);
  try {
    await updateTransfer(exec, entryId, { fromAmount: 50 });
  } catch (e) {
    expect((e as I18nError).code).toBe('error.entry.splitLegEdit');
  }

  // The refusal must leave the entry exactly as it was.
  const legs = await exec(
    'SELECT COUNT(*) AS n FROM postings WHERE entry_id = ? AND account_id IS NOT NULL', [entryId],
  );
  expect(Number(legs[0].n)).toBe(2);
});

test('a genuine transfer still updates successfully through updateTransfer', async () => {
  const exec = await newDb();
  await addAccount(exec, 'from-acct', 'USD', 'personal');
  await addAccount(exec, 'to-acct', 'USD', 'personal');

  const { updateTransfer } = await import('@/backend/db/queries/transfers');
  const { entryId } = await postEntry(exec, {
    ledgerId: 'personal', date: '2026-06-02', time: '09:00',
    description: 'Move funds', kind: 'transfer', skipRules: true,
    legs: [
      { accountId: 'from-acct', amount: -50 },
      { accountId: 'to-acct', amount: 50 },
    ],
  });

  await updateTransfer(exec, entryId, { fromAmount: 80 });

  const [from] = await exec('SELECT current_balance FROM accounts WHERE id = ?', ['from-acct']);
  const [to] = await exec('SELECT current_balance FROM accounts WHERE id = ?', ['to-acct']);
  expect(Number(from.current_balance)).toBeCloseTo(-80, 5);
  expect(Number(to.current_balance)).toBeCloseTo(80, 5);
});
