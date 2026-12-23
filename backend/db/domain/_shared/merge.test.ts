// Merge actions for categories, tags and merchants. The SQL and guards mirror
// FinchCore's Categories/Tags/Counterparties merge, plus the RuleRefs and
// BudgetFilters repoint helpers. `seededAndAudited` audits the ledger after
// every test, so each merge is also checked for a clean result.

import { test, expect } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyMutation } from '@/backend/db/mutate';
import { seededAndAudited, seededDb } from '@/backend/db/core/test-utils';
import { auditLedger } from '@/backend/db/core/entries';
import { migrate, SCHEMA_VERSION } from '@/backend/db/core/schema';
import { buildPack } from '@/backend/db/core/pack';
import { importPackBytes, readState, withDb, _resetServerDbForTests } from '@/backend/db/core/server';
import type { Exec } from '@/backend/db/core/repo';

const n = async (exec: Exec, sql: string, bind: (string | number | null)[] = []): Promise<number> =>
  Number((await exec(sql, bind))[0].n);

/** The error a refused mutation throws (or null when it succeeds). */
async function refusal(p: Promise<unknown>): Promise<{ code?: string } | null> {
  return p.then(() => null, (e: { code?: string }) => e);
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

test('mergeCategory repoints postings (split legs too), scheduled rows, budgets and rules; deletes the source', async () => {
  const exec = await seededAndAudited();
  const source = 'food-groceries';
  const target = 'food';

  // A transaction split across the source and another category.
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -10, merchant: 'Split shop',
    date: '2026-05-20', categoryId: source,
  });
  const [tx] = await exec("SELECT id FROM entries WHERE description = 'Split shop'");
  const txId = String(tx.id);
  await applyMutation(exec, 'setTransactionSplits', {
    id: txId,
    splits: [
      { categoryId: source, amount: 4, description: null },
      { categoryId: 'rent', amount: 6, description: null },
    ],
  });

  // A scheduled template and one of its splits still name the source.
  await exec(
    `INSERT INTO scheduled_templates
       (id, ledger_id, name, kind, account_id, category_id, frequency, start_date, created_at, updated_at)
     VALUES ('sch-merge', 'personal', 'Merged schedule', 'expense', 'chk', ?, 'weekly',
             '2026-05-01', datetime('now'), datetime('now'))`,
    [source],
  );
  await exec(
    `INSERT INTO scheduled_splits (id, template_id, account_id, amount_pct, category_id, sort_order)
     VALUES ('sch-merge-s0', 'sch-merge', 'chk', 100, ?, 0)`,
    [source],
  );

  // A budget filtering on both, so the merge must dedup.
  await applyMutation(exec, 'createBudget', {
    id: 'bgt-merge', ledgerId: 'personal', name: 'Merged budget', amount: 100,
    categoryIds: [source, target], tagIds: [], counterpartyIds: [],
  });

  // A rule whose condition and both action shapes name the source.
  await applyMutation(exec, 'createRule', {
    id: 'rule-merge', ledgerId: 'personal',
    condition: { all: [{ field: 'category_id', op: 'in', value: [source, target] }] },
    actions: [
      { type: 'set_category', categoryId: source },
      { type: 'split', splits: [{ fraction: 1, categoryId: source }] },
    ],
  });

  await applyMutation(exec, 'mergeCategory', { sourceId: source, targetId: target });

  expect(await n(exec, 'SELECT COUNT(*) AS n FROM postings WHERE category_id = ?', [source])).toBe(0);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM categories WHERE id = ?', [source])).toBe(0);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM scheduled_templates WHERE category_id = ?', [source])).toBe(0);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM scheduled_splits WHERE category_id = ?', [source])).toBe(0);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM scheduled_templates WHERE category_id = ?', [target])).toBe(1);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM scheduled_splits WHERE category_id = ?', [target])).toBe(1);
  // Both split legs survive: the source leg is now the target, the other differs.
  expect(await n(exec,
    'SELECT COUNT(*) AS n FROM postings p JOIN entries e ON e.id = p.entry_id WHERE e.id = ? AND p.category_id = ?',
    [txId, target],
  )).toBe(1);
  expect(await n(exec,
    'SELECT COUNT(*) AS n FROM postings p JOIN entries e ON e.id = p.entry_id WHERE e.id = ? AND p.category_id IS NOT NULL',
    [txId],
  )).toBe(2);

  const [budget] = await exec('SELECT category_ids FROM budgets WHERE id = ?', ['bgt-merge']);
  expect(JSON.parse(String(budget.category_ids))).toEqual([target]);

  const [rule] = await exec('SELECT condition, actions FROM rules WHERE id = ?', ['rule-merge']);
  expect(JSON.parse(String(rule.condition))).toEqual({
    all: [{ field: 'category_id', op: 'in', value: [target] }],
  });
  expect(JSON.parse(String(rule.actions))).toEqual([
    { type: 'set_category', categoryId: target },
    { type: 'split', splits: [{ fraction: 1, categoryId: target }] },
  ]);
});

