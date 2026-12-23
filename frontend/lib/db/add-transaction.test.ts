// What the Add form can ask of `addTransaction` in one write: a split, tags (new ones
// too), a status, another currency; and the same request sent again after a lost answer.

import { describe, expect, test } from 'bun:test';
import { splitEditorState } from '@/lib/split-allocation';
import { projectState } from './state';
import { EXPENSE, ledgerFile } from './ledger-file.fixtures';
import { newId } from './domain/_shared/ids';
import { withDb } from './core/server';

const ledger = ledgerFile();
const { act, refusal, sql, dump, balance, add } = ledger;

/** The category legs of an entry: category, amount in base, memo. */
const parts = async (entryId: string) =>
  (await sql('SELECT category_id AS c, amount_base AS b, memo FROM postings WHERE entry_id = ? AND account_id IS NULL ORDER BY sort_order', [entryId]))
    .map((r) => [r.c, Number(r.b), r.memo]);
const tagsOf = async (entryId: string) =>
  (await sql('SELECT t.name FROM entry_tags et JOIN tags t ON t.id = et.tag_id WHERE et.entry_id = ? ORDER BY t.name', [entryId])).map((r) => r.name);
const rowOf = async (entryId: string) => (await withDb(({ exec }) => projectState(exec))).transactions.find((t) => t.entryId === entryId)!;
const split = (...amounts: number[]) => amounts.map((amount, i) => ({ categoryId: ['food', 'shop', 'trans', 'misc'][i], amount }));

/** Refused, and the whole ledger is as it was: no entry, tag, merchant or balance. */
async function leavesNothing(over: Record<string, unknown>, code: string) {
  const before = await dump();
  expect(await refusal('addTransaction', { ...EXPENSE, id: newId('e'), ...over })).toBe(code);
  expect(await dump()).toEqual(before);
}

