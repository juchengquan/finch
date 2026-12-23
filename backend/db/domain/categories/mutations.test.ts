import { test, expect } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { seededAndAudited, seededDb } from '@/backend/db/core/test-utils';
import { openDb, execFor } from '@/backend/db/core/driver';
import { buildPack, parsePack, extractPack } from '@/backend/db/core/pack';
import { auditLedger } from '@/backend/db/core/entries';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { I18nError } from '@/shared/i18n-error';
import { listCategories, monthlyByCategory, categorySpend } from '@/backend/db/queries/categories';

// Categories nest at most MAX_CATEGORY_DEPTH (5) levels; the seeded tree is
// food (1) -> food-coffee (2). These build on top of that.
const catId = async (exec: Awaited<ReturnType<typeof seededAndAudited>>, name: string) =>
  (await listCategories(exec, 'personal')).find((c) => c.name === name)!.id;

test('createCategory allows a 5-deep chain and rejects a 6th level', async () => {
  const exec = await seededAndAudited();
  // food (1) -> food-coffee (2) -> L3 (3) -> L4 (4) -> L5 (5).
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'L3', parentId: 'food-coffee' });
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'L4', parentId: await catId(exec, 'L3') });
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'L5', parentId: await catId(exec, 'L4') });
  const cats = await listCategories(exec, 'personal');
  expect(cats.find((c) => c.name === 'L5')!.parentId).toBe(await catId(exec, 'L4'));

  // A 6th level is rejected with the structured depth-cap error.
  let err: unknown;
  try {
    await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'L6', parentId: await catId(exec, 'L5') });
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(I18nError);
  expect((err as I18nError).code).toBe('error.category.depthCap');
});

test('updateCategory move: a subtree that fits within 5 levels is allowed, one that does not is rejected', async () => {
  const exec = await seededAndAudited();
  // food-coffee's subtree becomes 3 deep: food-coffee -> L3 -> L4.
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'L3', parentId: 'food-coffee' });
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'L4', parentId: await catId(exec, 'L3') });
  // A depth-3 destination: trans (1) -> trans-fuel (2) -> T3 (3).
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'T3', parentId: 'trans-fuel' });

  // 3 (destination) + 3 (subtree) = 6 > 5 -> reject.
  await expect(
    applyMutation(exec, 'updateCategory', {
      id: 'food-coffee', patch: { parentId: await catId(exec, 'T3') },
    }),
  ).rejects.toThrow(/five levels/i);

  // Exactly at the cap: 2 (destination) + 3 (subtree) = 5 -> allowed.
  await applyMutation(exec, 'updateCategory', {
    id: 'food-coffee', patch: { parentId: 'food-groceries' },
  });
  const cats = await listCategories(exec, 'personal');
  expect(cats.find((c) => c.id === 'food-coffee')!.parentId).toBe('food-groceries');
});

test('updateCategory rejects moving a node under its own descendant (cycle)', async () => {
  const exec = await seededAndAudited();
  await expect(
    applyMutation(exec, 'updateCategory', {
      id: 'food', patch: { parentId: 'food-coffee' },
    }),
  ).rejects.toThrow(/descendant/i);
});

test('deleteCategory promotes children to top-level (ON DELETE SET NULL)', async () => {
  const exec = await seededAndAudited();
  // 'food' has demo children. Delete it; the children should survive as top-level.
  await applyMutation(exec, 'deleteCategory', { id: 'food' });
  const after = await listCategories(exec, 'personal');
  const groceries = after.find((c) => c.id === 'food-groceries')!;
  expect(groceries).toBeTruthy();
  expect(groceries.parentId).toBeNull();
});

test('createCategory inserts a ledger-scoped category', async () => {
  const exec = await seededAndAudited();
  const before = Number((await exec("SELECT count(*) AS n FROM categories WHERE ledger_id = 'personal'"))[0].n);
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'Travel', type: 'expense', icon: 'plane' });
  const rows = await exec("SELECT * FROM categories WHERE name = 'Travel' AND ledger_id = 'personal'");
  expect(rows.length).toBe(1);
  expect(String(rows[0].kind)).toBe('expense');
  expect(String(rows[0].icon)).toBe('plane');
  const after = Number((await exec("SELECT count(*) AS n FROM categories WHERE ledger_id = 'personal'"))[0].n);
  expect(after).toBe(before + 1);
});

