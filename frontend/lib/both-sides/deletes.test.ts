// Deleting transactions: several at once, one at a time, confirming and recategorizing
// the rows picked in a list — what goes, what is left alone, and the balance and budget
// figures afterwards.

import { describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import { monthOccurrences, scheduledItem } from '@/lib/scheduled';
import { scheduledPostedMap } from '@/shared/select';
import { withWrite } from '@/backend/db/core/server';
import { ledgerFile } from '@/backend/db/ledger-file.fixtures';
import { newId } from '@/shared/ids';

const ledger = ledgerFile();
const { act, refusal, sql, dump, balance, add, receipt } = ledger;

const TODAY = '2026-09-15';
const entryOf = async (id: string) => String((await sql('SELECT id FROM entries WHERE id = ?', [id]))[0]?.id ?? '');
const count = async (where: string, bind: (string | number)[] = []) => Number((await sql(`SELECT COUNT(*) AS n FROM entries WHERE ${where}`, bind))[0].n);

const exists = (file: string) => fs.access(file).then(() => true, () => false);
/** Something else is changed, which ends an Undo offer and the hold on receipts. */
const later = () => act('createTag', { ledgerId: 'personal', name: `later ${newId('t')}` });

describe('deleteTransactions', () => {
  test('deletes each one once, by a leg or its entry, and says how many were there', async () => {
    const [a, b] = [await add(), await add({ time: '10:00' })];
    const leg = String((await sql('SELECT id FROM postings WHERE entry_id = ? AND account_id IS NOT NULL', [a]))[0].id);
    const before = await balance('chk');
    expect(await act('deleteTransactions', { ids: [leg, a, b, 'nope'], today: TODAY })).toMatchObject({ count: 2 });
    expect(await count('id IN (?, ?)', [a, b])).toBe(0);
    expect(await balance('chk')).toBeCloseTo(before + 60, 6);
  });

  test('a transfer goes whole, named by either leg', async () => {
    await act('createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 50, date: '2026-07-10' });
    const leg = String((await sql('SELECT id FROM postings WHERE account_id = ? AND entry_id IN (SELECT id FROM entries WHERE kind = ?)', ['sav', 'transfer']))[0].id);
    expect(await act('deleteTransactions', { ids: [leg], today: TODAY })).toMatchObject({ count: 1 });
    expect(await count("kind = 'transfer'")).toBe(0);
  });

  test('half of a transfer between ledgers takes the other half too', async () => {
    await act('createInterledgerTransfer', { fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 50, toAmount: 65, date: '2026-07-10' });
    const [chk, dbs] = [await balance('chk'), await balance('f-dbs')];
    const half = String((await sql("SELECT id FROM entries WHERE ledger_id = 'family' AND kind = 'interledger'"))[0].id);
    expect(await act('deleteTransactions', { ids: [half], today: TODAY })).toMatchObject({ count: 1 });
    expect(await count("kind = 'interledger'")).toBe(0);
    expect([await balance('chk'), await balance('f-dbs')]).toEqual([chk + 50, dbs - 65]);
  });

  test('one card of a grouped purchase: only it goes, and the card left is no longer in a group of one', async () => {
    const [a, b, c] = [await add({ time: '01:01' }), await add({ time: '01:02' }), await add({ time: '01:03' })];
    await sql('UPDATE entries SET group_id = ? WHERE id IN (?, ?, ?)', ['group-1', a, b, c]);
    const before = await balance('chk');
    expect(await act('deleteTransactions', { ids: [a], today: TODAY })).toMatchObject({ count: 1 });
    expect(await sql('SELECT id, group_id FROM entries WHERE id IN (?, ?, ?) ORDER BY time', [a, b, c])).toEqual([{ id: b, group_id: 'group-1' }, { id: c, group_id: 'group-1' }]);
    expect(await balance('chk')).toBeCloseTo(before + 30, 6);
    // The second of two: the last one stands alone, so its group is cleared.
    await act('deleteTransactions', { ids: [b], today: TODAY });
    expect(await sql('SELECT group_id FROM entries WHERE id = ?', [c])).toEqual([{ group_id: null }]);
    expect(await balance('chk')).toBeCloseTo(before + 60, 6);
  });

  test('receipts: rows go now, files stay while Undo is offered and go with the offer', async () => {
    const e = await add();
    const other = await add({ time: '11:00' });
    const [abs, otherAbs] = [await receipt(e, 'a.jpg'), await receipt(other, 'b.jpg')];
    await act('deleteTransactions', { ids: [e], today: TODAY });
    expect(await sql('SELECT id FROM entry_attachments')).toEqual([{ id: 'att-b.jpg' }]);
    expect([await exists(abs), await exists(otherAbs)]).toEqual([true, true]);
    await later();
    expect([await exists(abs), await exists(otherAbs)]).toEqual([false, true]);
  });

  test('scheduled dates: the ones on or before today count as skipped, those after do not', async () => {
    await act('createScheduled', { id: 's', ledgerId: 'personal', name: 'Gym', type: 'expense', amount: 30, accountId: 'chk', dayOfMonth: 10, startDate: '2026-07-10', autoPost: true });
    await act('generateDueScheduled', { today: '2026-08-15', time: '09:00' }, { origin: 'ambient' });
    // September's paid early, on the 20th although it is the 10th's.
    await act('postScheduled', { templateId: 's', date: '2026-09-20', time: '09:00', occurrenceDate: '2026-09-10' });
    const posted = (await sql("SELECT id, date FROM entries WHERE source_template_id = 's' ORDER BY occurrence_date")).map((r) => [String(r.id), String(r.date)]);
    expect(posted.map(([, d]) => d)).toEqual(['2026-07-10', '2026-08-10', '2026-09-20']);
    // Deleted on the 5th of September: July and August are behind it, September's due date is still ahead.
    await act('deleteTransactions', { ids: posted.map(([id]) => id), today: '2026-09-05' });
    expect((await sql("SELECT value FROM app_state WHERE key = 'scheduledSkips'"))[0].value).toBe('{"s":["2026-07-10","2026-08-10"]}');
    // The next run books September's again, and not the other two.
    await act('generateDueScheduled', { today: '2026-09-15', time: '09:00' }, { origin: 'ambient' });
    expect((await sql("SELECT occurrence_date FROM entries WHERE source_template_id = 's'")).map((r) => r.occurrence_date)).toEqual(['2026-09-10']);
  });

  test('a pending occurrence deleted is skipped too, so the generator doesn’t bring it back', async () => {
    await act('createScheduled', { id: 's', ledgerId: 'personal', name: 'Gym', type: 'expense', amount: 30, accountId: 'chk', dayOfMonth: 10, startDate: '2026-07-10' });
    await act('generateDueScheduled', { today: '2026-08-15', time: '09:00' }, { origin: 'ambient' });
    const [e] = await sql("SELECT e.id, p.id AS pid, e.occurrence_date AS d FROM entries e JOIN postings p ON p.entry_id = e.id WHERE e.source_template_id = 's' ORDER BY e.date LIMIT 1");
    expect(e.d).toBe('2026-07-10');
    // The row's own id, the one a list shows.
    await act('deleteTransactions', { ids: [String(e.pid)], today: '2026-08-15' });
    await act('generateDueScheduled', { today: '2026-08-20', time: '09:00' }, { origin: 'ambient' });
    expect((await sql("SELECT occurrence_date FROM entries WHERE source_template_id = 's'")).map((r) => r.occurrence_date)).toEqual(['2026-08-10']);
  });

  test('refused as a whole, and what a refusal between two of them leaves: nothing', async () => {
    const [a, b] = [await add({ date: '2026-08-20' }), await add({ time: '10:00', date: '2026-08-20' })];
    const before = await dump();
    await sql(`CREATE TRIGGER refuse_b BEFORE DELETE ON entries WHEN OLD.id = '${b}' BEGIN SELECT RAISE(ABORT, 'held'); END`);
    try {
      let message = '';
      await withWrite(async (exec) => {
        // As the route does: the action runs in the write's transaction.
        const { applyMutation } = await import('@/backend/db/mutate');
        await applyMutation(exec, 'deleteTransactions', { ids: [a, b], today: TODAY });
      }).catch((err: Error) => { message = err.message; });
      expect(message).toContain('held');
    } finally {
      await sql('DROP TRIGGER refuse_b');
    }
    expect(await dump()).toEqual(before);
  });

  test('bad arguments are refused and nothing is deleted', async () => {
    const a = await add();
    const before = await dump();
    for (const args of [{ ids: a, today: TODAY }, { ids: [a] }, { ids: [a], today: 'today' }, { ids: [a], today: '' }]) {
      expect(await refusal('deleteTransactions', args)).toBe('error.invalidArgs');
    }
    expect(await dump()).toEqual(before);
    expect(await act('deleteTransactions', { ids: [], today: TODAY })).toEqual({ skippedLocked: 0, count: 0 });
  });

  test('a closed period the deleted rows were in is worked out again: the carry-over follows', async () => {
    const now = new Date();
    const twoAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)).toISOString().slice(0, 10);
    await act('createBudget', { id: 'b', ledgerId: 'personal', name: 'Food', amount: 100, frequency: 'monthly', startDate: twoAgo, rollover: 1, categoryIds: ['food'] });
    const [a, b, outside] = [
      await add({ date: twoAgo, time: '09:00', amount: -30 }),
      await add({ date: twoAgo, time: '09:01', amount: -20 }),
      await add({ date: new Date().toISOString().slice(0, 10), time: '09:02', amount: -5 }),
    ];
    const budget = async () => (await sql("SELECT amount, pending_amount, carry_forward FROM budgets WHERE id = 'b'"))[0];
    // Two periods are closed: 100 - 50 spent leaves 50, and 100 + 50 with nothing spent 150.
    expect(await budget()).toEqual({ amount: 100, carry_forward: 150, pending_amount: null });
    // A change for the next period is staged; deleting both rows of the closed one
    // counts that period again without applying the staged amount early.
    await act('updateBudget', { id: 'b', patch: { amount: 150 } });
    expect(await budget()).toEqual({ amount: 100, carry_forward: 150, pending_amount: 150 });
    await act('deleteTransactions', { ids: [a, outside, b], today: TODAY });
    expect(await budget()).toEqual({ amount: 100, carry_forward: 200, pending_amount: 150 });
  });
});

