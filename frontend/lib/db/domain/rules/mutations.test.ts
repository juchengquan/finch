import { test, expect } from 'bun:test';
import { applyMutation } from '@/lib/db/mutate';
import { seededDb } from '@/lib/db/core/test-utils';
import type { Condition, Action } from '@/lib/rules/types';

// backfillRule has the same LIMIT-1-rebuild hazard as setTransactionSplits and
// bulkRecategorize: a split-tender entry has exactly one category leg, so the
// pre-existing `catLegs.length < 2` gate never skips it, and the categorize
// would silently drop every account leg but the one LIMIT 1 fetches. A batch
// backfill must skip just this entry's re-categorization and keep going, not
// abort the whole run. Same seeding rationale as the transactions-mutations
// multi-account tests: no web write path produces this shape today (Task 1's
// shape relaxation was iOS-only), so the fixture is seeded directly at the SQL
// layer, bypassing postEntry.
test('backfillRule on a multi-account entry is skipped and keeps both legs', async () => {
  const { exec } = await seededDb();
  const [chk] = await exec("SELECT currency FROM accounts WHERE id = 'chk'");
  const [sav] = await exec("SELECT currency FROM accounts WHERE id = 'sav'");
  const entryId = 'e-multi-acct-backfill-test';
  await exec(
    `INSERT INTO entries (id,ledger_id,date,description,kind,status,confirmed_at,sealed,created_at,updated_at)
     VALUES (?,'personal','2026-06-01','Market','expense','confirmed',datetime('now'),0,datetime('now'),datetime('now'))`,
    [entryId],
  );
  await exec(
    `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES (?,?,?,NULL,-60,?,-60,1,0)`,
    ['p-multi-bf-1', entryId, 'chk', String(chk.currency)],
  );
  await exec(
    `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES (?,?,?,NULL,-40,?,-40,1,1)`,
    ['p-multi-bf-2', entryId, 'sav', String(sav.currency)],
  );
  await exec(
    `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES (?,?,NULL,'food',100,'USD',100,1,2)`,
    ['p-multi-bf-cat', entryId],
  );
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [entryId]); // fires tr_entry_seal — confirms the fixture balances

  const condition: Condition = { field: 'merchant', op: 'contains', value: 'Market' };
  const actions: Action[] = [{ type: 'set_category', categoryId: 'misc' }];
  await applyMutation(exec, 'createRule', {
    id: 'r-multi-acct', ledgerId: 'personal', name: 'Market→misc', condition, actions,
  });

  await applyMutation(exec, 'backfillRule', { id: 'r-multi-acct' });

  const acctLegs = await exec(
    'SELECT amount_base FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
    [entryId],
  );
  expect(acctLegs.length).toBe(2);
  const total = acctLegs.reduce((s, r) => s + Number(r.amount_base), 0);
  expect(total).toBeCloseTo(-100, 2);
  const [catRow] = await exec(
    'SELECT category_id AS c FROM postings WHERE entry_id = ? AND category_id IS NOT NULL',
    [entryId],
  );
  expect(String(catRow.c)).toBe('food'); // untouched — recategorization was skipped for this entry
});

test('backfillRule applies split and remove_tag actions and records applied_rule_ids', async () => {
  const { exec } = await seededDb();
  const entryId = 'e-backfill-actions';
  await exec(
    `INSERT INTO entries (id,ledger_id,date,description,kind,status,confirmed_at,sealed,created_at,updated_at)
     VALUES (?,'personal','2026-06-02','Target run','expense','confirmed',datetime('now'),0,datetime('now'),datetime('now'))`,
    [entryId],
  );
  await exec(
    `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES ('p-bf-acct',?, 'chk',NULL,-100,'USD',-100,1,0)`,
    [entryId],
  );
  await exec(
    `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
     VALUES ('p-bf-cat',?, NULL,'food',100,'USD',100,1,1)`,
    [entryId],
  );
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [entryId]);
  await exec("INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, 'tag-business')", [entryId]);

  const actions: Action[] = [
    { type: 'split', splits: [
      { fraction: 0.6, categoryId: 'food' },
      { fraction: 0.4, categoryId: 'shop' },
    ] },
    { type: 'remove_tag', tagId: 'tag-business' },
  ];
  const condition: Condition = { field: 'merchant', op: 'contains', value: 'Target' };
  await applyMutation(exec, 'createRule', {
    id: 'r-backfill-actions', ledgerId: 'personal', name: 'Split Target', condition, actions,
  });

  await applyMutation(exec, 'backfillRule', { id: 'r-backfill-actions' });

  const cats = await exec(
    `SELECT p.category_id, p.amount_base FROM postings p
      WHERE p.entry_id = ? AND p.account_id IS NULL ORDER BY p.sort_order`,
    [entryId],
  );
  expect(cats.map((r) => String(r.category_id))).toEqual(['food', 'shop']);
  expect(Number(cats[0].amount_base)).toBeCloseTo(60, 2);
  expect(Number(cats[1].amount_base)).toBeCloseTo(40, 2);
  const tags = await exec('SELECT tag_id FROM entry_tags WHERE entry_id = ?', [entryId]);
  expect(tags).toEqual([]);
  const [e] = await exec('SELECT applied_rule_ids FROM entries WHERE id = ?', [entryId]);
  expect(JSON.parse(String(e.applied_rule_ids))).toContain('r-backfill-actions');
});

test('editing a transaction runs rules flagged runOnEdit and records them once', async () => {
  const { exec } = await seededDb();
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -25, currency: 'USD',
    merchant: 'Corner Store', categoryId: 'food', date: '2026-06-03', skipRules: true,
  });
  const [row] = await exec("SELECT id FROM entries WHERE description = 'Corner Store'");
  const entryId = String(row.id);

  await applyMutation(exec, 'createRule', {
    id: 'r-on-edit', ledgerId: 'personal', name: 'Rename rule',
    condition: { field: 'merchant', op: 'contains', value: 'Whole Foods' },
    actions: [{ type: 'set_category', categoryId: 'shop' }],
    runOnEdit: true,
  });
  await applyMutation(exec, 'createRule', {
    id: 'r-insert-only', ledgerId: 'personal', name: 'Insert only',
    condition: { field: 'merchant', op: 'contains', value: 'Whole Foods' },
    actions: [{ type: 'set_category', categoryId: 'misc' }],
    runOnEdit: false,
  });

  await applyMutation(exec, 'updateTransaction', { id: entryId, patch: { merchant: 'Whole Foods Market' } });

  const cat = await exec(
    'SELECT category_id FROM postings WHERE entry_id = ? AND account_id IS NULL',
    [entryId],
  );
  expect(cat.map((r) => String(r.category_id))).toEqual(['shop']);
  const [e] = await exec('SELECT applied_rule_ids FROM entries WHERE id = ?', [entryId]);
  expect(JSON.parse(String(e.applied_rule_ids))).toEqual(['r-on-edit']);

  // A second edit re-runs the edit rule but does not duplicate the id or loop.
  await applyMutation(exec, 'updateTransaction', { id: entryId, patch: { note: 'lunch' } });
  const [e2] = await exec('SELECT applied_rule_ids, notes FROM entries WHERE id = ?', [entryId]);
  expect(JSON.parse(String(e2.applied_rule_ids))).toEqual(['r-on-edit']);
  expect(String(e2.notes)).toBe('lunch');
});
