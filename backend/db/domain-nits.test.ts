// Guards for the small domain fixes in the UI/behaviour review (#1020):
// structured errors instead of raw FK failures, validation on holdings and
// scheduled posts, unknown patch keys, archived account names, rollover
// invalidation for bulk edits, and env-backed backup defaults.
import { test, expect } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { seededAndAudited } from '@/backend/db/core/test-utils';
import { projectState } from '@/backend/db/state';
import { I18nError } from '@/shared/i18n-error';

test('prototype-named patch keys are ignored, not spliced into SQL', async () => {
  const exec = await seededAndAudited();
  // Plain-object column maps inherit Object.prototype, so `key in map` is true
  // for constructor/toString and the value became part of the UPDATE statement.
  await applyMutation(exec, 'updateCategory', {
    id: 'food', patch: { name: 'Food & Drink', constructor: 'x', toString: 'y' },
  } as never);
  const [cat] = await exec('SELECT name FROM categories WHERE id = ?', ['food']);
  expect(String(cat.name)).toBe('Food & Drink');

  await applyMutation(exec, 'createBudget', {
    id: 'bgt-proto', ledgerId: 'personal', name: 'Proto', type: 'expense', amount: 100,
    frequency: 'monthly', startDate: '2026-05-01', isRecurring: 1,
  });
  await applyMutation(exec, 'updateBudget', {
    id: 'bgt-proto', patch: { amount: 150, constructor: 'x', hasOwnProperty: 'y' },
  } as never);
  const [budget] = await exec('SELECT amount, pending_amount FROM budgets WHERE id = ?', ['bgt-proto']);
  // The unknown keys don't defeat the amount-only staging rule either.
  expect(Number(budget.amount)).toBe(100);
  expect(Number(budget.pending_amount)).toBe(150);

  await applyMutation(exec, 'updateAccount', {
    id: 'chk', patch: { name: 'Checking', constructor: 'x' },
  } as never);
  const [acct] = await exec('SELECT name FROM accounts WHERE id = ?', ['chk']);
  expect(String(acct.name)).toBe('Checking');
  expect((await exec("SELECT 1 FROM accounts WHERE id = 'constructor'")).length).toBe(0);
});

test('deleteAccount returns I18nError when a scheduled item still uses the account', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createAccount', {
    id: 'acct-fk', ledgerId: 'personal', name: 'Scheduled only', type: 'cash', currency: 'USD',
  });
  await exec(
    `INSERT INTO scheduled_templates
       (id, ledger_id, name, kind, account_id, frequency, day_of_month, start_date, auto_post, is_active, created_at, updated_at)
     VALUES ('sch-acct','personal','Rent','expense','acct-fk','monthly',1,'2026-01-01',0,1,datetime('now'),datetime('now'))`,
  );
  let err: unknown;
  try {
    await applyMutation(exec, 'deleteAccount', { id: 'acct-fk' });
  } catch (e) { err = e; }
  expect(err).toBeInstanceOf(I18nError);
  expect((err as I18nError).code).toBe('error.account.inUse');
});

test('deleteCategory returns I18nError when a scheduled split still uses the category', async () => {
  const exec = await seededAndAudited();
  await exec(
    `INSERT INTO scheduled_templates
       (id, ledger_id, name, kind, account_id, frequency, day_of_month, start_date, auto_post, is_active, created_at, updated_at)
     VALUES ('sch-split','personal','Salary','income','chk','monthly',1,'2026-01-01',0,1,datetime('now'),datetime('now'))`,
  );
  await exec(
    `INSERT INTO scheduled_splits (id, template_id, account_id, amount_pct, category_id, sort_order)
     VALUES ('ss-1','sch-split','chk',100,'food',0)`,
  );
  let err: unknown;
  try {
    await applyMutation(exec, 'deleteCategory', { id: 'food' });
  } catch (e) { err = e; }
  expect(err).toBeInstanceOf(I18nError);
  expect((err as I18nError).code).toBe('error.category.inUse');
});

test('createHolding validates price and date, and follows the account ledger', async () => {
  const exec = await seededAndAudited();
  const base = { accountId: 'inv', symbol: 'VTI', shares: 2, costBasis: 100 };
  await expect(
    applyMutation(exec, 'createHolding', { ...base, lastPrice: -1 }),
  ).rejects.toMatchObject({ code: 'error.holding.priceGte0' });
  await expect(
    applyMutation(exec, 'createHolding', { ...base, lastPrice: 10, lastPriceDate: '10/05/2026' }),
  ).rejects.toMatchObject({ code: 'error.fx.dateFormat' });
  await expect(
    applyMutation(exec, 'createHolding', { ...base, ledgerId: 'family' }),
  ).rejects.toMatchObject({ code: 'error.holding.ledgerMismatch' });

  await applyMutation(exec, 'createHolding', { id: 'h-ok', ...base, lastPrice: 12.5, lastPriceDate: '2026-05-10' });
  const row = (await exec('SELECT ledger_id, last_price, last_price_date FROM holdings WHERE id = ?', ['h-ok']))[0];
  expect(String(row.ledger_id)).toBe('personal');
  expect(Number(row.last_price)).toBe(12.5);
  expect(String(row.last_price_date)).toBe('2026-05-10');
});