test('many rows of one account and one budget: each is worked out once, not once a row', async () => {
  const now = new Date();
  const twoAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)).toISOString().slice(0, 10);
  await act('createBudget', { id: 'b', ledgerId: 'personal', name: 'Food', amount: 100, frequency: 'monthly', startDate: twoAgo, rollover: 1, categoryIds: ['food'] });
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) ids.push(await add({ date: twoAgo, time: `09:0${i}`, amount: -5 }));
  // With an amount staged the carry-over is counted in the delete itself, in one update.
  await act('updateBudget', { id: 'b', patch: { amount: 150 } });
  await sql('CREATE TEMP TABLE seen (what TEXT)');
  await sql("CREATE TEMP TRIGGER seen_budget AFTER UPDATE OF carry_forward ON main.budgets BEGIN INSERT INTO seen VALUES ('budget'); END");
  await sql("CREATE TEMP TRIGGER seen_account AFTER UPDATE OF current_balance ON main.accounts BEGIN INSERT INTO seen VALUES ('account'); END");
  const before = await balance('chk');
  await act('deleteTransactions', { ids, today: TODAY });
  expect((await sql('SELECT what, COUNT(*) AS n FROM seen GROUP BY what ORDER BY what'))).toEqual([{ what: 'account', n: 1 }, { what: 'budget', n: 1 }]);
  expect(await balance('chk')).toBeCloseTo(before + 30, 6);
  await sql('DROP TRIGGER seen_budget');
  await sql('DROP TRIGGER seen_account');
});