describe('split while adding', () => {
  test('one entry, a part per category with its text, and the account is charged once', async () => {
    const before = await balance('chk');
    const id = await add({ splits: [{ categoryId: 'food', amount: -10.01, description: 'bread' }, { categoryId: null, amount: -19.99 }] });
    expect(await parts(id)).toEqual([['food', 10.01, 'bread'], [null, 19.99, null]]);
    expect(await balance('chk')).toBeCloseTo(before - 30, 6);
    expect((await rowOf(id)).splits?.map((s) => [s.categoryId, s.amount])).toEqual([['food', -10.01], [null, -19.99]]);
  });

  test('income is split as well', async () => {
    const id = await add({ amount: 30, splits: split(12, 18) });
    expect(await parts(id)).toEqual([['food', -12, null], ['shop', -18, null]]);
  });

  test('adds up by the split editor’s own rule: what it lets through is booked, the rest is refused', async () => {
    const cases: [total: number, currency: string, amounts: number[]][] = [
      [30, 'USD', [10, 20]], [30, 'USD', [10, 19.99]], [30, 'USD', [10, 19.98]], [30, 'USD', [10, 20.02]], [30, 'USD', [15, 15.004]],
      [10, 'USD', [3.33, 3.33, 3.33]], [10, 'USD', [3.33, 3.33, 3.32]],
      [1000, 'JPY', [333, 333, 333]], [1000, 'JPY', [333, 333, 332]], [1000, 'JPY', [500, 500]], [1000, 'JPY', [499, 499]],
      [30, 'USD', [30]], [30, 'USD', [30, 0]],
    ];
    const seen = new Set<boolean>();
    for (const [i, [total, currency, amounts]] of cases.entries()) {
      const { canSave } = splitEditorState(amounts.map((a) => ({ amount: String(a), categoryId: 'food' })), total, currency);
      const answer = await refusal('addTransaction', {
        ...EXPENSE, id: newId('e'), time: `10:${10 + i}`, amount: -total, currency, splits: split(...amounts.map((a) => -a)),
      });
      expect({ total, currency, amounts, saved: answer === 'done' }).toEqual({ total, currency, amounts, saved: canSave });
      seen.add(canSave);
    }
    expect(seen.size).toBe(2);
  });

  test('refused as a whole: the tag and the merchant made for it are not left behind either', async () => {
    const made = { newTags: [{ id: 'tag-trip', name: 'Trip' }], merchant: 'Never Seen Before', createMerchant: true };
    await leavesNothing({ ...made, splits: split(-10, -10) }, 'error.split.sumMismatch');
    await leavesNothing({ ...made, splits: split(-30) }, 'error.split.minTwo');
    await leavesNothing({ ...made, splits: split(-30, 0) }, 'error.split.zeroPart');
    await leavesNothing({ ...made, splits: split(-30, NaN) }, 'error.amount.invalid');
    await leavesNothing({
      ...made, accountId: undefined, accounts: [{ accountId: 'chk', amount: -10 }, { accountId: 'sav', amount: -20 }], splits: split(-10, -20),
    }, 'error.split.multiAccount');
    await leavesNothing({ ...made, splits: [{ categoryId: 'food', amount: -10 }, { categoryId: 'f-kids', amount: -20 }] }, 'error.category.otherLedger');
  });

  test('a part that is nothing once stored, or that goes the other way, is refused, new or changed', async () => {
    const id = await add();
    const income = await add({ amount: 30, time: '10:00' });
    const before = await dump();
    const cases: [entry: string, amounts: number[], code: string][] = [
      [id, [-30, -0.004], 'error.split.zeroPart'], [id, [-10, 20], 'error.split.signMismatch'], [id, [10, -20], 'error.split.signMismatch'],
      [income, [10, -20], 'error.split.signMismatch'], [income, [-10, -20], 'error.split.signMismatch'], [id, [-10, -2e12], 'error.amount.tooLarge'],
    ];
    for (const [entry, amounts, code] of cases) {
      expect([amounts, await refusal('setTransactionSplits', { id: entry, splits: split(...amounts) })]).toEqual([amounts, code]);
      expect([amounts, await refusal('editTransaction', { id: entry, splits: split(...amounts).map((s) => ({ ...s, description: null })) })]).toEqual([amounts, code]);
      expect([amounts, await refusal('addTransaction', { ...EXPENSE, id: newId('e'), amount: entry === id ? -30 : 30, time: '11:00', splits: split(...amounts) })]).toEqual([amounts, code]);
    }
    expect(await dump()).toEqual(before);
    // Sizes without a sign are what they always were.
    expect(await refusal('setTransactionSplits', { id, splits: split(10, 20) })).toBe('done');
    expect(await parts(id)).toEqual([['food', 10, null], ['shop', 20, null]]);
  });

  test('a split with a part of nothing, stored before, is shown and edited, and its amount scales', async () => {
    const id = await add({ splits: split(-10, -20) });
    await sql('UPDATE entries SET sealed = 0 WHERE id = ?', [id]);
    await sql("UPDATE postings SET amount = CASE category_id WHEN 'food' THEN 30 ELSE 0 END, amount_base = CASE category_id WHEN 'food' THEN 30 ELSE 0 END WHERE entry_id = ? AND account_id IS NULL", [id]);
    await sql('UPDATE entries SET sealed = 1 WHERE id = ?', [id]);
    expect((await rowOf(id)).splits?.map((s) => Math.abs(s.amount))).toEqual([30, 0]);
    expect(await refusal('editTransaction', { id, patch: { note: 'x', amount: -60 } })).toBe('done');
    expect((await parts(id)).map(([, b]) => b)).toEqual([60, 0]);
  });

  test('typed in another currency: the parts are in that one, and add up to the booked dollars', async () => {
    const before = await balance('chk');
    // 1,000 yen is 6.50 dollars; by themselves the thirds would come to 2.16 + 2.16 + 2.17.
    const id = await add({ amount: -1000, currency: 'JPY', splits: split(-333, -333, -334) });
    expect(await parts(id)).toEqual([['food', 2.17, null], ['shop', 2.16, null], ['trans', 2.17, null]]);
    expect(await balance('chk')).toBeCloseTo(before - 6.5, 6);
    const tx = await rowOf(id);
    expect([tx.nativeAmount, tx.currency, tx.accountAmount]).toEqual([-1000, 'JPY', -6.5]);
    expect(tx.splits!.reduce((sum, s) => sum + s.amount, 0)).toBe(-1000);
  });

  test('a rule that sets a category, or splits it another way, doesn’t change what the person split', async () => {
    const when = { field: 'merchant', op: 'contains', value: 'corner' };
    await act('createRule', { id: 'r-cat', ledgerId: 'personal', priority: 1, condition: when, actions: [{ type: 'set_category', categoryId: 'health' }, { type: 'add_tag', tagId: 'tag-tax' }] });
    const splits = split(-12, -18);
    const first = await add({ splits });
    expect(await parts(first)).toEqual([['food', 12, null], ['shop', 18, null]]);
    expect(await tagsOf(first)).toEqual(['Tax']);

    await act('createRule', { id: 'r-split', ledgerId: 'personal', priority: 2, condition: when, actions: [{ type: 'split', splits: [{ fraction: 0.5, categoryId: 'rent' }, { fraction: 0.5, categoryId: 'subs' }] }] });
    const second = await add({ time: '11:00', splits });
    expect(await parts(second)).toEqual([['food', 12, null], ['shop', 18, null]]);
    // Without a split of one's own, the rule's counts.
    expect(await parts(await add({ time: '12:00' }))).toEqual([['rent', 15, null], ['subs', 15, null]]);
  });
});

