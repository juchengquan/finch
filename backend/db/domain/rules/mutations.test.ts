import { test, expect } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { seededDb, seededAndAudited } from '@/backend/db/core/test-utils';
import { auditLedger } from '@/backend/db/core/entries';
import type { Condition, Action } from '@/shared/types/rules';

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
  const exec = await seededAndAudited();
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

  const balBefore = Number((await exec("SELECT current_balance AS b FROM accounts WHERE id = 'chk'"))[0].b);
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
  // The split rewrite deletes/re-inserts postings; the balance trigger would add
  // the account leg a second time unless the balance is recomputed.
  const balAfter = Number((await exec("SELECT current_balance AS b FROM accounts WHERE id = 'chk'"))[0].b);
  expect(balAfter).toBeCloseTo(balBefore, 2);
  expect(await auditLedger(exec, 'personal')).toEqual([]);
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


test('backfillRule matches category and summed amount across a split-tender entry once', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal',
    accounts: [{ accountId: 'chk', amount: -60 }, { accountId: 'sav', amount: -40 }],
    currency: 'USD', amount: -100, merchant: 'Furniture', categoryId: 'food',
    date: '2026-06-05', skipRules: true,
  });
  const [entry] = await exec("SELECT id FROM entries WHERE description = 'Furniture'");
  const entryId = String(entry.id);
  const actions: Action[] = [{ type: 'set_note', note: 'big furniture' }];
  const condition: Condition = {
    all: [
      { field: 'category_id', op: 'is', value: 'food' },
      { field: 'amount', op: 'gt', value: 80 },
    ],
  };
  await applyMutation(exec, 'createRule', {
    id: 'r-backfill-split-tender', ledgerId: 'personal', condition, actions,
  });
  await applyMutation(exec, 'backfillRule', { id: 'r-backfill-split-tender' });

  const [row] = await exec('SELECT notes, applied_rule_ids FROM entries WHERE id = ?', [entryId]);
  expect(String(row.notes)).toBe('big furniture');
  expect(JSON.parse(String(row.applied_rule_ids))).toEqual(['r-backfill-split-tender']);
  const acctLegs = await exec(
    'SELECT amount_base FROM postings WHERE entry_id = ? AND account_id IS NOT NULL', [entryId],
  );
  expect(acctLegs.length).toBe(2);
  expect(await auditLedger(exec, 'personal')).toEqual([]);
});

test('backfillRule records no applied_rule_ids when its only actions are dropped or no-ops', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -25, currency: 'USD',
    merchant: 'Case A', categoryId: 'food', date: '2026-06-06', skipRules: true,
  });
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -30, currency: 'USD',
    merchant: 'Case B', categoryId: 'food', date: '2026-06-06', skipRules: true,
  });
  const [a] = await exec("SELECT id FROM entries WHERE description = 'Case A'");
  const [b] = await exec("SELECT id FROM entries WHERE description = 'Case B'");
  await applyMutation(exec, 'setTransactionSplits', {
    id: String(b.id),
    splits: [{ categoryId: 'food', amount: -15 }, { categoryId: 'shop', amount: -15 }],
  });

  // refund on a negative account leg -> dropped by canRekind.
  await applyMutation(exec, 'createRule', {
    id: 'r-drop-kind', ledgerId: 'personal',
    condition: { field: 'merchant', op: 'is', value: 'Case A' },
    actions: [{ type: 'set_kind', kind: 'refund' }],
  });
  await applyMutation(exec, 'backfillRule', { id: 'r-drop-kind' });
  const [ar] = await exec('SELECT kind, applied_rule_ids FROM entries WHERE id = ?', [String(a.id)]);
  expect(String(ar.kind)).toBe('expense');
  expect(ar.applied_rule_ids).toBeNull();

  // set_category on an already-split entry -> skipped by applyRuleLegs.
  await applyMutation(exec, 'createRule', {
    id: 'r-drop-cat', ledgerId: 'personal',
    condition: { field: 'merchant', op: 'is', value: 'Case B' },
    actions: [{ type: 'set_category', categoryId: 'misc' }],
  });
  await applyMutation(exec, 'backfillRule', { id: 'r-drop-cat' });
  const [br] = await exec('SELECT applied_rule_ids FROM entries WHERE id = ?', [String(b.id)]);
  expect(br.applied_rule_ids).toBeNull();
  const catLegs = await exec(
    'SELECT category_id FROM postings WHERE entry_id = ? AND account_id IS NULL ORDER BY sort_order',
    [String(b.id)],
  );
  expect(catLegs.map((r) => String(r.category_id))).toEqual(['food', 'shop']);
  expect(await auditLedger(exec, 'personal')).toEqual([]);
});