test('mergeCategory re-parents children under the target when the subtree fits', async () => {
  const exec = await seededAndAudited();
  // food (depth 1, one level of children) into rent (depth 1): 1 + 2 <= 3.
  await applyMutation(exec, 'mergeCategory', { sourceId: 'food', targetId: 'rent' });
  const [child] = await exec('SELECT parent_id FROM categories WHERE id = ?', ['food-groceries']);
  expect(String(child.parent_id)).toBe('rent');
});

test('mergeCategory promotes a child to top level when its subtree would pass the depth cap', async () => {
  const exec = await seededAndAudited();
  // Give food-coffee a 4-deep subtree: Espresso (3) -> L4 (4) -> L5 (5).
  await applyMutation(exec, 'createCategory', {
    ledgerId: 'personal', name: 'Espresso', parentId: 'food-coffee',
  });
  const espresso = (await exec("SELECT id FROM categories WHERE name = 'Espresso'"))[0].id;
  await applyMutation(exec, 'createCategory', {
    ledgerId: 'personal', name: 'L4', parentId: String(espresso),
  });
  const l4 = (await exec("SELECT id FROM categories WHERE name = 'L4'"))[0].id;
  await applyMutation(exec, 'createCategory', {
    ledgerId: 'personal', name: 'L5', parentId: String(l4),
  });
  // food into trans-fuel (depth 2): a leaf child fits (2 + 1 <= 5), the
  // four-deep one does not (2 + 4 > 5) and is promoted to top level.
  await applyMutation(exec, 'mergeCategory', { sourceId: 'food', targetId: 'trans-fuel' });
  const [leaf] = await exec('SELECT parent_id FROM categories WHERE id = ?', ['food-groceries']);
  expect(String(leaf.parent_id)).toBe('trans-fuel');
  const [deep] = await exec('SELECT parent_id FROM categories WHERE id = ?', ['food-coffee']);
  expect(deep.parent_id).toBeNull();
  // Its descendants ride along under it.
  const [grand] = await exec("SELECT parent_id FROM categories WHERE name = 'Espresso'");
  expect(String(grand.parent_id)).toBe('food-coffee');
});

test('mergeCategory keeps a child under the target when the merged subtree lands exactly at the cap', async () => {
  const exec = await seededAndAudited();
  // food-coffee's subtree becomes 3 deep: Espresso (3) -> L4 (4).
  await applyMutation(exec, 'createCategory', {
    ledgerId: 'personal', name: 'Espresso', parentId: 'food-coffee',
  });
  const espresso = (await exec("SELECT id FROM categories WHERE name = 'Espresso'"))[0].id;
  await applyMutation(exec, 'createCategory', {
    ledgerId: 'personal', name: 'L4', parentId: String(espresso),
  });
  // food into trans-fuel (depth 2): 2 + 3 = 5, exactly the cap -> stays.
  await applyMutation(exec, 'mergeCategory', { sourceId: 'food', targetId: 'trans-fuel' });
  const [deep] = await exec('SELECT parent_id FROM categories WHERE id = ?', ['food-coffee']);
  expect(String(deep.parent_id)).toBe('trans-fuel');
});