describe('tags', () => {
  test('picked ones and new ones are on it, however it is paid', async () => {
    const wish = { tagIds: ['tag-tax'], newTags: [{ id: 'tag-trip', name: ' Trip ' }] };
    const ways: Record<string, unknown>[] = [
      {},
      { amount: -1000, currency: 'JPY' },
      { accountId: undefined, accounts: [{ accountId: 'chk', amount: -10 }, { accountId: 'sav', amount: -20 }] },
      { splits: split(-10, -20) },
    ];
    for (const [i, way] of ways.entries()) {
      expect(await tagsOf(await add({ ...way, ...wish, time: `13:0${i}` }))).toEqual(['Tax', 'Trip']);
    }
    // Made by the first add, and found by its name afterwards.
    expect(await sql("SELECT id, ledger_id FROM tags WHERE name LIKE 'trip'")).toEqual([{ id: 'tag-trip', ledger_id: 'personal' }]);
  });

  test('the name of a tag that is there, in any case, makes no second one', async () => {
    const id = await add({ newTags: [{ id: 'tag-other', name: 'BUSINESS' }, { id: 'tag-n1', name: 'Fresh' }, { id: 'tag-n2', name: 'fresh' }] });
    expect(await tagsOf(id)).toEqual(['Business', 'Fresh']);
    expect(await sql("SELECT COUNT(*) AS n FROM tags WHERE lower(name) IN ('business', 'fresh')")).toEqual([{ n: 2 }]);
  });

  test('another ledger’s tag of that name is not it', async () => {
    await act('createTag', { id: 'tag-fam', ledgerId: 'family', name: 'Holiday' });
    const id = await add({ newTags: [{ id: 'tag-own', name: 'Holiday' }] });
    expect(await sql('SELECT tag_id FROM entry_tags WHERE entry_id = ?', [id])).toEqual([{ tag_id: 'tag-own' }]);
  });

  test('another ledger’s tag, or one that isn’t there: refused, and nothing is kept', async () => {
    await act('createTag', { id: 'tag-fam', ledgerId: 'family', name: 'Holiday' });
    const newTags = [{ id: 'tag-trip', name: 'Trip' }];
    await leavesNothing({ tagIds: ['tag-business', 'tag-fam'], newTags }, 'error.tag.otherLedger');
    await leavesNothing({ tagIds: ['tag-gone'], newTags }, 'error.notFound.tag');
    await leavesNothing({ newTags: [...newTags, { id: 'tag-blank', name: '  ' }] }, 'error.required.tagName');
  });
});

test('an account or a category of another ledger, or none that is there, is refused by name', async () => {
  await leavesNothing({ accountId: 'f-dbs', currency: 'SGD' }, 'error.account.otherLedger');
  await leavesNothing({ accountId: 'nope' }, 'error.notFound.account');
  await leavesNothing({ categoryId: 'f-kids' }, 'error.category.otherLedger');
  await leavesNothing({ splits: [{ categoryId: 'food', amount: -10 }, { categoryId: 'nope', amount: -20 }] }, 'error.notFound.category');
  await leavesNothing({ accountId: undefined, amount: -10 - 13, accounts: [{ accountId: 'chk', amount: -10 }, { accountId: 'f-dbs', amount: -13 }], currency: undefined }, 'error.split.accountsMismatch');
  const id = await add();
  const before = await dump();
  expect(await refusal('updateTransaction', { id, patch: { account: 'f-dbs' } })).toBe('error.account.otherLedger');
  expect(await refusal('updateTransaction', { id, patch: { category: 'f-kids' } })).toBe('error.category.otherLedger');
  expect(await refusal('setTransactionSplits', { id, splits: [{ categoryId: 'food', amount: -10 }, { categoryId: 'f-kids', amount: -20 }] })).toBe('error.category.otherLedger');
  expect(await refusal('createTransfer', { fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 5, date: '2026-07-10' })).toBe('error.account.otherLedger');
  expect(await dump()).toEqual(before);
});

