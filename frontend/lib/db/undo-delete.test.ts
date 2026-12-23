// Undo after deleting transactions. The bar is FinchCore's TransactionUndoTests': as if
// the delete never happened, by every column of every table, rowids included. Then what
// ends the offer, and what becomes of the receipts' files.

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { UNDO_HEADER, UNDO_HOLD_MS } from '@/lib/undo';
import { withWrite } from './core/server';
import { storeFetchedRates } from './domain/_app/fetched-rates';
import { newId } from './domain/_shared/ids';
import { changed, ledgerFile, type Dump } from './ledger-file.fixtures';

const ledger = ledgerFile();
const { act, refusal, sql, balance, add, receipt } = ledger;

const TODAY = '2026-09-15';
const STALE = 'error.undo.stale';
const exists = (file: string) => fs.access(file).then(() => true, () => false);
const legOf = async (entryId: string, accountId = 'chk') =>
  String((await sql('SELECT id FROM postings WHERE entry_id = ? AND account_id = ?', [entryId, accountId]))[0].id);
const del = async (...ids: string[]) => (await act('deleteTransactions', { ids, today: TODAY })).undo!;
const undo = (token: string) => refusal('undoDelete', { token });
const kindId = async (kind: string, ledgerId = 'personal') =>
  String((await sql('SELECT id FROM entries WHERE kind = ? AND ledger_id = ? ORDER BY rowid DESC LIMIT 1', [kind, ledgerId]))[0].id);

/** The ledger, but for two things about the skip list: one that was made and is empty again
 *  says nothing, and when the list was last written is no part of what the undo gives back.
 *  Its stamp has whole seconds, so a comparison of it would hold only within one second. */
async function dump(): Promise<Dump> {
  const all = await ledger.dump();
  const isSkips = (r: string) => r.includes('"key":"scheduledSkips"');
  return {
    ...all,
    app_state: all.app_state
      .filter((r) => !(isSkips(r) && r.includes('"value":"{}"')))
      .map((r) => (isSkips(r) ? r.replace(/"updated_at":"[^"]*"/, '"updated_at":"-"') : r)),
  };
}

// The server ends an offer by a timer. Held here, so a test can let the time be up.
let timeUp: (() => void)[] = [];
const realSetTimeout = globalThis.setTimeout;
beforeEach(() => {
  timeUp = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== UNDO_HOLD_MS) return realSetTimeout(fn, ms, ...rest);
    timeUp.push(fn);
    return { unref() {} };
  }) as unknown as typeof setTimeout;
});
afterEach(() => {
  globalThis.setTimeout = realSetTimeout;
  setSystemTime();
});

/** Delete, undo, and compare everything. */
async function roundTrip(ids: string[], delete_: () => Promise<{ undo?: string }> = () => act('deleteTransactions', { ids, today: TODAY })) {
  // Stamps have whole seconds: one that isn't put back would match by luck.
  await sql("UPDATE accounts SET updated_at = '2026-01-01 00:00:00'");
  await sql("UPDATE budgets SET updated_at = '2026-01-01 00:00:00'");
  const [before, shown] = [await dump(), await ledger.state()];
  const { undo: token } = await delete_();
  expect(changed(before, await dump()).length).toBeGreaterThan(0);
  expect(await undo(token!)).toBe('done');
  expect(changed(before, await dump())).toEqual([]);
  const after = await ledger.state();
  expect(after.transactions).toEqual(shown.transactions);
  expect(after.accounts).toEqual(shown.accounts);
  expect(after.budgets).toEqual(shown.budgets);
}

