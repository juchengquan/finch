// A scheduled date posted from the Add form: an ordinary transaction or transfer that
// says which date it fulfils (`sourceTemplateId`, `occurrenceDate`, `expectOpen`). It has
// to be refused where Post is, and to leave the item as Post leaves it.

import { describe, expect, test } from 'bun:test';
import { monthOccurrences, scheduledItem } from '@/lib/scheduled';
import { scheduledPostedMap } from '@/shared/select';
import { ledgerFile } from '@/backend/db/ledger-file.fixtures';
import { newId } from '@/shared/ids';

const ledger = ledgerFile();
const { act, refusal, sql, dump, balance, state } = ledger;

const TODAY = '2026-09-15';
const DUE = '2026-08-10';

/** Due on the 10th of each month from July on. */
const template = (id: string, over: Record<string, unknown> = {}) =>
  act('createScheduled', { id, ledgerId: 'personal', name: `Gym ${id}`, type: 'expense', amount: 30, accountId: 'chk', category: 'health', dayOfMonth: 10, startDate: '2026-07-10', ...over });

/** What the form sends for one date of an item, by the kind of the item. */
type Form = (id: string, over?: Record<string, unknown>) => [action: string, args: Record<string, unknown>];
const forms: { expense: Form; transfer: Form } = {
  expense: (id, over = {}) => ['addTransaction', {
    ledgerId: 'personal', accountId: 'chk', amount: -30, currency: 'USD', merchant: `Gym ${id}`, categoryId: 'health',
    date: DUE, time: '08:00', status: 'confirmed', kind: 'expense', sourceTemplateId: id, occurrenceDate: DUE, expectOpen: true, ...over,
  }],
  transfer: (id, over = {}) => ['createTransfer', {
    fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 30, date: DUE, time: '08:00',
    sourceTemplateId: id, occurrenceDate: DUE, expectOpen: true, ...over,
  }],
};
const toSavings = { type: 'transfer', accountId: 'sav', fromAccountId: 'chk' };
const KINDS = [['expense', {}], ['transfer', toSavings]] as const;

/** What the pages say about an item: when it is next due, what is overdue, its plan and
 *  its months. */
async function itemOf(id: string) {
  const { transactions, scheduled, scheduledSkips } = await state();
  const t = scheduled.find((s) => s.id === id)!;
  const ctx = { posted: scheduledPostedMap(transactions), skips: scheduledSkips, today: TODAY };
  const { due, ended, pending, refused, skipping, lastSkip } = scheduledItem(t, ctx);
  const item = { due, ended, pending, refused, skipping, lastSkip };
  const months = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'].flatMap((m) => monthOccurrences([t], m, ctx).map((o) => [o.date, o.state]));
  return { item, months, paid: t.installmentPaid, booked: transactions.filter((x) => x.sourceTemplateId === id && x.account === 'chk').map((x) => [x.date, x.occurrenceDate, x.amount, x.pending]) };
}

