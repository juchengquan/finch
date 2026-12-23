// What the server accepts as an amount, a day or a time, whatever a form let through, and
// that a ledger which holds something it would refuse today opens, shows it, edits it and
// is restored.

import { describe, expect, test } from 'bun:test';
import { exportPackBytes, importPackBytes, withWrite } from './core/server';
import { postSimple } from './core/entries';
import { MAX_MINOR_UNITS } from './domain/_shared/accepted';
import { newId } from './domain/_shared/ids';
import { EXPENSE, ledgerFile } from './ledger-file.fixtures';

const ledger = ledgerFile();
const { act, refusal, sql, dump, balance, add, state } = ledger;

const INVALID = 'error.amount.invalid';
const ZERO = 'error.amount.zero';
const LARGE = 'error.amount.tooLarge';

/** Each refused with its code, and the ledger is as it was. */
async function refused(cases: [action: string, args: Record<string, unknown>, code: string][]) {
  const before = await dump();
  for (const [action, args, code] of cases) expect([action, args, await refusal(action, args)]).toEqual([action, args, code]);
  expect(await dump()).toEqual(before);
}
const account = (id: string, currency: string) => act('createAccount', { id, ledgerId: 'personal', name: id, type: 'cash', currency });

/** A row as an older finch could book it: past the checks of a request. */
const old = async (amount: number, over: Record<string, unknown> = {}): Promise<string> => {
  const id = newId('e');
  await withWrite(async (exec) => { await postSimple(exec, { id, ledgerId: 'personal', accountId: 'chk', amount, date: '2026-07-10', description: 'Old', kind: 'expense', categoryId: 'food', skipRules: true, ...over }); });
  await withWrite(async (exec) => { await exec("UPDATE accounts SET current_balance = (SELECT ROUND(SUM(p.amount), 2) FROM postings p JOIN entries e ON e.id = p.entry_id WHERE p.account_id = 'chk' AND e.status = 'confirmed') WHERE id = 'chk'"); });
  return id;
};