test('edit re-runs runOnEdit but records no id for dropped/no-op actions', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -20, currency: 'USD',
    merchant: 'Drop Kind', categoryId: 'food', date: '2026-06-07', skipRules: true,
  });
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -40, currency: 'USD',
    merchant: 'Split Edit', categoryId: 'food', date: '2026-06-07', skipRules: true,
  });
  const [dk] = await exec("SELECT id FROM entries WHERE description = 'Drop Kind'");
  const [se] = await exec("SELECT id FROM entries WHERE description = 'Split Edit'");
  await applyMutation(exec, 'setTransactionSplits', {
    id: String(se.id),
    splits: [{ categoryId: 'food', amount: -20 }, { categoryId: 'shop', amount: -20 }],
  });
  await applyMutation(exec, 'createRule', {
    id: 'r-edit-drop-kind', ledgerId: 'personal', runOnEdit: true,
    condition: { field: 'merchant', op: 'is', value: 'Drop Kind' },
    actions: [{ type: 'set_kind', kind: 'refund' }],
  });
  await applyMutation(exec, 'createRule', {
    id: 'r-edit-drop-cat', ledgerId: 'personal', runOnEdit: true,
    condition: { field: 'merchant', op: 'is', value: 'Split Edit' },
    actions: [{ type: 'set_category', categoryId: 'misc' }],
  });

  await applyMutation(exec, 'updateTransaction', { id: String(dk.id), patch: { note: 'edited' } });
  await applyMutation(exec, 'updateTransaction', { id: String(se.id), patch: { note: 'edited' } });

  const [dkRow] = await exec('SELECT kind, applied_rule_ids FROM entries WHERE id = ?', [String(dk.id)]);
  expect(String(dkRow.kind)).toBe('expense');
  expect(dkRow.applied_rule_ids).toBeNull();
  const [seRow] = await exec('SELECT applied_rule_ids FROM entries WHERE id = ?', [String(se.id)]);
  expect(seRow.applied_rule_ids).toBeNull();
  const catLegs = await exec(
    'SELECT category_id FROM postings WHERE entry_id = ? AND account_id IS NULL ORDER BY sort_order',
    [String(se.id)],
  );
  expect(catLegs.map((r) => String(r.category_id))).toEqual(['food', 'shop']);
  expect(await auditLedger(exec, 'personal')).toEqual([]);
});

test('bulkRecategorize and setTransactionSplits skip runOnEdit rules', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createRule', {
    id: 'r-bulk-note', ledgerId: 'personal', runOnEdit: true,
    condition: { field: 'merchant', op: 'contains', value: 'Bulk' },
    actions: [{ type: 'set_note', note: 'rule hit' }],
  });
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -15, currency: 'USD',
    merchant: 'Bulk One', categoryId: 'food', date: '2026-06-08', skipRules: true,
  });
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -25, currency: 'USD',
    merchant: 'Bulk Two', categoryId: 'food', date: '2026-06-08', skipRules: true,
  });
  const [one] = await exec("SELECT id FROM entries WHERE description = 'Bulk One'");
  const [two] = await exec("SELECT id FROM entries WHERE description = 'Bulk Two'");
  await applyMutation(exec, 'bulkRecategorize', { ids: [String(one.id)], categoryId: 'shop' });
  await applyMutation(exec, 'setTransactionSplits', {
    id: String(two.id),
    splits: [{ categoryId: 'food', amount: -10 }, { categoryId: 'shop', amount: -15 }],
  });
  for (const id of [String(one.id), String(two.id)]) {
    const [row] = await exec('SELECT notes, applied_rule_ids FROM entries WHERE id = ?', [id]);
    expect(row.notes).toBeNull();
    expect(row.applied_rule_ids).toBeNull();
  }
  expect(await auditLedger(exec, 'personal')).toEqual([]);
});

// The link used to depend on the way in: a renamed merchant had none on add but had one
// after an edit, and with both actions the name won on a backfill only.
test('a rule links the merchant it names, else the one its new name belongs to: on add, edit and backfill', async () => {
  const cases: [string, Action[], string | null][] = [
    ['name only', [{ type: 'set_merchant', merchant: 'grab' }], 'cp-02'],
    ['a name nobody has', [{ type: 'set_merchant', merchant: 'No such merchant' }], null],
    ['both', [{ type: 'set_counterparty', counterpartyId: 'cp-x' }, { type: 'set_merchant', merchant: 'Grab' }], 'cp-x'],
    ['both, the other way round', [{ type: 'set_merchant', merchant: 'Grab' }, { type: 'set_counterparty', counterpartyId: 'cp-x' }], 'cp-x'],
    ['the name, and no link', [{ type: 'set_merchant', merchant: 'Grab' }, { type: 'set_counterparty', counterpartyId: null }], null],
    ['a deleted merchant', [{ type: 'set_merchant', merchant: 'Grab' }, { type: 'set_counterparty', counterpartyId: 'gone' }], 'cp-02'],
  ];
  for (const [name, actions, expected] of cases) {
    const { exec } = await seededDb();
    await applyMutation(exec, 'createCounterparty', { id: 'cp-x', name: 'Other' });
    // Linked to begin with, so losing the link shows too.
    await applyMutation(exec, 'createCounterparty', { id: 'cp-raw', name: 'RAW 123' });
    const add = async () => String((await applyMutation(exec, 'addTransaction', {
      ledgerId: 'personal', accountId: 'chk', amount: -5, merchant: 'RAW 123', date: '2026-06-01', time: `10:0${n++}`,
    }))!.entryId);
    let n = 0;
    const linkOf = async (id: string) => (await exec('SELECT counterparty_id AS c FROM entries WHERE id = ?', [id]))[0].c;
    const old = await add();
    const edited = await add();
    await applyMutation(exec, 'createRule', {
      id: 'r', ledgerId: 'personal', condition: { field: 'merchant', op: 'contains', value: 'RAW' }, actions, runOnEdit: true,
    });
    const added = await add();
    await applyMutation(exec, 'updateTransaction', { id: edited, patch: { note: 'x' } });
    await applyMutation(exec, 'backfillRule', { id: 'r' });
    expect([name, await linkOf(added), await linkOf(edited), await linkOf(old)]).toEqual([name, expected, expected, expected]);
  }
});