for (const [kind, over] of KINDS) {
  const form = forms[kind];

  describe(`${kind}: the form`, () => {
    test('leaves the item as Post does: next date, overdue ones, plan and calendar', async () => {
      await template('by-form', { ...over, installmentTotal: 4 });
      await template('by-post', { ...over, installmentTotal: 4 });
      const before = await itemOf('by-form');
      expect(before.item.due).toEqual({ date: '2026-07-10', overdue: true });

      await act(...form('by-form'));
      await act('postScheduled', { templateId: 'by-post', date: DUE, time: '08:00', occurrenceDate: DUE, expectOpen: true });
      const after = await itemOf('by-form');
      expect(after).toEqual(await itemOf('by-post'));
      expect(after.booked).toEqual([[DUE, DUE, -30, false]]);
      expect(after.item.due).toEqual({ date: '2026-09-10', overdue: true });
      // July is behind a posted date, so nobody owes it any more.
      expect(after.months).toEqual([['2026-07-10', 'lapsed'], [DUE, 'done'], ['2026-09-10', 'overdue'], ['2026-10-10', 'upcoming'], ['2026-11-10', 'upcoming']]);
    });

    test('paid on another day, of another amount: the date it was due is the one that is done', async () => {
      await template('t', over);
      const changed = kind === 'expense' ? { amount: -42 } : { fromAmount: 42 };
      await act(...form('t', { date: '2026-08-14', ...changed }));
      const { booked, item } = await itemOf('t');
      expect(booked).toEqual([['2026-08-14', DUE, -42, false]]);
      expect(item.due?.date).toBe('2026-09-10');
      expect(await refusal(...form('t', { date: '2026-08-20' }))).toBe('error.scheduled.alreadyPosted');
      // The run on the next load doesn't book it again either.
      await act('updateScheduled', { id: 't', patch: { autoPost: 1 } });
      await act('generateDueScheduled', { today: TODAY }, { origin: 'ambient' });
      expect((await itemOf('t')).booked.map(([, due]) => due).sort()).toEqual(['2026-07-10', DUE, '2026-09-10']);
    });

    test('without an occurrence date it is for its own day', async () => {
      await template('t', over);
      expect(await refusal(...form('t', { occurrenceDate: undefined }))).toBe('done');
      expect(await refusal(...form('t'))).toBe('error.scheduled.alreadyPosted');
      expect(await refusal(...form('t', { occurrenceDate: undefined, date: '2026-09-11' }))).toBe('error.scheduled.notAnOccurrence');
    });

    test('is refused like Post, and nothing is booked, for a date that isn’t open any more', async () => {
      await template('t', { ...over, installmentTotal: 2, endDate: '2026-12-31' });
      const same = async (date: string, code: string) => {
        const before = await dump();
        expect(await refusal('postScheduled', { templateId: 't', date, occurrenceDate: date, expectOpen: true })).toBe(code);
        expect(await refusal(...form('t', { date, occurrenceDate: date }))).toBe(code);
        expect(await dump()).toEqual(before);
      };
      await same('2026-08-11', 'error.scheduled.notAnOccurrence');
      await same('2026-06-10', 'error.scheduled.notAnOccurrence');
      await same('2027-01-10', 'error.scheduled.notAnOccurrence');
      await act('skipScheduledOccurrence', { templateId: 't', date: DUE });
      await same(DUE, 'error.scheduled.skipped');
      await act('unskipScheduledOccurrence', { templateId: 't', date: DUE });
      await act(...form('t', { status: 'pending' }));
      await same(DUE, 'error.scheduled.alreadyPosted');
      await act(...form('t', { date: '2026-09-10', occurrenceDate: '2026-09-10' }));
      // Two of two, though one still waits to be confirmed.
      await same('2026-10-10', 'error.scheduled.installmentDone');
      await act('deleteScheduled', { id: 't' });
      expect(await refusal(...form('t'))).toBe('error.notFound.template');
    });

    test('pressed twice, or in two tabs at once: one is booked', async () => {
      await template('t', over);
      const before = await balance('chk');
      const answers = await Promise.all([
        refusal(...form('t', { id: newId('e') })),
        refusal(...form('t', { id: newId('e'), time: '08:01' })),
        refusal('postScheduled', { templateId: 't', date: DUE, occurrenceDate: DUE, expectOpen: true }),
      ]);
      expect(answers).toEqual(['done', 'error.scheduled.alreadyPosted', 'error.scheduled.alreadyPosted']);
      expect(await balance('chk')).toBeCloseTo(before - 30, 6);
    });

    test('sent again after a lost answer it is the same one, not “already posted”', async () => {
      await template('t', { ...over, installmentTotal: 1 });
      const id = newId('e');
      await act(...form('t', { id }));
      const before = await dump();
      expect(await refusal(...form('t', { id }))).toBe('done');
      for (const other of [{ occurrenceDate: '2026-09-10' }, { sourceTemplateId: 'rt-spotify' }, { status: 'pending' }]) {
        expect(await refusal(...form('t', { id, ...other }))).toBe('error.transaction.savedBefore');
      }
      expect(await dump()).toEqual(before);
    });

    test('without `expectOpen` an entry may be linked to any date by hand', async () => {
      await template('t', over);
      expect(await refusal(...form('t', { expectOpen: undefined, occurrenceDate: '2026-08-11' }))).toBe('done');
    });
  });
}