describe('the single delete', () => {
  test('goes by a leg or the entry, takes a scheduled date as skipped just as the bulk one does', async () => {
    await act('createScheduled', { id: 's', ledgerId: 'personal', name: 'Gym', type: 'expense', amount: 30, accountId: 'chk', dayOfMonth: 10, startDate: '2026-07-10', autoPost: true });
    await act('generateDueScheduled', { today: '2026-07-15', time: '09:00' }, { origin: 'ambient' });
    const [e] = await sql("SELECT id FROM entries WHERE source_template_id = 's'");
    expect(await act('deleteTransactionSkippingOccurrence', { id: String(e.id), today: '2026-07-15' })).toMatchObject({ count: 1 });
    expect((await sql("SELECT value FROM app_state WHERE key = 'scheduledSkips'"))[0].value).toBe('{"s":["2026-07-10"]}');

    const a = await add({ time: '10:00' });
    const leg = String((await sql('SELECT id FROM postings WHERE entry_id = ? AND account_id IS NOT NULL', [a]))[0].id);
    expect(await act('deleteTransaction', { id: leg })).toMatchObject({ count: 1 });
    expect(await entryOf(a)).toBe('');
    // Nothing to delete: no undo offered, not an error.
    expect(await act('deleteTransaction', { id: leg })).toEqual({ skippedLocked: 0, count: 0, undo: undefined });
  });

  test('the plain one leaves the scheduled date open, and the item says it is overdue', async () => {
    await act('createScheduled', { id: 's', ledgerId: 'personal', name: 'Gym', type: 'expense', amount: 30, accountId: 'chk', dayOfMonth: 10, startDate: '2026-07-10', autoPost: true });
    await act('generateDueScheduled', { today: '2026-07-15', time: '09:00' }, { origin: 'ambient' });
    const [e] = await sql("SELECT id FROM entries WHERE source_template_id = 's'");
    await act('deleteTransaction', { id: String(e.id) });
    await act('generateDueScheduled', { today: '2026-07-20', time: '09:00' }, { origin: 'ambient' });
    // That run only covers the days after the last one.
    const { transactions, scheduled, scheduledSkips } = await ledger.state();
    const ctx = { posted: scheduledPostedMap(transactions), skips: scheduledSkips, today: '2026-07-20' };
    expect(scheduledItem(scheduled.find((t) => t.id === 's')!, ctx).due).toEqual({ date: '2026-07-10', overdue: true });
    expect(monthOccurrences([scheduled.find((t) => t.id === 's')!], '2026-07', ctx).map((o) => o.state)).toEqual(['overdue']);
  });
});