test('mergeCategories validates every source before writing anything', async () => {
  const exec = await seededAndAudited();
  const source = 'food-groceries';

  // Give the valid source real references: a posting, a child, a budget filter
  // and a rule action. Otherwise moving validateMerge after mergeOne would
  // still pass, because there would be nothing to wrongly move.
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -7, merchant: 'Guard shop',
    date: '2026-05-20', categoryId: source,
  });
  await applyMutation(exec, 'createCategory', {
    ledgerId: 'personal', name: 'Guard child', parentId: source,
  });
  await applyMutation(exec, 'createBudget', {
    id: 'bgt-guard', ledgerId: 'personal', name: 'Guard budget', amount: 20,
    categoryIds: [source], tagIds: [], counterpartyIds: [],
  });
  await applyMutation(exec, 'createRule', {
    id: 'rule-guard', ledgerId: 'personal',
    condition: { all: [{ field: 'category_id', op: 'is', value: source }] },
    actions: [{ type: 'set_category', categoryId: source }],
  });

  const before = await n(exec, 'SELECT COUNT(*) AS n FROM postings WHERE category_id = ?', [source]);
  expect(before).toBeGreaterThan(0);
  const beforeTarget = await n(exec, 'SELECT COUNT(*) AS n FROM postings WHERE category_id = ?', ['food']);

  const err = await refusal(applyMutation(exec, 'mergeCategories', {
    sourceIds: [source, 'missing-category'], targetId: 'food',
  }));
  expect(err?.code).toBe('error.notFound.category');

  // The valid source is untouched: still there, with every reference intact.
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM categories WHERE id = ?', [source])).toBe(1);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM postings WHERE category_id = ?', [source])).toBe(before);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM postings WHERE category_id = ?', ['food'])).toBe(beforeTarget);
  const [child] = await exec("SELECT parent_id FROM categories WHERE name = 'Guard child'");
  expect(String(child.parent_id)).toBe(source);
  const [budget] = await exec('SELECT category_ids FROM budgets WHERE id = ?', ['bgt-guard']);
  expect(JSON.parse(String(budget.category_ids))).toEqual([source]);
  const [rule] = await exec('SELECT condition, actions FROM rules WHERE id = ?', ['rule-guard']);
  expect(JSON.parse(String(rule.condition))).toEqual({ all: [{ field: 'category_id', op: 'is', value: source }] });
  expect(JSON.parse(String(rule.actions))).toEqual([{ type: 'set_category', categoryId: source }]);
});

test('mergeCategories folds several sources into one target', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'mergeCategories', {
    sourceIds: ['food-groceries', 'food-restaurants'], targetId: 'food',
  });
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM categories WHERE id IN (?,?)', ['food-groceries', 'food-restaurants'])).toBe(0);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM postings WHERE category_id IN (?,?)', ['food-groceries', 'food-restaurants'])).toBe(0);
});

test('category merge refusals: self, missing, kind mismatch, descendant, system, empty', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'Salary', type: 'income' });
  const [income] = await exec("SELECT id FROM categories WHERE name = 'Salary'");
  const [sys] = await exec("SELECT id FROM categories WHERE ledger_id = 'personal' AND system IS NOT NULL LIMIT 1");

  const cases: [Record<string, unknown>, string][] = [
    [{ sourceId: 'food', targetId: 'food' }, 'error.category.mergeSelf'],
    [{ sourceId: 'food', targetId: 'missing' }, 'error.notFound.category'],
    [{ sourceId: 'missing', targetId: 'food' }, 'error.notFound.category'],
    [{ sourceId: 'food', targetId: String(income.id) }, 'error.category.mergeKind'],
    [{ sourceId: 'food', targetId: 'food-groceries' }, 'error.category.mergeDescendant'],
    [{ sourceId: String(sys.id), targetId: 'food' }, 'error.category.system'],
    [{ sourceId: 'food', targetId: String(sys.id) }, 'error.category.system'],
  ];
  for (const [args, code] of cases) {
    expect((await refusal(applyMutation(exec, 'mergeCategory', args)))?.code).toBe(code);
  }
  expect((await refusal(applyMutation(exec, 'mergeCategories', {
    sourceIds: [], targetId: 'food',
  })))?.code).toBe('error.invalidArgs');
});

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