test('createCategory rejects an empty name', async () => {
  const exec = await seededAndAudited();
  await expect(applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: '  ' })).rejects.toThrow();
});

test('updateCategory edits name/type/icon/color', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'updateCategory', { id: 'food', patch: { name: 'Food & Drink', type: 'income', icon: 'coins', color: '#8085dc' } });
  const [c] = await exec("SELECT name, kind, icon, color FROM categories WHERE id = 'food'");
  expect(String(c.name)).toBe('Food & Drink');
  expect(String(c.kind)).toBe('income');
  expect(String(c.icon)).toBe('coins');
  expect(String(c.color)).toBe('#8085dc');
});

test('createCategory persists icon + color, and listCategories returns color', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'Travel', type: 'expense', icon: 'car', color: '#00a6ae' });
  const cat = (await listCategories(exec, 'personal')).find((c) => c.name === 'Travel')!;
  expect(cat.icon).toBe('car');
  expect(cat.color).toBe('#00a6ae');
  // Seeded categories keep their JSON color too.
  expect((await listCategories(exec, 'personal')).find((c) => c.id === 'food')!.color).toBe('#d16b7a');
});

test('deleteCategory uncategorizes its transactions', async () => {
  const exec = await seededAndAudited();
  const before = Number((await exec("SELECT COUNT(*) AS n FROM categories WHERE id = 'food'"))[0].n);
  expect(before).toBe(1);
  // §2: category is referenced by postings (category_id FK with SET NULL).
  const tagged = Number((await exec("SELECT COUNT(*) AS n FROM postings WHERE category_id = 'food'"))[0].n);
  expect(tagged).toBeGreaterThan(0);
  await applyMutation(exec, 'deleteCategory', { id: 'food' });
  expect(Number((await exec("SELECT COUNT(*) AS n FROM categories WHERE id = 'food'"))[0].n)).toBe(0);
  // FK is SET NULL on postings: those postings survive but become uncategorized.
  expect(Number((await exec("SELECT COUNT(*) AS n FROM postings WHERE category_id = 'food'"))[0].n)).toBe(0);
});

test('deleteCategory: scheduled_templates.category_id is SET NULL (used to be RESTRICT)', async () => {
  const exec = await seededAndAudited();
  // §2: scheduled_templates.kind uses the entry kind values (expense/income/etc).
  await exec(
    `INSERT INTO scheduled_templates
       (id, ledger_id, name, kind, account_id, category_id, frequency,
        start_date, created_at, updated_at)
     VALUES ('sch-food','personal','Weekly groceries','expense','chk','food','weekly',
             '2026-05-01', datetime('now'), datetime('now'))`,
  );
  // Pre-fix this would throw "FOREIGN KEY constraint failed" (RESTRICT).
  await applyMutation(exec, 'deleteCategory', { id: 'food' });
  const [row] = await exec("SELECT category_id FROM scheduled_templates WHERE id = 'sch-food'");
  expect(row.category_id).toBeNull();
});

test('categories: list + monthly spend', async () => {
  const exec = await seededAndAudited();
  expect((await listCategories(exec, 'personal')).length).toBe(15); // 8 top-level + 7 demo subcategories
  const spend = await monthlyByCategory(exec, 'personal', '2026-05');
  const food = spend.find((c) => c.id === 'food')!;
  expect(food.spent).toBeGreaterThan(0);
  // Food spend should equal the sum of confirmed food expenses.
  expect(food.spent).toBeCloseTo(6.75 + 84.32 + 42.18 + 14.2 + 29.84, 2);

  // All-time map spans the full seed history — the prior-year `h*` rows
  // (groceries + dining) push the total well above the original Mar/Apr/May
  // sum; assert at least that minimum so it stays a meaningful regression test.
  const map = await categorySpend(exec, 'personal');
  expect(map.food).toBeGreaterThanOrEqual(6.75 + 84.32 + 42.18 + 14.2 + 29.84 + 132.8 + 96.5);
});