describe('confirmAllPending', () => {
  const pending = (over: Record<string, unknown>) => add({ status: 'pending', ...over });
  const statusOf = async (...ids: string[]) =>
    Object.fromEntries((await sql(`SELECT id, status FROM entries WHERE id IN (${ids.map(() => '?').join(',')})`, ids)).map((r) => [String(r.id), String(r.status)]));

  test('with entryIds: only those that are pending, in this ledger, and it says how many', async () => {
    const due = await pending({ time: '10:00', date: '2026-09-10' });
    const laterRow = await pending({ time: '10:01', date: '2026-09-20' });
    const posted = await add({ time: '10:02' });
    const family = await pending({ time: '10:03', date: '2026-09-10', ledgerId: 'family', accountId: 'f-dbs', currency: 'SGD', categoryId: 'f-grocery', merchant: 'Fam' });
    const before = await balance('chk');
    expect(await act('confirmAllPending', { ledgerId: 'personal', entryIds: [due, laterRow, posted, family, 'nope'] })).toEqual({ skippedLocked: 0, count: 2 });
    expect(await statusOf(due, laterRow, posted, family)).toEqual({ [due]: 'confirmed', [laterRow]: 'confirmed', [posted]: 'confirmed', [family]: 'pending' });
    expect(await balance('chk')).toBeCloseTo(before - 60, 6);
  });

  test('the list is never “everything”: an empty one confirms nothing, and one that isn’t a list is refused', async () => {
    const p = await pending({ time: '10:00' });
    expect(await act('confirmAllPending', { ledgerId: 'personal', entryIds: [] })).toEqual({ skippedLocked: 0, count: 0 });
    for (const entryIds of ['x', 5, null, { a: 1 }]) {
      expect(await refusal('confirmAllPending', { ledgerId: 'personal', entryIds })).toBe('error.invalidArgs');
    }
    expect(await statusOf(p)).toEqual({ [p]: 'pending' });
    expect(await refusal('confirmAllPending', { ledgerId: 'personal', entryIds: [p], dueAsOf: '2026-02-30' })).toBe('error.invalidArgs');
  });

  test('with dueAsOf it leaves named rows dated later, unless it is not said', async () => {
    const due = await pending({ time: '10:00', date: '2026-09-10' });
    const laterRow = await pending({ time: '10:01', date: '2026-09-20' });
    expect(await act('confirmAllPending', { ledgerId: 'personal', entryIds: [due, laterRow], dueAsOf: '2026-09-15' })).toEqual({ skippedLocked: 0, count: 1 });
    expect(await statusOf(due, laterRow)).toEqual({ [due]: 'confirmed', [laterRow]: 'pending' });
    expect(await act('confirmAllPending', { ledgerId: 'personal', entryIds: [laterRow] })).toEqual({ skippedLocked: 0, count: 1 });
    expect(await statusOf(laterRow)).toEqual({ [laterRow]: 'confirmed' });
  });

  test('a half of a transfer between ledgers named confirms both halves, and the count is the rows named', async () => {
    await act('createInterledgerTransfer', { fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 30, toAmount: 40, date: '2026-09-10', status: 'pending' });
    const [mine, theirs] = [
      String((await sql("SELECT id FROM entries WHERE kind = 'interledger' AND ledger_id = 'personal'"))[0].id),
      String((await sql("SELECT id FROM entries WHERE kind = 'interledger' AND ledger_id = 'family'"))[0].id),
    ];
    const before = [await balance('chk'), await balance('f-dbs')];
    expect(await act('confirmAllPending', { ledgerId: 'personal', entryIds: [mine], dueAsOf: '2026-09-15' })).toEqual({ skippedLocked: 0, count: 1 });
    expect(await statusOf(mine, theirs)).toEqual({ [mine]: 'confirmed', [theirs]: 'confirmed' });
    expect([await balance('chk'), await balance('f-dbs')]).toEqual([before[0] - 30, before[1] + 40]);
    // The other ledger's list, naming its own half now, changes nothing and says so.
    expect(await act('confirmAllPending', { ledgerId: 'family', entryIds: [theirs] })).toEqual({ skippedLocked: 0, count: 0 });
  });

  test('without entryIds: every pending row of the ledger, and only that ledger’s', async () => {
    const mine = await pending({ time: '10:00', date: '2026-09-20' });
    const family = await pending({ time: '10:01', date: '2026-09-10', ledgerId: 'family', accountId: 'f-dbs', currency: 'SGD', categoryId: 'f-grocery', merchant: 'Fam' });
    expect(await act('confirmAllPending', { ledgerId: 'personal' })).toEqual({ skippedLocked: 0 });
    expect(await statusOf(mine, family)).toEqual({ [mine]: 'confirmed', [family]: 'pending' });
  });
});