describe('an amount', () => {
  test('of nothing, of no number, or too large to keep exactly is refused, and leaves no tag behind', async () => {
    await account('yen', 'JPY');
    await account('din', 'KWD');
    const tx = (over: Record<string, unknown>) => ['addTransaction', { ...EXPENSE, id: newId('e'), newTags: [{ id: 'tag-n', name: 'N' }], ...over }] as const;
    await act('setExchangeRate', { date: '2026-07-01', currency: 'KWD', rate: 3.25 });
    await refused([
      [...tx({ amount: 0 }), ZERO], [...tx({ amount: -0.004 }), ZERO], [...tx({ amount: -0.4, currency: 'JPY' }), ZERO], [...tx({ accountId: 'din', amount: -0.0004 }), ZERO],
      // One yen is something, but nothing on a dollar account: 0.0065.
      [...tx({ amount: -0.5, currency: 'JPY' }), ZERO],
      [...tx({ amount: NaN }), INVALID], [...tx({ amount: -Infinity }), INVALID], [...tx({ amount: '30' }), INVALID], [...tx({ amount: null }), INVALID],
      [...tx({ amount: -1_000_000_000_000.01 }), LARGE], [...tx({ accountId: 'yen', amount: -100_000_000_000_001 }), LARGE], [...tx({ accountId: 'din', amount: -100_000_000_000.001 }), LARGE],
      // Fine as typed, and too large on the account.
      [...tx({ accountId: 'yen', currency: 'USD', amount: -900_000_000_000 }), LARGE],
      [...tx({ accountId: undefined, amount: -10, accounts: [{ accountId: 'chk', amount: -10 }, { accountId: 'sav', amount: 0 }] }), ZERO],
    ]);
  });

  test('up to the limit is kept to the last cent', async () => {
    expect(MAX_MINOR_UNITS * 90).toBeLessThan(Number.MAX_SAFE_INTEGER);
    await account('big', 'USD');
    await add({ accountId: 'big', amount: 999_999_999_999.99 });
    await add({ accountId: 'big', amount: 0.01, time: '10:00' });
    expect(await balance('big')).toBe(1_000_000_000_000);
    await add({ accountId: 'big', amount: -0.01, time: '10:01' });
    expect(await balance('big')).toBe(999_999_999_999.99);
  });

  test('is judged on an edit as well, in the currency it is in', async () => {
    const id = await add();
    await act('setExchangeRate', { date: '2026-07-01', currency: 'IDR', rate: 0.00006 });
    const edit = (patch: Record<string, unknown>) => ['updateTransaction', { id, patch }] as const;
    await refused([
      [...edit({ amount: 0 }), ZERO], [...edit({ amount: -0.001 }), ZERO], [...edit({ amount: NaN }), INVALID], [...edit({ amount: -2e12 }), LARGE],
      [...edit({ amount: -0.4, currency: 'JPY' }), ZERO],
      // 120 million on the account, but more rupiah than can be kept to their cent.
      [...edit({ amount: -2e12, currency: 'IDR' }), LARGE],
      ['editTransaction', { id, patch: { amount: -0.004 } }, ZERO], ['editTransaction', { id, patch: { amount: -2e12 } }, LARGE],
    ]);
  });

  test('of a transfer, within a ledger or between two, new or changed', async () => {
    const move = { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 5, date: '2026-07-10' };
    const far = { ...move, toAccountId: 'f-dbs', toAmount: 6 };
    await act('createTransfer', move);
    await act('createInterledgerTransfer', far);
    const idOf = async (kind: string) => String((await sql('SELECT id FROM entries WHERE kind = ? LIMIT 1', [kind]))[0].id);
    const [mine, pair] = [await idOf('transfer'), await idOf('interledger')];
    await account('yen', 'JPY');
    await act('createTransfer', { ...move, toAccountId: 'yen', toAmount: 700, date: '2026-07-11' });
    const [{ id: exchange }] = await sql("SELECT id FROM entries WHERE kind = 'transfer' AND date = '2026-07-11'");
    const [sent, received] = ['error.transfer.amountGt0', 'error.transfer.receivedGt0'];
    await refused([
      ['createTransfer', { ...move, fromAmount: 0 }, sent], ['createTransfer', { ...move, fromAmount: 0.004 }, sent], ['createTransfer', { ...move, fromAmount: 2e12 }, LARGE],
      ['createInterledgerTransfer', { ...far, fromAmount: 2e12 }, LARGE], ['createInterledgerTransfer', { ...far, toAmount: 2e12 }, LARGE], ['createInterledgerTransfer', { ...far, toAmount: 0 }, received],
      ['updateTransfer', { id: mine, patch: { fromAmount: 0 } }, sent], ['updateTransfer', { id: mine, patch: { fromAmount: 2e12 } }, LARGE],
      ['updateTransfer', { id: exchange, patch: { fromAmount: 2e12, toAmount: 700 } }, LARGE], ['updateTransfer', { id: exchange, patch: { fromAmount: 5, toAmount: 2e14 } }, LARGE],
      ['updateInterledgerTransfer', { id: pair, patch: { fromAmount: 2e12 } }, LARGE], ['updateInterledgerTransfer', { id: pair, patch: { toAmount: 0 } }, received],
    ]);
  });

  test('of a scheduled item, a budget, an opening balance or an adjustment', async () => {
    await act('createScheduled', { id: 's', ledgerId: 'personal', name: 'Gym', amount: 30, accountId: 'chk', startDate: '2027-01-01' });
    await act('createBudget', { id: 'b', ledgerId: 'personal', name: 'B', amount: 50 });
    await refused([
      ['createScheduled', { name: 'X', amount: 0, accountId: 'chk' }, ZERO], ['createScheduled', { name: 'X', amount: 'ten', accountId: 'chk' }, INVALID], ['updateScheduled', { id: 's', patch: { amount: 2e12 } }, LARGE],
      ['createBudget', { name: 'X', amount: 0.004 }, ZERO], ['updateBudget', { id: 'b', patch: { amount: 2e12 } }, LARGE],
      ['updateBudgetCycle', { id: 'b', patch: { frequency: 'weekly', startDate: '2026-12-21', amount: 0.001 } }, ZERO],
      ['createAccount', { name: 'X', openingBalance: 2e12, currency: 'USD' }, LARGE], ['createAccount', { name: 'X', openingBalance: 'x', currency: 'USD' }, INVALID],
      ['setOpeningBalance', { id: 'chk', amount: -2e12 }, LARGE],
      ['adjustAccountBalance', { accountId: 'chk', targetBalance: 2e12, date: '2026-07-10' }, LARGE],
      ['reconcileAccount', { accountId: 'chk', statementBalance: 2e12, postAdjustment: true }, LARGE],
    ]);
    // A varying item has none.
    expect(await refusal('updateScheduled', { id: 's', patch: { amount: null } })).toBe('done');
  });
});