test('categories: 2-level tree — parent_id wires children, build+rollup behave', async () => {
  const exec = await seededAndAudited();
  const { buildCategoryTree, rollupCategorySpend } = await import('@/backend/db/queries/categories');
  const cats = await listCategories(exec, 'personal');

  // Seeded demo children carry their parent id.
  const groceries = cats.find((c) => c.id === 'food-groceries')!;
  expect(groceries.parentId).toBe('food');
  const food = cats.find((c) => c.id === 'food')!;
  expect(food.parentId).toBeNull();

  // Tree groups children under their parent; childless parents come back with [].
  const tree = buildCategoryTree(cats);
  const foodNode = tree.find((n) => n.parent.id === 'food')!;
  expect(foodNode.children.map((c) => c.id).sort()).toEqual(
    ['food-coffee', 'food-groceries', 'food-restaurants'].sort(),
  );
  expect(tree.find((n) => n.parent.id === 'rent')!.children).toEqual([]);

  // rollupCategorySpend folds child totals into the parent bucket.
  const rolled = rollupCategorySpend({ food: 10, 'food-groceries': 30, 'food-coffee': 5 }, cats);
  expect(rolled.food).toBe(10 + 30 + 5);
  expect(rolled['food-groceries']).toBe(30); // children keep their own line too
});

test('rollupCategorySpend folds grandchild → child → parent (3-level)', async () => {
  // Synthetic 3-level tree so the test is independent of the seed.
  const cats = [
    { id: 'food',  parentId: null },
    { id: 'rest',  parentId: 'food' },
    { id: 'japan', parentId: 'rest' },
  ];
  const { rollupCategorySpend } = await import('@/backend/db/queries/categories');
  const rolled = rollupCategorySpend({ food: 10, rest: 20, japan: 30 }, cats);
  expect(rolled.japan).toBe(30);          // leaf stays alone
  expect(rolled.rest).toBe(20 + 30);       // child = own + grandchild
  expect(rolled.food).toBe(10 + 20 + 30);  // root = own + child + grandchild
});

test('expandDescendants returns the configured ids plus every descendant', async () => {
  const cats = [
    { id: 'food',     parentId: null },
    { id: 'rest',     parentId: 'food' },
    { id: 'japan',    parentId: 'rest' },
    { id: 'thai',     parentId: 'rest' },
    { id: 'grocery',  parentId: 'food' },
    { id: 'rent',     parentId: null },
  ];
  const { expandDescendants } = await import('@/shared/categories');
  const set = expandDescendants(['food'], cats);
  expect(set).toEqual(new Set(['food', 'rest', 'japan', 'thai', 'grocery']));
  // Already-deep ids stay (no double-add).
  expect(expandDescendants(['japan'], cats)).toEqual(new Set(['japan']));
  // Multiple roots merge.
  expect(expandDescendants(['food', 'rent'], cats)).toEqual(
    new Set(['food', 'rest', 'japan', 'thai', 'grocery', 'rent']),
  );
});

test('a system category (opening balance, adjustment, fx) cannot be deleted, re-typed or re-parented', async () => {
  const exec = await seededAndAudited();
  const sys = await exec("SELECT id, system FROM categories WHERE ledger_id = 'personal' AND system IS NOT NULL");
  expect(sys.length).toBeGreaterThan(0);
  for (const { id } of sys) {
    for (const [action, args] of [
      ['deleteCategory', { id }],
      ['updateCategory', { id, patch: { type: 'expense' } }],
      ['updateCategory', { id, patch: { parentId: 'food' } }],
    ] as const) {
      const err = await applyMutation(exec, action, args).then(() => null, (e) => e);
      expect(err?.code).toBe('error.category.system');
    }
  }
  expect((await exec("SELECT id FROM categories WHERE ledger_id = 'personal' AND system IS NOT NULL")).length).toBe(sys.length);
  // Renaming one is still fine.
  await applyMutation(exec, 'updateCategory', { id: String(sys[0].id), patch: { name: 'Starting balances' } });
});