test('mergeTag moves entry_tags (dedup), budget filters and rule tag actions (dedup)', async () => {
  const exec = await seededAndAudited();
  const source = 'tag-reimburse';
  const target = 'tag-business';
  // t03 carries BOTH tags; t02 carries ONLY the source, so deleting the
  // INSERT OR IGNORE repoint would leave t02 untagged.
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entry_tags WHERE entry_id = ? AND tag_id IN (?,?)', ['t03', source, target])).toBe(2);
  await exec('INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)', ['t02', source]);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entry_tags WHERE entry_id = ? AND tag_id IN (?,?)', ['t02', source, target])).toBe(1);

  await applyMutation(exec, 'createBudget', {
    id: 'bgt-tag', ledgerId: 'personal', name: 'Tag budget', amount: 50,
    categoryIds: [], tagIds: [source, target], counterpartyIds: [],
  });
  await applyMutation(exec, 'createRule', {
    id: 'rule-tag', ledgerId: 'personal',
    condition: { all: [{ field: 'tag_id', op: 'has', value: source }] },
    actions: [
      { type: 'add_tag', tagId: source },
      { type: 'add_tag', tagId: source },
      { type: 'remove_tag', tagId: source },
      { type: 'add_tag', tagId: target },
    ],
  });

  await applyMutation(exec, 'mergeTag', { sourceId: source, targetId: target });

  expect(await n(exec, 'SELECT COUNT(*) AS n FROM tags WHERE id = ?', [source])).toBe(0);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entry_tags WHERE entry_id = ? AND tag_id = ?', ['t03', target])).toBe(1);
  // The source-only entry now carries the target, once.
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entry_tags WHERE entry_id = ? AND tag_id = ?', ['t02', target])).toBe(1);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entry_tags WHERE entry_id = ?', ['t02'])).toBe(1);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entry_tags WHERE tag_id = ?', [source])).toBe(0);

  const [budget] = await exec('SELECT tag_ids FROM budgets WHERE id = ?', ['bgt-tag']);
  expect(JSON.parse(String(budget.tag_ids))).toEqual([target]);

  const [rule] = await exec('SELECT actions FROM rules WHERE id = ?', ['rule-tag']);
  expect(JSON.parse(String(rule.actions))).toEqual([
    { type: 'add_tag', tagId: target },
    { type: 'remove_tag', tagId: target },
  ]);
});

test('mergeTags folds several sources into one target', async () => {
  const exec = await seededAndAudited();
  // t03 carries tag-reimburse, t05 carries tag-tax.
  await applyMutation(exec, 'createBudget', {
    id: 'bgt-tags-many', ledgerId: 'personal', name: 'Many tags budget', amount: 30,
    categoryIds: [], tagIds: ['tag-reimburse', 'tag-tax'], counterpartyIds: [],
  });
  await applyMutation(exec, 'createRule', {
    id: 'rule-tags-many', ledgerId: 'personal',
    condition: { all: [] },
    actions: [{ type: 'add_tag', tagId: 'tag-reimburse' }, { type: 'add_tag', tagId: 'tag-tax' }],
  });

  await applyMutation(exec, 'mergeTags', {
    sourceIds: ['tag-reimburse', 'tag-tax'], targetId: 'tag-business',
  });

  expect(await n(exec, 'SELECT COUNT(*) AS n FROM tags WHERE id IN (?,?)', ['tag-reimburse', 'tag-tax'])).toBe(0);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entry_tags WHERE tag_id IN (?,?)', ['tag-reimburse', 'tag-tax'])).toBe(0);
  // Both entries' references moved; t03 already had the target, so it stays once.
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entry_tags WHERE entry_id = ? AND tag_id = ?', ['t05', 'tag-business'])).toBe(1);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entry_tags WHERE entry_id = ? AND tag_id = ?', ['t03', 'tag-business'])).toBe(1);

  const [budget] = await exec('SELECT tag_ids FROM budgets WHERE id = ?', ['bgt-tags-many']);
  expect(JSON.parse(String(budget.tag_ids))).toEqual(['tag-business']);
  const [rule] = await exec('SELECT actions FROM rules WHERE id = ?', ['rule-tags-many']);
  expect(JSON.parse(String(rule.actions))).toEqual([{ type: 'add_tag', tagId: 'tag-business' }]);
});