test('a zero that means something still goes through', async () => {
  await act('createAccount', { id: 'z', ledgerId: 'personal', name: 'Z', type: 'cash', currency: 'USD', openingBalance: 0 });
  await add({ accountId: 'z', amount: 12 });
  expect(await refusal('adjustAccountBalance', { accountId: 'z', targetBalance: 12, date: '2026-07-11' })).toBe('done');
  expect(await refusal('adjustAccountBalance', { accountId: 'z', targetBalance: 0, date: '2026-07-11' })).toBe('done');
  expect(await balance('z')).toBe(0);
  expect(await refusal('reconcileAccount', { accountId: 'z', statementBalance: 0, postAdjustment: true })).toBe('done');
  expect(await refusal('setOpeningBalance', { id: 'chk', amount: 0 })).toBe('done');
  expect(await sql("SELECT id FROM entries WHERE id IN ('open-chk', 'open-z')")).toEqual([]);
});

describe('what a ledger holds already', () => {
  for (const [what, amount] of [['of nothing', 0], ['past the limit', -3e12]] as const) {
    test(`an amount ${what} is shown, and everything beside it can be changed`, async () => {
      const id = await old(amount);
      const shown = async () => (await state()).transactions.find((t) => t.entryId === id)!;
      expect(Math.abs((await shown()).amount)).toBe(Math.abs(amount));
      const edits: [string, Record<string, unknown>][] = [
        ['updateTransaction', { id, patch: { note: 'seen' } }],
        // The whole form sent back, its amount too.
        ['updateTransaction', { id, patch: { merchant: 'New', category: 'shop', amount, currency: 'USD', account: 'chk', date: '2026-07-10' } }],
        ['updateTransaction', { id, patch: { date: '2026-07-11', amount } }],
        ['updateTransaction', { id, patch: { account: 'sav' } }],
        ['editTransaction', { id, patch: { category: 'food', account: 'chk' } }],
        ['bulkRecategorize', { ids: [id], categoryId: 'health' }],
      ];
      for (const [action, args] of edits) expect([args, await refusal(action, args)]).toEqual([args, 'done']);
      if (amount !== 0) expect(await refusal('updateTransaction', { id, patch: { kind: 'income', amount: -amount } })).toBe('done');
      expect(await shown()).toMatchObject({ merchant: 'New', note: 'seen', category: 'health', date: '2026-07-11' });
      expect(Math.abs((await shown()).amount)).toBe(Math.abs(amount));
      // And its amount can be put right.
      expect(await refusal('updateTransaction', { id, patch: { amount: -5 } })).toBe('done');
    });
  }

  test('a backup with such rows is restored as it was', async () => {
    const ids = [await old(0), await old(-3e12)];
    await sql("INSERT INTO scheduled_templates (id, ledger_id, name, kind, amount, frequency, day_of_month, account_id, is_active, start_date, created_at, updated_at) VALUES ('s0', 'personal', 'Zero', 'expense', 0, 'monthly', 1, 'chk', 1, '2027-01-01', 'x', 'x')");
    const rows = () => sql('SELECT id, amount FROM postings WHERE entry_id IN (?, ?) ORDER BY id', ids);
    const before = await rows();
    const { bytes } = await exportPackBytes();
    await act('deleteTransactions', { ids, today: '2026-09-15' });
    await importPackBytes(bytes, { confirmOverwrite: true });
    expect(await rows()).toEqual(before);
    expect(await refusal('updateScheduled', { id: 's0', patch: { name: 'Nothing', amount: 0 } })).toBe('done');
  });
});