describe('bulkRecategorize', () => {
  test('changes what it can, says how many, and leaves the rest exactly as it was', async () => {
    const plain = await add({ time: '01:00' });
    const split = await add({ time: '01:01', splits: [{ categoryId: 'food', amount: -10 }, { categoryId: 'shop', amount: -20 }] });
    const several = await add({ time: '01:02', accountId: undefined, accounts: [{ accountId: 'chk', amount: -10 }, { accountId: 'sav', amount: -20 }] });
    await act('createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 50, date: '2026-07-10' });
    await act('createInterledgerTransfer', { fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 50, toAmount: 65, date: '2026-07-10' });
    const adjust = String((await act('adjustAccountBalance', { id: newId('e'), accountId: 'chk', targetBalance: 5000, date: '2026-07-10' })).entryId);
    const transfer = String((await sql("SELECT id FROM entries WHERE kind = 'transfer'"))[0].id);
    const half = String((await sql("SELECT id FROM entries WHERE kind = 'interledger' AND ledger_id = 'personal'"))[0].id);
    const opening = 'open-chk';
    const income = await add({ time: '01:03', amount: 100 });
    const pendingRow = await add({ time: '01:04', status: 'pending' });
    const foreign = await add({ time: '01:05', amount: -1000, currency: 'JPY' });

    const legs = () => sql('SELECT entry_id, category_id, amount_base FROM postings WHERE account_id IS NULL ORDER BY entry_id, sort_order');
    const snapshot = async (ids: string[]) => Object.fromEntries(
      (await legs()).filter((r) => ids.includes(String(r.entry_id))).map((r) => [String(r.entry_id), r]),
    );
    const untouched = [split, several, transfer!, half!, adjust, opening];
    const before = await snapshot(untouched);

    const changed = [plain, income, pendingRow, foreign, ...untouched, 'nope', 'food'];
    expect(await act('bulkRecategorize', { ids: changed, categoryId: 'health' })).toEqual({ skippedLocked: 0, count: 4 });
    expect(await snapshot(untouched)).toEqual(before);
    expect(await snapshot([plain, income, pendingRow, foreign])).toEqual(Object.fromEntries(
      [plain, income, pendingRow, foreign].map((id) => [id, { entry_id: id, category_id: 'health', amount_base: id === foreign ? 6.5 : id === income ? -100 : 30 }]),
    ));
    // Balances and the typed foreign figure stay as they were.
    const chk = await balance('chk');
    expect((await sql('SELECT amount, orig_amount, orig_currency FROM postings WHERE entry_id = ? AND account_id IS NOT NULL', [foreign]))[0])
      .toEqual({ amount: -6.5, orig_amount: -1000, orig_currency: 'JPY' });
    expect(await act('bulkRecategorize', { ids: [plain], categoryId: null })).toEqual({ skippedLocked: 0, count: 1 });
    expect((await snapshot([plain]))[plain]).toMatchObject({ category_id: null });
    expect(await balance('chk')).toBe(chk);
    expect(await act('bulkRecategorize', { ids: [], categoryId: 'health' })).toEqual({ skippedLocked: 0 });
  });

  test('a category of another ledger is refused and nothing changes', async () => {
    const a = await add();
    const b = await add({ time: '01:00' });
    const before = await dump();
    expect(await refusal('bulkRecategorize', { ids: [a, b], categoryId: 'f-kids' })).toBe('error.category.otherLedger');
    expect(await dump()).toEqual(before);
  });

  test('recategorizing an old row re-works the budget period it was in', async () => {
    const now = new Date();
    const twoAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)).toISOString().slice(0, 10);
    await act('createBudget', { id: 'b', ledgerId: 'personal', name: 'Health', amount: 100, frequency: 'monthly', startDate: twoAgo, rollover: 1, categoryIds: ['health'] });
    const e = await add({ date: twoAgo, amount: -30, categoryId: 'food' });
    const carry = async () => (await sql("SELECT carry_forward FROM budgets WHERE id = 'b'"))[0].carry_forward;
    expect(await carry()).toBe(200);
    await act('bulkRecategorize', { ids: [e], categoryId: 'health' });
    expect(await carry()).toBe(170);
  });

  test('the projected row shows its new category, and the old one is gone', async () => {
    const e = await add();
    await act('bulkRecategorize', { ids: [e], categoryId: 'health' });
    const state = await ledger.state();
    expect(state.transactions.find((t) => t.entryId === e)?.category).toBe('health');
  });
});