test('pending moves no money until it is confirmed', async () => {
  const before = await balance('chk');
  const id = await add({ status: 'pending', splits: split(-10, -20) });
  expect(await balance('chk')).toBe(before);
  expect((await rowOf(id)).pending).toBe(true);
  await act('confirmTransaction', { id });
  expect(await balance('chk')).toBeCloseTo(before - 30, 6);
  expect(await parts(id)).toEqual([['food', 10, null], ['shop', 20, null]]);
});

describe('another currency than the account’s', () => {
  test('converted at the rate of its own day; the figure as typed is kept beside it', async () => {
    await act('setExchangeRate', { date: '2026-07-01', currency: 'EUR', rate: 1.1 });
    await act('setExchangeRate', { date: '2026-07-10', currency: 'EUR', rate: 1.25 });
    const before = await balance('chk');
    await add({ amount: -10, currency: 'EUR', date: '2026-07-09' });
    expect(await balance('chk')).toBeCloseTo(before - 11, 6);
    const id = await add({ amount: -10, currency: 'EUR', date: '2026-07-10' });
    expect(await balance('chk')).toBeCloseTo(before - 23.5, 6);
    expect(await sql('SELECT amount, currency, orig_amount, orig_currency FROM postings WHERE entry_id = ? AND account_id IS NOT NULL', [id]))
      .toEqual([{ amount: -12.5, currency: 'USD', orig_amount: -10, orig_currency: 'EUR' }]);
  });

  test('on a yen account of a dollar ledger: whole yen on the account, cents in the ledger', async () => {
    await act('createAccount', { id: 'yen', ledgerId: 'personal', name: 'Yen', type: 'cash', currency: 'JPY' });
    await act('setExchangeRate', { date: '2026-07-01', currency: 'EUR', rate: 1.1 });
    await act('setExchangeRate', { date: '2026-07-01', currency: 'JPY', rate: 0.0065 });
    // 10 euro is 11 dollars, which is 1692.3 yen.
    const id = await add({ accountId: 'yen', amount: -10, currency: 'EUR', splits: split(-4, -6) });
    expect(await balance('yen')).toBe(-1692);
    expect(await parts(id)).toEqual([['food', 4.4, null], ['shop', 6.6, null]]);
  });

  test('a currency without a rate is refused by name', async () => {
    await leavesNothing({ amount: -10, currency: 'KWD', newTags: [{ id: 'tag-trip', name: 'Trip' }] }, 'error.fx.noRate');
  });
});