describe('a day and a time', () => {
  const DATE = 'error.date.invalid';
  const TIME = 'error.time.invalid';
  const NO_DAYS = ['2026-02-30', '2026-13-01', '', '2026-7-1', '10/07/2026', '2026-07-10T09:30', '9999-99-99', null];
  const NO_TIMES = ['24:00', '9:30', '09:60', 'noon', '09:30:99'];

  test('of a transaction, new or changed', async () => {
    const id = await add();
    await refused([
      ...NO_DAYS.map((date) => ['addTransaction', { ...EXPENSE, id: newId('e'), date }, DATE] as [string, Record<string, unknown>, string]),
      ...[...NO_TIMES, ''].map((time) => ['addTransaction', { ...EXPENSE, id: newId('e'), time }, TIME] as [string, Record<string, unknown>, string]),
      ['addTransaction', { ...EXPENSE, id: newId('e'), sourceTemplateId: 'rt-spotify', occurrenceDate: '2026-02-30' }, DATE],
      ['updateTransaction', { id, patch: { date: '2026-02-30' } }, DATE], ['updateTransaction', { id, patch: { date: '' } }, DATE], ['updateTransaction', { id, patch: { time: '25:00' } }, TIME],
      ['editTransaction', { id, patch: { date: '2026-02-30' } }, 'error.invalidArgs'],
      ['adjustAccountBalance', { accountId: 'chk', targetBalance: 1, date: '2026-02-30' }, DATE], ['adjustAccountBalance', { accountId: 'chk', targetBalance: 1, date: '2026-07-10', time: '25:00' }, TIME],
      ['reconcileAccount', { accountId: 'chk', statementBalance: 1, statementDate: '2026-02-30' }, DATE],
      ['reconcileAccount', { accountId: 'chk', statementBalance: 1, statementDate: '2026-07-10', statementTime: '99:99' }, 'error.reconcile.timeFormat'],
      ['createAccount', { name: 'X', openingBalance: 5, openingDate: '2026-02-30' }, DATE], ['setOpeningBalance', { id: 'chk', amount: 5, date: '2026-02-30' }, DATE],
    ]);
    // No time, a time with seconds, and a leap day are fine.
    for (const over of [{ time: undefined }, { time: '09:30:15' }, { date: '2028-02-29' }]) expect(await refusal('addTransaction', { ...EXPENSE, merchant: 'Fine', ...over })).toBe('done');
    expect(await refusal('updateTransaction', { id, patch: { time: null } })).toBe('done');
  });

  test('of a transfer, a scheduled item, a budget or a rate', async () => {
    const move = { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 5, date: '2026-07-10' };
    const far = { ...move, toAccountId: 'f-dbs', toAmount: 6 };
    await act('createTransfer', move);
    await act('createInterledgerTransfer', far);
    const idOf = async (kind: string) => String((await sql('SELECT id FROM entries WHERE kind = ? LIMIT 1', [kind]))[0].id);
    const [mine, pair] = [await idOf('transfer'), await idOf('interledger')];
    await act('createScheduled', { id: 's', ledgerId: 'personal', name: 'Gym', amount: 30, accountId: 'chk', startDate: '2027-01-01' });
    await act('createBudget', { id: 'b', ledgerId: 'personal', name: 'B', amount: 50 });
    const item = { name: 'X', amount: 5, accountId: 'chk' };
    const limit = { name: 'X', amount: 5 };
    const cycle = { frequency: 'weekly', startDate: '2026-12-21' };
    await refused([
      ['createTransfer', { ...move, date: '2026-02-30' }, DATE], ['createTransfer', { ...move, time: '25:00' }, TIME], ['createInterledgerTransfer', { ...far, date: '' }, DATE], ['createInterledgerTransfer', { ...far, time: 'x' }, TIME],
      ['updateTransfer', { id: mine, patch: { date: '2026-02-30' } }, DATE], ['updateTransfer', { id: mine, patch: { time: '25:00' } }, TIME],
      ['updateInterledgerTransfer', { id: pair, patch: { date: '2026-02-30' } }, DATE], ['updateInterledgerTransfer', { id: pair, patch: { time: '25:00' } }, TIME],
      ['createScheduled', { ...item, startDate: '2026-02-30' }, DATE], ['createScheduled', { ...item, endDate: '2027-02-29' }, DATE],
      ['updateScheduled', { id: 's', patch: { startDate: '2026-02-30' } }, DATE], ['updateScheduled', { id: 's', patch: { endDate: 'soon' } }, DATE],
      ['postScheduled', { templateId: 's', date: '2027-02-29', occurrenceDate: '2027-01-01' }, DATE], ['postScheduled', { templateId: 's', date: '2027-01-01', occurrenceDate: '2027-1-1' }, DATE], ['postScheduled', { templateId: 's', date: '2027-01-01', time: '25:00' }, TIME],
      ['createBudget', { ...limit, startDate: '2026-02-30' }, DATE], ['createBudget', { ...limit, endDate: '2026-02-30' }, DATE], ['createBudget', { ...limit, startTime: '25:00' }, TIME], ['createBudget', { ...limit, endTime: '25:00' }, TIME],
      ['updateBudget', { id: 'b', patch: { endDate: '2026-02-30' } }, DATE], ['updateBudget', { id: 'b', patch: { startDate: '' } }, DATE], ['updateBudget', { id: 'b', patch: { endTime: '25:00' } }, TIME],
      ['updateBudgetCycle', { id: 'b', patch: { ...cycle, startDate: '2026-02-30' } }, 'error.budget.dateFormat'], ['updateBudgetCycle', { id: 'b', patch: { ...cycle, startTime: '99:99' } }, 'error.budget.timeFormat'],
      ['updateBudgetCycle', { id: 'b', patch: { ...cycle, endDate: '2026-02-30' } }, DATE],
      ['setExchangeRate', { date: '2026-02-30', currency: 'EUR', rate: 1.1 }, 'error.fx.dateFormat'], ['setExchangeRate', { date: '2026-02-28', currency: 'EUR', rate: Infinity }, 'error.fx.rateGt0'],
    ]);
  });

  test('that a ledger holds already may be sent back with what was changed, and put right', async () => {
    const id = await add();
    await act('createScheduled', { id: 's', ledgerId: 'personal', name: 'Gym', amount: 30, accountId: 'chk', startDate: '2027-01-01', endDate: '2028-01-01' });
    await act('createBudget', { id: 'b', ledgerId: 'personal', name: 'B', amount: 50, isRecurring: 0 });
    await sql("UPDATE entries SET date = '2026-02-30', time = '9:30' WHERE id = ?", [id]);
    await sql("UPDATE scheduled_templates SET start_date = '2027-02-30T09:30', end_date = '2028-02-31T00:00' WHERE id = 's'");
    await sql("UPDATE budgets SET start_date = '2026-02-30', end_date = '2027-02-30', end_time = '9:00' WHERE id = 'b'");
    await sql("INSERT INTO exchange_rates (date, currency, rate, source) VALUES ('2026-02-30', 'EUR', 1.1, 'manual')");
    const s = await state();
    expect(s.transactions.find((t) => t.entryId === id)).toMatchObject({ date: '2026-02-30', time: '9:30' });
    const kept: [string, Record<string, unknown>][] = [
      ['updateTransaction', { id, patch: { note: 'x', date: '2026-02-30', time: '9:30' } }],
      ['updateScheduled', { id: 's', patch: { name: 'Club', startDate: '2027-02-30', endDate: '2028-02-31' } }],
      ['updateBudget', { id: 'b', patch: { name: 'Eating', startDate: '2026-02-30', endDate: '2027-02-30', endTime: '9:00' } }],
      ['setExchangeRate', { date: '2026-02-30', currency: 'EUR', rate: 1.2 }],
    ];
    for (const [action, args] of kept) expect([action, await refusal(action, args)]).toEqual([action, 'done']);
    const right: [string, Record<string, unknown>][] = [
      ['updateTransaction', { id, patch: { date: '2026-02-28', time: '09:30' } }], ['updateScheduled', { id: 's', patch: { startDate: '2027-02-28', endDate: '2028-02-29' } }],
      ['updateBudget', { id: 'b', patch: { startDate: '2026-02-28', endDate: '2027-02-28', endTime: '09:00' } }], ['deleteExchangeRate', { date: '2026-02-30', currency: 'EUR' }],
    ];
    for (const [action, args] of right) expect([action, await refusal(action, args)]).toEqual([action, 'done']);
  });
});