test('postScheduled refuses a transfer template with no amount as a structured error', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createScheduled', {
    id: 'sch-xfer-var', name: 'Variable transfer', type: 'transfer', frequency: 'monthly',
    accountId: 'cc', fromAccountId: 'chk',
  });
  let err: unknown;
  try {
    await applyMutation(exec, 'postScheduled', { templateId: 'sch-xfer-var' });
  } catch (e) { err = e; }
  expect(err).toBeInstanceOf(I18nError);
  expect((err as I18nError).code).toBe('error.scheduled.variableAmount');
});

test('unknown patch keys are ignored by updateCategory and updateBudget', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'updateCategory', {
    id: 'food', patch: { name: 'Food & Drink', bogus: 'x' },
  } as never);
  const [cat] = await exec('SELECT name FROM categories WHERE id = ?', ['food']);
  expect(String(cat.name)).toBe('Food & Drink');

  await applyMutation(exec, 'createBudget', {
    id: 'bgt-unk', ledgerId: 'personal', name: 'Groceries', type: 'expense', amount: 500,
    frequency: 'monthly', startDate: '2026-05-01', isRecurring: 1,
  });
  await applyMutation(exec, 'updateBudget', {
    id: 'bgt-unk', patch: { amount: 650, bogus: 'x' },
  } as never);
  const [budget] = await exec('SELECT amount, pending_amount FROM budgets WHERE id = ?', ['bgt-unk']);
  // The unknown key does not defeat the amount-only staging rule.
  expect(Number(budget.amount)).toBe(500);
  expect(Number(budget.pending_amount)).toBe(650);
});

test('archived accounts stay in the projection so old transactions still name them', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'archiveAccount', { id: 'sav' });
  const state = await projectState(exec);
  const sav = state.accounts.find((a) => a.id === 'sav');
  expect(sav).toBeTruthy();
  expect(sav!.name).toBeTruthy();
  expect(sav!.isActive).toBe(false);
});

test('bulkRecategorize invalidates an account-filtered budget rollover', async () => {
  const exec = await seededAndAudited();
  // No category filter (matches every category), so only the account list can
  // tie the budget to the edited rows.
  await applyMutation(exec, 'createBudget', {
    id: 'bgt-acct', ledgerId: 'personal', name: 'Checking only', type: 'expense', amount: 200,
    frequency: 'monthly', startDate: '2026-05-01', rollover: 1,
    accountIds: ['chk'], categoryIds: [],
  });
  await applyMutation(exec, 'addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -12, merchant: 'Bulk target', categoryId: 'food',
    date: '2026-05-10', skipRules: true,
  });
  // After the add (which invalidates rollover itself), so only the bulk edit
  // below can reset it.
  await exec("UPDATE budgets SET last_rolled_period = '2026-06' WHERE id = 'bgt-acct'");
  const [entry] = await exec("SELECT id FROM entries WHERE description = 'Bulk target'");
  await applyMutation(exec, 'bulkRecategorize', { ids: [String(entry.id)], categoryId: 'misc' });
  const [row] = await exec('SELECT last_rolled_period FROM budgets WHERE id = ?', ['bgt-acct']);
  expect(row.last_rolled_period).toBeNull();
});

test('setMobileTabIds refuses malformed input instead of wiping stored tabs', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'setMobileTabIds', { ids: ['activity'] });
  await expect(
    applyMutation(exec, 'setMobileTabIds', { ids: 'nope' as never }),
  ).rejects.toMatchObject({ code: 'error.invalidArgs' });
  expect((await projectState(exec)).mobileTabIds).toEqual(['activity']);
});

test('backup config fallback uses env defaults on the first settings change', async () => {
  const origInt = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  const origKeep = process.env.FINCH_BACKUP_KEEP;
  try {
    process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '12345';
    delete process.env.FINCH_BACKUP_KEEP;
    const a = await seededAndAudited();
    await applyMutation(a, 'setBackupRetention', { retention: 7 });
    expect((await projectState(a)).backupConfig).toEqual({ frequencyMs: 12345, retention: 7 });

    process.env.FINCH_BACKUP_KEEP = '9';
    delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
    const b = await seededAndAudited();
    await applyMutation(b, 'setBackupFrequency', { frequencyMs: 60000 });
    expect((await projectState(b)).backupConfig).toEqual({ frequencyMs: 60000, retention: 9 });
  } finally {
    if (origInt === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
    else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = origInt;
    if (origKeep === undefined) delete process.env.FINCH_BACKUP_KEEP;
    else process.env.FINCH_BACKUP_KEEP = origKeep;
  }
});