describe('everything comes back', () => {
  test('an expense with tags, a receipt, a note and a cleared mark', async () => {
    const e = await add({ tagIds: ['tag-tax', 'tag-business'], note: 'latte', cleared: true });
    await receipt(e, 'a.jpg');
    await act('setReviewed', { id: e, reviewed: true });
    await add({ time: '10:00' });
    await roundTrip([await legOf(e)]);
  });

  test('income, another currency, a split, a pending one, several accounts, an adjustment', async () => {
    const adjusted = newId('e');
    await act('adjustAccountBalance', { id: adjusted, accountId: 'chk', targetBalance: 5000, date: '2026-07-10' });
    const several = await add({ time: '10:04', accountId: undefined, accounts: [{ accountId: 'chk', amount: -10 }, { accountId: 'sav', amount: -20 }] });
    const ids = [
      await add({ time: '10:00', amount: 100 }),
      await add({ time: '10:01', amount: -1000, currency: 'JPY' }),
      await add({ time: '10:02', splits: [{ categoryId: 'food', amount: -10, description: 'bread' }, { categoryId: 'shop', amount: -20 }] }),
      await add({ time: '10:03', status: 'pending' }),
      adjusted,
      several,
    ];
    for (const id of ids) await roundTrip([id]);
    await roundTrip([await legOf(several, 'sav')]);
    // And one undo for the lot.
    await roundTrip(ids);
  });

  test('a transfer, by either leg and by each way of deleting it', async () => {
    await act('createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 120, date: '2026-07-10' });
    const id = await kindId('transfer');
    await roundTrip([await legOf(id, 'sav')]);
    await roundTrip([id], () => act('deleteTransfer', { id }));
    await roundTrip([id], () => act('deleteTransaction', { id }));
    await roundTrip([id], () => act('deleteTransactionSkippingOccurrence', { id, today: TODAY }));
  });

  test('both halves of a transfer between ledgers, from either of them', async () => {
    await act('createInterledgerTransfer', { fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 50, toAmount: 65, date: '2026-07-10' });
    const [mine, theirs] = [await kindId('interledger'), await kindId('interledger', 'family')];
    await receipt(theirs, 'far.jpg');
    await roundTrip([mine]);
    await roundTrip([theirs]);
    await roundTrip([mine, theirs]);
    await roundTrip([mine], () => act('deleteInterledgerTransfer', { id: mine }));
  });

  test('the link of a refund to its purchase, whichever of them went, and in either order', async () => {
    const purchase = await add({ amount: -80 });
    const refund = await add({ amount: 25, kind: 'refund', refundedTransactionId: purchase, date: '2026-07-12' });
    const link = async () => (await sql('SELECT refunded_entry_id AS r FROM entries WHERE id = ?', [refund]))[0]?.r;
    const token = await del(purchase);
    expect(await link()).toBeNull();
    await undo(token);
    expect(await link()).toBe(purchase);
    for (const ids of [[purchase], [refund], [refund, purchase], [purchase, refund]]) await roundTrip(ids);
  });

  test('the group of a purchase that iOS keeps as an entry per card', async () => {
    const cards = [await add({ time: '01:01' }), await add({ time: '01:02' }), await add({ time: '01:03' })];
    await sql('UPDATE entries SET group_id = ? WHERE id IN (?, ?, ?)', ['g', ...cards]);
    // One goes and the group stays; two go and it is dissolved on the one left; all go.
    for (const n of [1, 2, 3]) await roundTrip(cards.slice(0, n));
  });
});

describe('scheduled dates', () => {
  const skips = async () => JSON.parse(String((await sql("SELECT value FROM app_state WHERE key = 'scheduledSkips'"))[0]?.value ?? '{}'));
  beforeEach(async () => {
    await act('createScheduled', { id: 's', ledgerId: 'personal', name: 'Gym', type: 'expense', amount: 30, accountId: 'chk', dayOfMonth: 10, startDate: '2026-07-10', autoPost: true });
    await act('generateDueScheduled', { today: '2026-08-15', time: '09:00' }, { origin: 'ambient' });
  });
  const posted = async () => (await sql("SELECT id FROM entries WHERE source_template_id = 's' ORDER BY date")).map((r) => String(r.id));

  test('those the delete skipped are open again, and posted', async () => {
    const ids = await posted();
    const token = await del(...ids);
    expect(await skips()).toEqual({ s: ['2026-07-10', '2026-08-10'] });
    await undo(token);
    expect(await skips()).toEqual({});
    await roundTrip(ids);
  });

  test('one that was skipped before stays skipped', async () => {
    await act('skipScheduledOccurrence', { templateId: 's', date: '2026-09-10' });
    // Without `expectOpen` a skipped date can be posted, as on iOS.
    await act('postScheduled', { templateId: 's', date: '2026-09-10', time: '09:00' });
    const ids = await posted();
    expect(ids).toHaveLength(3);
    await roundTrip(ids);
    expect(await skips()).toEqual({ s: ['2026-09-10'] });
  });
});

describe('budgets', () => {
  const figures = async () => (await sql("SELECT amount, pending_amount AS staged, carry_forward AS carry, last_rolled_period AS rolled FROM budgets WHERE id = 'b'"))[0];
  /** 100 a month for food from November on, with 40 spent in it. It is December. */
  async function food(over: Record<string, unknown> = {}): Promise<string> {
    setSystemTime(new Date('2026-12-23T04:00:00Z'));
    await act('createBudget', { id: 'b', ledgerId: 'personal', name: 'Food', amount: 100, frequency: 'monthly', startDate: '2026-11-01', rollover: 1, categoryIds: ['food'], ...over });
    return add({ date: '2026-11-05', amount: -40 });
  }

  test('a limit set since the period closed isn’t applied to it', async () => {
    const e = await food();
    expect(await figures()).toEqual({ amount: 100, staged: null, carry: 60, rolled: '2026-11-01' });
    // With another change beside it the new amount counts at once. The carry-over stays.
    await act('updateBudget', { id: 'b', patch: { amount: 500, notes: 'more' } });
    expect(await figures()).toMatchObject({ amount: 500, carry: 60 });
    const token = await del(e);
    expect(await figures()).toMatchObject({ carry: 500 });
    await undo(token);
    // A recount would say 460.
    expect(await figures()).toEqual({ amount: 500, staged: null, carry: 60, rolled: '2026-11-01' });
    await roundTrip([e]);
  });

  test('a staged amount stays staged, and a carry-over limit set later isn’t applied to what was carried', async () => {
    const e = await food();
    await act('updateBudget', { id: 'b', patch: { amount: 500 } });
    await act('updateBudget', { id: 'b', patch: { rolloverLimit: 20 } });
    expect(await figures()).toMatchObject({ amount: 100, staged: 500, carry: 60 });
    await roundTrip([e]);
  });

  test('a period that closes in between is closed again, with what came back', async () => {
    await food();
    const december = await add({ date: '2026-12-05', amount: -30 });
    await act('updateBudget', { id: 'b', patch: { amount: 200 } });
    const token = await del(december);
    setSystemTime(new Date('2027-01-01T00:00:30Z'));
    await ledger.state();
    // 60 carried into December and 100 for it, nothing spent; now 200 a month.
    expect(await figures()).toEqual({ amount: 200, staged: null, carry: 160, rolled: '2026-12-01' });
    expect(await undo(token)).toBe('done');
    expect(await figures()).toEqual({ amount: 200, staged: null, carry: 130, rolled: '2026-12-01' });
  });
});

describe('the offer', () => {
  /** A deleted transaction, and one that stays. */
  async function deleted() {
    const [e, other] = [await add(), await add({ time: '11:00' })];
    return { e, other, token: await del(e) };
  }
  const isBack = async (e: string) => (await sql('SELECT id FROM entries WHERE id = ?', [e])).length === 1;

  test('stays through marks on other rows, through a refusal, and through what finch does by itself', async () => {
    const { e, other, token } = await deleted();
    await act('setReviewed', { id: other, reviewed: true });
    await act('setCleared', { id: other, cleared: true });
    expect(await refusal('addTransaction', { ledgerId: 'personal', accountId: 'nope', amount: -1, merchant: 'x', date: TODAY })).not.toBe('done');
    // A run that books nothing, and exchange rates.
    await act('generateDueScheduled', { today: '2020-01-01' }, { origin: 'ambient' });
    await withWrite((exec) => storeFetchedRates(exec, [{ date: TODAY, currency: 'EUR', rate: 1.2, source: 'ECB' }]));
    await ledger.state();
    expect(await undo(token)).toBe('done');
    expect(await isBack(e)).toBe(true);
    expect(await sql('SELECT reviewed_at IS NOT NULL AS r FROM entries WHERE id = ?', [other])).toEqual([{ r: 1 }]);
  });

  test('ends with any other change, and then nothing is written', async () => {
    const changes: [string, Record<string, unknown>][] = [
      ['addTransaction', { ledgerId: 'personal', accountId: 'chk', amount: -1, merchant: 'x', date: '2026-07-20' }],
      ['updateBudget', { id: 'b', patch: { notes: 'hm' } }],
      ['createTag', { ledgerId: 'personal', name: 'Another' }],
      ['updateAccount', { id: 'chk', patch: { name: 'Checking' } }],
      ['setExchangeRate', { date: TODAY, currency: 'EUR', rate: 1.3 }],
      ['markAllReviewed', { ledgerId: 'personal' }],
    ];
    await act('createBudget', { id: 'b', ledgerId: 'personal', name: 'Food', amount: 100 });
    for (const [action, args] of changes) {
      const e = await add({ merchant: action });
      const token = await del(e);
      await act(action, args);
      const before = await ledger.dump();
      expect([action, await undo(token)]).toEqual([action, STALE]);
      expect(await ledger.dump()).toEqual(before);
    }
  });

  test('ends with a scheduled run that books something', async () => {
    const { token } = await deleted();
    await sql(`INSERT INTO scheduled_templates (id, ledger_id, name, kind, amount, frequency, day_of_month, account_id, auto_post, is_active, start_date, created_at, updated_at)
      VALUES ('s', 'personal', 'Gym', 'expense', 30, 'monthly', 10, 'chk', 1, 1, '2026-07-10', 'x', 'x')`);
    await act('generateDueScheduled', { today: '2026-07-15' }, { origin: 'ambient' });
    expect(await sql("SELECT COUNT(*) AS n FROM entries WHERE source_template_id = 's'")).toEqual([{ n: 1 }]);
    expect(await undo(token)).toBe(STALE);
  });

  test('a newer delete takes its place; only the newest can be undone', async () => {
    const { e, other, token } = await deleted();
    const newer = await del(other);
    expect(await undo(token)).toBe(STALE);
    expect(await undo(newer)).toBe('done');
    expect([await isBack(e), await isBack(other)]).toEqual([false, true]);
    // The refusal in between left the newer one open; it doesn't open the older one again.
    expect(await undo(token)).toBe(STALE);
  });

  test('pressed twice, also at once: it comes back once and nothing else is written', async () => {
    const { e, token } = await deleted();
    const before = await balance('chk');
    expect(await Promise.all([undo(token), undo(token)])).toEqual(['done', 'done']);
    expect(await balance('chk')).toBeCloseTo(before - 30, 6);
    const after = await ledger.dump();
    expect(await undo(token)).toBe('done');
    expect(await ledger.dump()).toEqual(after);
    // Deleted again it is a new offer, and the old token does nothing to it.
    const again = await del(e);
    await undo(token);
    expect(await isBack(e)).toBe(false);
    expect(await undo(again)).toBe('done');
  });

  test('ends when its time is up, and at a restart; an unknown token was never one', async () => {
    const first = await deleted();
    expect(timeUp).toHaveLength(1);
    timeUp[0]();
    expect(await undo(first.token)).toBe(STALE);
    const token = await del(first.other);
    // The timer of an offer that is gone doesn't end the one after it.
    timeUp[0]();
    await ledger.state();
    expect(await undo(token)).toBe('done');
    const last = await del(first.other);
    for (const wrong of ['x', '', null, undefined, 5]) expect(await refusal('undoDelete', { token: wrong })).toBe(STALE);
    await ledger.restart();
    expect(await undo(last)).toBe(STALE);
  });

  test('is only made when something was deleted, and not when that write is rolled back', async () => {
    const e = await add();
    expect(await del('nope')).toBeUndefined();
    const token = await del(e);
    expect(await del('nope')).toBeUndefined();
    expect(await undo(token)).toBe('done');

    const earlier = await del(await add({ time: '11:00' }));
    let lost = '';
    const { applyMutation } = await import('./mutate');
    await withWrite(async (exec) => {
      lost = (await applyMutation(exec, 'deleteTransaction', { id: e })).undo!;
      throw new Error('boom');
    }).catch(() => {});
    expect(await isBack(e)).toBe(true);
    expect(await undo(lost)).toBe(STALE);
    // And the offer that was open before it still is, after a write that keeps it too.
    await act('setReviewed', { id: e, reviewed: true });
    expect(await undo(earlier)).toBe('done');
  });

  test('something it needs has gone, or its place is taken: refused whole, even with the offer open', async () => {
    // Past the write path, so the offer stays: this is the second lock on the door.
    const e = await add({ tagIds: ['tag-tax'] });
    let token = await del(e);
    await sql("DELETE FROM tags WHERE id = 'tag-tax'");
    let before = await ledger.dump();
    expect(await undo(token)).toBe(STALE);
    expect(await ledger.dump()).toEqual(before);

    const refunded = await add({ amount: -80, time: '12:00' });
    const refund = await add({ amount: 25, kind: 'refund', refundedTransactionId: refunded, date: '2026-07-12' });
    token = await del(refunded);
    const other = await sql("SELECT id FROM entries WHERE kind = 'expense' AND ledger_id = 'personal' LIMIT 1");
    await sql('UPDATE entries SET refunded_entry_id = ? WHERE id = ?', [String(other[0].id), refund]);
    before = await ledger.dump();
    expect(await undo(token)).toBe(STALE);
    expect(await ledger.dump()).toEqual(before);
  });

  test('an entry that wouldn’t pass the seal again goes without an offer, its receipt at once', async () => {
    const e = await add();
    const file = await receipt(e, 'a.jpg');
    const [{ sql: seal }] = await sql("SELECT sql FROM sqlite_master WHERE name = 'tr_entry_seal'");
    await sql('UPDATE entries SET sealed = 0 WHERE id = ?', [e]);
    await sql('UPDATE postings SET amount_base = 31 WHERE entry_id = ? AND account_id IS NULL', [e]);
    await sql('DROP TRIGGER tr_entry_seal');
    await sql('UPDATE entries SET sealed = 1 WHERE id = ?', [e]);
    await sql(String(seal));
    const outcome = await act('deleteTransaction', { id: e });
    expect([outcome.count, outcome.undo]).toEqual([1, undefined]);
    expect(await exists(file)).toBe(false);
  });

  test('the token is a header of the answer; the rows aren’t sent', async () => {
    const e = await add();
    const { POST } = await import('@/app/api/mutate/route');
    const post = (action: string, args: unknown) =>
      POST(new Request('http://localhost/api/mutate', { method: 'POST', body: JSON.stringify({ action, args }) }));
    const res = await post('deleteTransactions', { ids: [e], today: TODAY });
    const token = res.headers.get(UNDO_HEADER)!;
    expect(await res.text()).not.toContain(e);
    const back = await post('undoDelete', { token });
    expect([back.status, back.headers.get(UNDO_HEADER)]).toEqual([200, null]);
    expect(await isBack(e)).toBe(true);
  });
});

describe('receipt files', () => {
  const note = () => path.join(ledger.dir, 'finch.sqlite3.undo.json');

  test('undone, the file is still there, and it survives a later change and a restart', async () => {
    const e = await add();
    const file = await receipt(e, 'a.jpg');
    const token = await del(e);
    expect(JSON.parse(await fs.readFile(note(), 'utf8'))).toEqual({ files: [`attachments/${e}/a.jpg`] });
    await undo(token);
    expect(await exists(note())).toBe(false);
    await act('createTag', { ledgerId: 'personal', name: 'Another' });
    timeUp.forEach((end) => end());
    await ledger.restart();
    await ledger.state();
    expect(await fs.readFile(file, 'utf8')).toBe('receipt a.jpg');
  });

  test('they go when the time is up, with a newer delete, and when the ledger is opened again', async () => {
    const [a, b, c] = [await add(), await add({ time: '10:00' }), await add({ time: '10:01' })];
    const [fa, fb, fc] = [await receipt(a, 'a.jpg'), await receipt(b, 'b.jpg'), await receipt(c, 'c.jpg')];
    await del(a);
    await del(b);
    expect([await exists(fa), await exists(fb)]).toEqual([false, true]);
    timeUp.forEach((end) => end());
    await ledger.state();
    expect([await exists(fb), await exists(note())]).toEqual([false, false]);
    await del(c);
    await ledger.restart();
    expect(await exists(fc)).toBe(true);
    await ledger.state();
    expect([await exists(fc), await exists(note())]).toEqual([false, false]);
  });

  test('a list left behind removes nothing a receipt names, and nothing outside the receipts', async () => {
    const e = await add();
    const kept = await receipt(e, 'a.jpg');
    const outside = path.join(ledger.dir, 'keep.txt');
    const orphan = path.join(ledger.dir, 'attachments', 'gone', 'x.jpg');
    await fs.writeFile(outside, 'x');
    await fs.mkdir(path.dirname(orphan), { recursive: true });
    await fs.writeFile(orphan, 'x');
    await fs.writeFile(note(), JSON.stringify({ files: [`attachments/${e}/a.jpg`, 'attachments/gone/x.jpg', 'keep.txt', 'attachments/../keep.txt', '../keep.txt', 5] }));
    await ledger.restart();
    await ledger.state();
    expect([await exists(kept), await exists(outside), await exists(orphan)]).toEqual([true, true, false]);
    // One that is damaged doesn't keep the ledger from opening.
    await fs.writeFile(note(), '{"files":');
    await ledger.restart();
    expect((await ledger.state()).transactions.length).toBeGreaterThan(0);
  });
});