// --- setCategoryOrder -------------------------------------------------------

test('setCategoryOrder applies every move in one batch (parent + sort order)', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'setCategoryOrder', {
    moves: [
      { id: 'food-groceries', parentId: 'rent', sortOrder: 7 },
      { id: 'food-coffee', parentId: 'rent', sortOrder: 8 },
    ],
  });
  const rows = await exec(
    "SELECT id, parent_id, sort_order FROM categories WHERE id IN ('food-groceries','food-coffee') ORDER BY id",
  );
  expect(rows).toEqual([
    { id: 'food-coffee', parent_id: 'rent', sort_order: 8 },
    { id: 'food-groceries', parent_id: 'rent', sort_order: 7 },
  ]);
});

test('setCategoryOrder: the first invalid move leaves every row unchanged', async () => {
  const exec = await seededAndAudited();
  const snapshot = () =>
    exec('SELECT id, parent_id, sort_order, updated_at FROM categories ORDER BY id');
  const before = await snapshot();
  await expect(
    applyMutation(exec, 'setCategoryOrder', {
      moves: [
        // Valid on its own: Groceries moves under Rent.
        { id: 'food-groceries', parentId: 'rent', sortOrder: 4 },
        // Invalid: Food cannot move under its own descendant.
        { id: 'food', parentId: 'food-coffee', sortOrder: 0 },
      ],
    }),
  ).rejects.toThrow(/descendant/i);
  expect(await snapshot()).toEqual(before);
});

test('setCategoryOrder: a system row can be reordered among siblings but not re-parented', async () => {
  const exec = await seededAndAudited();
  const [sys] = await exec("SELECT id, parent_id FROM categories WHERE system = 'opening' LIMIT 1");
  const sysId = String(sys.id);
  expect(sys.parent_id).toBeNull();

  // Same parent (null) + a new sort order: allowed.
  await applyMutation(exec, 'setCategoryOrder', {
    moves: [{ id: sysId, parentId: null, sortOrder: 42 }],
  });
  const [after] = await exec('SELECT parent_id, sort_order FROM categories WHERE id = ?', [sysId]);
  expect(after).toEqual({ parent_id: null, sort_order: 42 });

  // Changing its parent: refused.
  await expect(
    applyMutation(exec, 'setCategoryOrder', {
      moves: [{ id: sysId, parentId: 'food', sortOrder: 0 }],
    }),
  ).rejects.toThrow(/bookkeeping/i);
  const [unchanged] = await exec('SELECT parent_id, sort_order FROM categories WHERE id = ?', [sysId]);
  expect(unchanged).toEqual({ parent_id: null, sort_order: 42 });
});

// --- copyCategories ---------------------------------------------------------

test('copyCategories preserves the tree, reuses existing matches and returns a count', async () => {
  const exec = await seededAndAudited();
  // The target already has the top-level category under the same name.
  await exec(
    "INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at) VALUES ('fam-food','family',NULL,'Food & Dining','expense',0,datetime('now'),datetime('now'))",
  );
  const systemBefore = Number(
    (await exec("SELECT count(*) AS n FROM categories WHERE ledger_id = 'family' AND system IS NOT NULL"))[0].n,
  );

  const first = await applyMutation(exec, 'copyCategories', {
    fromLedgerId: 'personal',
    toLedgerId: 'family',
  });
  expect(first.count).toBeGreaterThan(0);

  // No duplicate top-level Food & Dining; its children attached to the existing one.
  const foods = await exec(
    "SELECT id FROM categories WHERE ledger_id = 'family' AND name = 'Food & Dining'",
  );
  expect(foods.map((r) => String(r.id))).toEqual(['fam-food']);
  const [restaurants] = await exec(
    "SELECT parent_id FROM categories WHERE ledger_id = 'family' AND name = 'Restaurants'",
  );
  expect(restaurants.parent_id).toBe('fam-food');
  // System rows are never copied.
  expect(
    Number((await exec("SELECT count(*) AS n FROM categories WHERE ledger_id = 'family' AND system IS NOT NULL"))[0].n),
  ).toBe(systemBefore);

  // Idempotent: everything matches now, so nothing new is inserted.
  const again = await applyMutation(exec, 'copyCategories', {
    fromLedgerId: 'personal',
    toLedgerId: 'family',
  });
  expect(again.count).toBe(0);
});