describe('sent again after a lost answer', () => {
  const full = {
    ...EXPENSE, status: 'pending', note: 'weekly', tagIds: ['tag-tax'], newTags: [{ id: 'tag-trip', name: 'Trip' }], splits: split(-10, -20),
  };

  test('the same request finds the first one, with one new tag, and changes nothing', async () => {
    const id = newId('e');
    const first = await act('addTransaction', { ...full, id });
    const before = await dump();
    expect(await act('addTransaction', { ...full, id })).toEqual(first);
    expect(first).toEqual({ skippedLocked: 0, entryId: id });
    expect(await dump()).toEqual(before);
  });

  test('anything else said is refused, not answered as added', async () => {
    const id = newId('e');
    await act('addTransaction', { ...full, id });
    const before = await dump();
    const other: Record<string, Record<string, unknown>> = {
      amount: { amount: -31, splits: split(-10, -21) },
      currency: { currency: 'EUR' },
      account: { accountId: 'sav' },
      date: { date: '2026-07-11' },
      time: { time: '09:31' },
      note: { note: 'monthly' },
      merchant: { merchant: 'Other Market' },
      status: { status: 'confirmed' },
      'other shares': { splits: split(-11, -19) },
      'other category': { splits: [{ categoryId: 'food', amount: -10 }, { categoryId: 'misc', amount: -20 }] },
      'other order': { splits: [...split(-10, -20)].reverse() },
      'one part more': { splits: split(-10, -10, -10) },
      'no split': { splits: undefined, categoryId: 'food' },
      'another tag': { tagIds: ['tag-business'] },
      'one tag less': { newTags: [] },
      'no tags': { tagIds: undefined, newTags: undefined },
      'one more new tag': { newTags: [...full.newTags, { id: 'tag-more', name: 'More' }] },
      'a scheduled date': { sourceTemplateId: 'rt-spotify', occurrenceDate: '2026-07-10' },
    };
    for (const [what, change] of Object.entries(other)) {
      expect([what, await refusal('addTransaction', { ...full, id, ...change })]).toEqual([what, 'error.transaction.savedBefore']);
    }
    expect(await dump()).toEqual(before);
  });

  test('in another currency it is what was typed that counts, not what the account was charged', async () => {
    const id = newId('e');
    const yen = { ...EXPENSE, id, amount: -1000, currency: 'JPY', splits: split(-333, -667) };
    await act('addTransaction', yen);
    expect(await refusal('addTransaction', yen)).toBe('done');
    // 1,001 yen is 6.51 dollars, 999 are 6.49, and 6.50 dollars aren't 1,000 yen.
    for (const amount of [-1001, -999]) expect(await refusal('addTransaction', { ...yen, amount })).toBe('error.transaction.savedBefore');
    expect(await refusal('addTransaction', { ...yen, amount: -6.5, currency: 'USD', splits: split(-2.16, -4.34) })).toBe('error.transaction.savedBefore');
  });

  test('a tag that a rule put on, or a category it set, is no difference', async () => {
    await act('createRule', {
      id: 'r1', ledgerId: 'personal', condition: { field: 'merchant', op: 'contains', value: 'corner' },
      actions: [{ type: 'add_tag', tagId: 'tag-business' }, { type: 'set_category', categoryId: 'misc' }],
    });
    const id = await add({ tagIds: ['tag-tax'] });
    expect(await tagsOf(id)).toEqual(['Business', 'Tax']);
    expect(await refusal('addTransaction', { ...EXPENSE, id, tagIds: ['tag-tax'] })).toBe('done');
    // One that was asked for and isn't there still is.
    expect(await refusal('addTransaction', { ...EXPENSE, id, tagIds: ['tag-reimburse'] })).toBe('error.transaction.savedBefore');
  });

  test('an id that isn’t one of finch’s is refused: it ends up in the path of receipts', async () => {
    for (const id of ['../../x', 'e-1', '', 'E-abc-0123456789ab', 5]) await leavesNothing({ id }, 'error.invalidArgs');
  });
});

describe('adjusting a balance', () => {
  const adjust = { accountId: 'chk', targetBalance: 5000, date: '2026-07-10', time: '08:15', note: 'counted' };

  test('on the day and time given, by what is missing to the balance', async () => {
    const before = await balance('chk');
    const id = newId('e');
    expect(await act('adjustAccountBalance', { ...adjust, id })).toEqual({ skippedLocked: 0, entryId: id });
    expect(await balance('chk')).toBe(5000);
    expect(await sql('SELECT e.date, e.time, e.notes, e.kind, p.amount FROM entries e JOIN postings p ON p.entry_id = e.id WHERE e.id = ? AND p.account_id IS NOT NULL', [id]))
      .toEqual([{ date: '2026-07-10', time: '08:15', notes: 'counted', kind: 'adjustment', amount: Number((5000 - before).toFixed(2)) }]);
  });

  test('sent twice it adjusts once, also when the balance has moved since', async () => {
    const id = newId('e');
    await act('adjustAccountBalance', { ...adjust, id });
    await add({ amount: -100 });
    expect(await refusal('adjustAccountBalance', { ...adjust, id })).toBe('done');
    expect(await balance('chk')).toBe(4900);
    for (const change of [{ date: '2026-07-11' }, { time: '08:16' }, { note: 'guessed' }, { accountId: 'sav' }]) {
      expect(await refusal('adjustAccountBalance', { ...adjust, id, ...change })).toBe('error.transaction.savedBefore');
    }
  });

  test('without a day it is today’s, and a second try knows it', async () => {
    const id = newId('e');
    const args = { id, accountId: 'chk', targetBalance: 5000 };
    await act('adjustAccountBalance', args);
    expect(await refusal('adjustAccountBalance', args)).toBe('done');
    expect(await sql('SELECT COUNT(*) AS n FROM entries WHERE kind = ?', ['adjustment'])).toEqual([{ n: 1 }]);
  });

  test('at the target already: nothing is booked, however often', async () => {
    const id = newId('e');
    const args = { ...adjust, id, targetBalance: await balance('chk') };
    const before = await dump();
    expect((await act('adjustAccountBalance', args)).entryId).toBeUndefined();
    await act('adjustAccountBalance', args);
    expect((await dump()).entries).toEqual(before.entries);
  });
});