test('tag merge refusals: self, missing, empty list', async () => {
  const exec = await seededAndAudited();
  expect((await refusal(applyMutation(exec, 'mergeTag', { sourceId: 'tag-tax', targetId: 'tag-tax' })))?.code)
    .toBe('error.tag.mergeSelf');
  expect((await refusal(applyMutation(exec, 'mergeTag', { sourceId: 'tag-tax', targetId: 'missing' })))?.code)
    .toBe('error.notFound.tag');
  expect((await refusal(applyMutation(exec, 'mergeTag', { sourceId: 'missing', targetId: 'tag-tax' })))?.code)
    .toBe('error.notFound.tag');
  expect((await refusal(applyMutation(exec, 'mergeTags', { sourceIds: [], targetId: 'tag-tax' })))?.code)
    .toBe('error.invalidArgs');
});

// ---------------------------------------------------------------------------
// Merchants
// ---------------------------------------------------------------------------

test('mergeCounterparty repoints entries, budget filters and rule refs; deletes the source', async () => {
  const exec = await seededAndAudited();
  const source = 'cp-02';
  const target = 'cp-03';

  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -12, merchant: 'Grab',
    counterpartyId: source, date: '2026-05-20',
  });
  await applyMutation(exec, 'createBudget', {
    id: 'bgt-cp', ledgerId: 'personal', name: 'Merchant budget', amount: 80,
    categoryIds: [], tagIds: [], counterpartyIds: [source, target],
  });
  await applyMutation(exec, 'createRule', {
    id: 'rule-cp', ledgerId: 'personal',
    condition: { all: [{ field: 'counterparty_id', op: 'is', value: source }] },
    actions: [{ type: 'set_counterparty', counterpartyId: source }],
  });

  await applyMutation(exec, 'mergeCounterparty', { sourceId: source, targetId: target });

  expect(await n(exec, 'SELECT COUNT(*) AS n FROM counterparties WHERE id = ?', [source])).toBe(0);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entries WHERE counterparty_id = ?', [source])).toBe(0);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entries WHERE counterparty_id = ?', [target])).toBeGreaterThan(0);

  const [budget] = await exec('SELECT counterparty_ids FROM budgets WHERE id = ?', ['bgt-cp']);
  expect(JSON.parse(String(budget.counterparty_ids))).toEqual([target]);

  const [rule] = await exec('SELECT condition, actions FROM rules WHERE id = ?', ['rule-cp']);
  expect(JSON.parse(String(rule.condition))).toEqual({
    all: [{ field: 'counterparty_id', op: 'is', value: target }],
  });
  expect(JSON.parse(String(rule.actions))).toEqual([{ type: 'set_counterparty', counterpartyId: target }]);
});