test('an account of another ledger than the item’s is refused, also as one of several', async () => {
  await template('fam', { ledgerId: 'family', accountId: 'f-dbs', category: null });
  const before = await dump();
  expect(await refusal(...forms.expense('fam'))).toBe('error.invalidArgs');
  expect(await refusal(...forms.transfer('fam'))).toBe('error.invalidArgs');
  expect(await refusal(...forms.expense('fam', {
    accountId: undefined, accounts: [{ accountId: 'chk', amount: -10 }, { accountId: 'sav', amount: -20 }],
  }))).toBe('error.invalidArgs');
  expect(await dump()).toEqual(before);
  // Its own ledger's account is fine.
  expect(await refusal(...forms.expense('fam', { ledgerId: 'family', accountId: 'f-dbs', currency: 'SGD', categoryId: null }))).toBe('done');
});

test('a split and new tags go with the date, and stay behind with it when it is refused', async () => {
  await template('t');
  await act('skipScheduledOccurrence', { templateId: 't', date: DUE });
  const args = { splits: [{ categoryId: 'food', amount: -10 }, { categoryId: 'health', amount: -20 }], newTags: [{ id: 'tag-gym', name: 'Gym tag' }] };
  const before = await dump();
  expect(await refusal(...forms.expense('t', args))).toBe('error.scheduled.skipped');
  expect(await dump()).toEqual(before);
  await act('unskipScheduledOccurrence', { templateId: 't', date: DUE });
  await act(...forms.expense('t', args));
  const [tx] = (await state()).transactions.filter((x) => x.sourceTemplateId === 't');
  expect([tx.splits?.map((s) => s.amount), tx.tags, tx.occurrenceDate]).toEqual([[-10, -20], ['tag-gym'], DUE]);
});

test('an amount that varies: Post can’t, the form can', async () => {
  await template('t', { amount: null });
  expect(await refusal('postScheduled', { templateId: 't', date: DUE, expectOpen: true })).toBe('error.scheduled.variableAmount');
  await act(...forms.expense('t', { amount: -17.5 }));
  expect((await itemOf('t')).booked).toEqual([[DUE, DUE, -17.5, false]]);
});

describe('transfers added with a status', () => {
  test('a pending one moves nothing until it is confirmed', async () => {
    const [chk, sav] = [await balance('chk'), await balance('sav')];
    const id = newId('e');
    await act('createTransfer', { id, fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 30, date: DUE, status: 'pending' });
    expect([await balance('chk'), await balance('sav')]).toEqual([chk, sav]);
    await act('confirmTransaction', { id });
    expect([await balance('chk'), await balance('sav')]).toEqual([chk - 30, sav + 30]);
    // Sent again now, it is another request: this one would be pending.
    expect(await refusal('createTransfer', { id, fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 30, date: DUE, status: 'pending' })).toBe('error.transaction.savedBefore');
  });

  test('between ledgers both halves wait, and are confirmed together', async () => {
    await act('createInterledgerTransfer', { fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 30, toAmount: 40, date: DUE, status: 'pending' });
    const halves = () => sql("SELECT ledger_id, status FROM entries WHERE kind = 'interledger' ORDER BY ledger_id");
    expect(await halves()).toEqual([{ ledger_id: 'family', status: 'pending' }, { ledger_id: 'personal', status: 'pending' }]);
    const [family] = await sql("SELECT id FROM entries WHERE kind = 'interledger' AND ledger_id = 'family'");
    const before = [await balance('chk'), await balance('f-dbs')];
    await act('confirmTransaction', { id: String(family.id) });
    expect((await halves()).map((h) => h.status)).toEqual(['confirmed', 'confirmed']);
    expect([await balance('chk'), await balance('f-dbs')]).toEqual([before[0] - 30, before[1] + 40]);
  });
});