test('copyCategories with ids pulls in the ancestors', async () => {
  const exec = await seededAndAudited();
  const result = await applyMutation(exec, 'copyCategories', {
    fromLedgerId: 'personal',
    toLedgerId: 'family',
    ids: ['food-coffee'],
  });
  expect(result.count).toBe(2); // Coffee + its ancestor Food & Dining
  const [food] = await exec(
    "SELECT id FROM categories WHERE ledger_id = 'family' AND name = 'Food & Dining'",
  );
  const [coffee] = await exec(
    "SELECT parent_id FROM categories WHERE ledger_id = 'family' AND name = 'Coffee & Drinks'",
  );
  expect(coffee.parent_id).toBe(food.id);
});

test('a .finch pack of copied data reopens and audits clean', async () => {
  const { exec, driver, close } = await seededDb();
  const root = await mkdtemp(path.join(os.tmpdir(), 'finch-copy-pack-'));
  try {
    const copiedCats = await applyMutation(exec, 'copyCategories', {
      fromLedgerId: 'personal',
      toLedgerId: 'family',
    });
    const copiedTags = await applyMutation(exec, 'copyTags', {
      fromLedgerId: 'personal',
      toLedgerId: 'family',
    });
    // The pack must contain copied data, not just an unchanged ledger.
    expect(copiedCats.count).toBeGreaterThan(0);
    expect(copiedTags.count).toBeGreaterThan(0);

    const dbPath = path.join(root, 'copy.sqlite3');
    driver.prepare('VACUUM INTO ?').run(dbPath);
    const dbBytes = new Uint8Array(await readFile(dbPath));
    const { bytes } = await buildPack({
      dbBytes,
      attachmentFiles: [],
      meta: {
        appVersion: 'test',
        schemaVersion: '2026-12-20T00:00:00Z',
        exportedAt: new Date().toISOString(),
        rowCounts: {},
      },
    });

    const dest = path.join(root, 'extract');
    await mkdir(dest, { recursive: true });
    const extracted = await extractPack(await parsePack(bytes), dest);
    const reopened = await openDb(extracted.dbPath);
    try {
      expect(await auditLedger(execFor(reopened))).toEqual([]);
    } finally {
      reopened.close();
    }
  } finally {
    close();
    await rm(root, { recursive: true, force: true });
  }
});

test('setCategoryOrder rejects a row moved onto itself and leaves every row unchanged', async () => {
  const exec = await seededAndAudited();
  const snap = () => exec('SELECT id, parent_id, sort_order, updated_at FROM categories ORDER BY id');
  const before = await snap();
  await expect(
    applyMutation(exec, 'setCategoryOrder', {
      moves: [
        { id: 'food-groceries', parentId: 'rent', sortOrder: 1 },
        { id: 'food', parentId: 'food', sortOrder: 0 },
      ],
    }),
  ).rejects.toThrow(/own parent/i);
  expect(await snap()).toEqual(before);
});

test('setCategoryOrder rejects a move past the depth cap and leaves every row unchanged', async () => {
  const exec = await seededAndAudited();
  // food-coffee's subtree becomes 3 deep: food-coffee -> L3 -> L4.
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'L3', parentId: 'food-coffee' });
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'L4', parentId: await catId(exec, 'L3') });
  // A depth-3 destination: trans (1) -> trans-fuel (2) -> T3 (3).
  await applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'T3', parentId: 'trans-fuel' });
  const snap = () => exec('SELECT id, parent_id, sort_order, updated_at FROM categories ORDER BY id');
  const before = await snap();
  // 3 (destination) + 3 (subtree) = 6 > 5 -> reject.
  await expect(
    applyMutation(exec, 'setCategoryOrder', {
      moves: [{ id: 'food-coffee', parentId: await catId(exec, 'T3'), sortOrder: 0 }],
    }),
  ).rejects.toThrow(/five levels/i);
  expect(await snap()).toEqual(before);

  // Exactly at the cap: 2 (destination) + 3 (subtree) = 5 -> allowed.
  await applyMutation(exec, 'setCategoryOrder', {
    moves: [{ id: 'food-coffee', parentId: 'food-groceries', sortOrder: 0 }],
  });
  const [moved] = await exec('SELECT parent_id FROM categories WHERE id = ?', ['food-coffee']);
  expect(String(moved.parent_id)).toBe('food-groceries');
});