test('mergeCounterparties folds several sources into one target', async () => {
  const exec = await seededAndAudited();
  const sources = ['cp-02', 'cp-04'];
  const target = 'cp-03';

  for (const id of sources) {
    await applyMutation(exec, 'addTransaction', {
      ledgerId: 'personal', accountId: 'chk', amount: -9, merchant: `Shop ${id}`,
      counterpartyId: id, date: '2026-05-20',
    });
  }
  await applyMutation(exec, 'createBudget', {
    id: 'bgt-cps-many', ledgerId: 'personal', name: 'Many merchants budget', amount: 40,
    categoryIds: [], tagIds: [], counterpartyIds: sources,
  });
  for (const id of sources) {
    await applyMutation(exec, 'createRule', {
      id: `rule-${id}`, ledgerId: 'personal',
      condition: { all: [{ field: 'counterparty_id', op: 'is', value: id }] },
      actions: [{ type: 'set_counterparty', counterpartyId: id }],
    });
  }

  await applyMutation(exec, 'mergeCounterparties', { sourceIds: sources, targetId: target });

  expect(await n(exec, 'SELECT COUNT(*) AS n FROM counterparties WHERE id IN (?,?)', sources)).toBe(0);
  expect(await n(exec, 'SELECT COUNT(*) AS n FROM entries WHERE counterparty_id IN (?,?)', sources)).toBe(0);
  // Both sources' entries moved onto the target.
  expect(await n(exec,
    'SELECT COUNT(*) AS n FROM entries WHERE counterparty_id = ? AND description IN (?,?)',
    [target, 'Shop cp-02', 'Shop cp-04'],
  )).toBe(2);

  const [budget] = await exec('SELECT counterparty_ids FROM budgets WHERE id = ?', ['bgt-cps-many']);
  expect(JSON.parse(String(budget.counterparty_ids))).toEqual([target]);
  for (const id of sources) {
    const [rule] = await exec('SELECT condition, actions FROM rules WHERE id = ?', [`rule-${id}`]);
    expect(JSON.parse(String(rule.condition))).toEqual({
      all: [{ field: 'counterparty_id', op: 'is', value: target }],
    });
    expect(JSON.parse(String(rule.actions))).toEqual([{ type: 'set_counterparty', counterpartyId: target }]);
  }
});

test('merchant merge refusals: self, missing, empty list', async () => {
  const exec = await seededAndAudited();
  expect((await refusal(applyMutation(exec, 'mergeCounterparty', { sourceId: 'cp-01', targetId: 'cp-01' })))?.code)
    .toBe('error.counterparty.mergeSelf');
  expect((await refusal(applyMutation(exec, 'mergeCounterparty', { sourceId: 'cp-01', targetId: 'missing' })))?.code)
    .toBe('error.notFound.counterparty');
  expect((await refusal(applyMutation(exec, 'mergeCounterparties', { sourceIds: [], targetId: 'cp-01' })))?.code)
    .toBe('error.invalidArgs');
});

// ---------------------------------------------------------------------------
// A merged ledger survives a .finch pack round-trip
// ---------------------------------------------------------------------------

test('a .finch pack of merged data reopens and audits clean', async () => {
  const { exec, driver, close } = await seededDb();
  const tmpDb = path.join(os.tmpdir(), `finch-merge-pack-${Date.now()}.sqlite3`);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-merge-import-'));
  const previous = process.env.FINCH_DB_DIR;
  try {
    await applyMutation(exec, 'mergeCategory', { sourceId: 'food-groceries', targetId: 'food' });
    await applyMutation(exec, 'mergeTag', { sourceId: 'tag-reimburse', targetId: 'tag-business' });
    await applyMutation(exec, 'mergeCounterparty', { sourceId: 'cp-02', targetId: 'cp-03' });

    // A self-contained snapshot of the merged ledger, with its metadata row.
    await migrate(exec, { fresh: true });
    driver.prepare('VACUUM INTO ?').run(tmpDb);
    const dbBytes = new Uint8Array(await fs.readFile(tmpDb));
    const { bytes } = await buildPack({
      dbBytes,
      attachmentFiles: [],
      meta: {
        appVersion: '1.0.0',
        schemaVersion: SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        exportedFrom: { device: 'web' },
        rowCounts: {},
      },
    });

    process.env.FINCH_DB_DIR = dir;
    _resetServerDbForTests();
    const imported = await importPackBytes(bytes);
    expect(imported.ok).toBe(true);

    const state = await readState();
    expect(state.categories.some((c) => c.id === 'food-groceries')).toBe(false);
    expect(state.tags.some((t) => t.id === 'tag-reimburse')).toBe(false);
    expect(state.counterparties.some((c) => c.id === 'cp-02')).toBe(false);
    const problems = await withDb(({ exec: liveExec }) => auditLedger(liveExec));
    expect(problems).toEqual([]);
  } finally {
    _resetServerDbForTests();
    if (previous === undefined) delete process.env.FINCH_DB_DIR;
    else process.env.FINCH_DB_DIR = previous;
    await fs.rm(dir, { recursive: true, force: true });
    for (const sfx of ['', '-wal', '-shm']) await fs.unlink(tmpDb + sfx).catch(() => {});
    close();
  }
});