test('setCategoryOrder: a later move is guarded against an earlier move in the same batch', async () => {
  const exec = await seededAndAudited();
  const snap = () => exec('SELECT id, parent_id, sort_order, updated_at FROM categories ORDER BY id');
  const before = await snap();
  // After the first move trans is rent's parent, so the second would put trans
  // under its own descendant. A guard that read only the pre-batch tree would
  // let it through.
  await expect(
    applyMutation(exec, 'setCategoryOrder', {
      moves: [
        { id: 'rent', parentId: 'trans', sortOrder: 0 },
        { id: 'trans', parentId: 'rent', sortOrder: 0 },
      ],
    }),
  ).rejects.toThrow(/descendant/i);
  expect(await snap()).toEqual(before);
});

test('setCategoryOrder rejects a non-finite sortOrder before writing anything', async () => {
  const exec = await seededAndAudited();
  const snap = () => exec('SELECT id, parent_id, sort_order, updated_at FROM categories ORDER BY id');
  const before = await snap();
  await expect(
    applyMutation(exec, 'setCategoryOrder', {
      moves: [
        { id: 'food-groceries', parentId: 'rent', sortOrder: 1 },
        { id: 'food', parentId: null, sortOrder: Number.NaN },
      ],
    }),
  ).rejects.toThrow(/finite/i);
  expect(await snap()).toEqual(before);
});

test('copyCategories collapses two source rows differing only in case', async () => {
  const exec = await seededAndAudited();
  await exec(
    "INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at) VALUES ('src-snack-a','personal',NULL,'Snacks','expense',100,datetime('now'),datetime('now'))",
  );
  await exec(
    "INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at) VALUES ('src-snack-b','personal',NULL,'snacks','expense',101,datetime('now'),datetime('now'))",
  );
  await applyMutation(exec, 'copyCategories', { fromLedgerId: 'personal', toLedgerId: 'family' });
  const rows = await exec(
    "SELECT id FROM categories WHERE ledger_id = 'family' AND lower(name) = 'snacks'",
  );
  expect(rows.length).toBe(1);
});

test('category mutations refuse a parent or merge partner from another ledger', async () => {
  const exec = await seededAndAudited();
  // f-grocery belongs to the family ledger; food belongs to personal.
  await expect(
    applyMutation(exec, 'createCategory', { ledgerId: 'personal', name: 'Cross parent', parentId: 'f-grocery' }),
  ).rejects.toMatchObject({ code: 'error.category.otherLedger' });
  expect(await exec("SELECT id FROM categories WHERE name = 'Cross parent'")).toEqual([]);

  await expect(
    applyMutation(exec, 'updateCategory', { id: 'food', patch: { parentId: 'f-grocery' } }),
  ).rejects.toMatchObject({ code: 'error.category.otherLedger' });
  expect((await exec("SELECT parent_id FROM categories WHERE id = 'food'"))[0].parent_id).toBeNull();

  await expect(
    applyMutation(exec, 'mergeCategory', { sourceId: 'food', targetId: 'f-grocery' }),
  ).rejects.toMatchObject({ code: 'error.category.otherLedger' });
  await expect(
    applyMutation(exec, 'mergeCategories', { sourceIds: ['food', 'food-groceries'], targetId: 'f-grocery' }),
  ).rejects.toMatchObject({ code: 'error.category.otherLedger' });
  expect(await exec("SELECT id FROM categories WHERE id IN ('food','food-groceries','f-grocery') ORDER BY id"))
    .toEqual([{ id: 'f-grocery' }, { id: 'food' }, { id: 'food-groceries' }]);
});
