// What a form says before it saves, against what the server then does: the charge in the
// account's currency, a copy of a transaction, a scheduled date filled in, and which of the
// picked rows can be given another category.

import { describe, expect, test } from 'bun:test';
import { actionIds, activityRows, recategorizableIds } from '@/lib/activity';
import { duplicateStart, scheduledStart, type AddStart } from '@/lib/add-start';
import { accountCharge } from '@/lib/transaction-edit';
import type { Tx } from '@/shared/types/transactions';
import { ledgerFile } from '@/backend/db/ledger-file.fixtures';
import { newId } from '@/shared/ids';

const ledger = ledgerFile();
const { act, refusal, sql, add, state, balance } = ledger;

const account = (id: string, currency: string, over: Record<string, unknown> = {}) =>
  act('createAccount', { id, ledgerId: 'personal', name: id, type: 'cash', currency, ...over });

test('the charge the form shows is the one that is booked', async () => {
  for (const [id, currency] of [['usd', 'USD'], ['jpy', 'JPY'], ['kwd', 'KWD'], ['eur', 'EUR']]) await account(id, currency);
  for (const [date, currency, rate] of [
    ['2026-07-01', 'EUR', 1.1], ['2026-07-10', 'EUR', 1.2345], ['2026-07-05', 'JPY', 0.00671], ['2026-07-20', 'KWD', 3.2567], ['2026-07-08', 'EUR', 0],
  ] as const) if (rate) await act('setExchangeRate', { date, currency, rate });
  const { exchangeRates } = await state();
  let n = 0;
  for (const [accountId, own] of [['usd', 'USD'], ['jpy', 'JPY'], ['kwd', 'KWD'], ['eur', 'EUR']]) {
    for (const currency of ['USD', 'EUR', 'JPY', 'KWD']) {
      for (const [amount, date] of [[-1234.56, '2026-07-09'], [-0.7, '2026-07-10'], [99.99, '2026-06-01']] as const) {
        const typed = currency === 'JPY' ? Math.round(amount) || -1 : amount;
        const said = accountCharge(typed, currency, own, date, exchangeRates);
        if (currency === own) { expect(said).toBeNull(); continue; }
        const id = newId('e');
        await act('addTransaction', { id, ledgerId: 'personal', accountId, amount: typed, currency, merchant: `m${n}`, categoryId: null, date });
        const [leg] = await sql('SELECT amount FROM postings WHERE entry_id = ? AND account_id IS NOT NULL', [id]);
        expect([own, currency, typed, date, (said as { charged: number }).charged]).toEqual([own, currency, typed, date, Number(leg.amount)]);
        n++;
      }
    }
  }
  expect(n).toBe(36);
  // Without a rate it names the currency the server's refusal names.
  expect(accountCharge(-5, 'THB', 'USD', '2026-07-09', exchangeRates)).toEqual({ missing: 'THB' });
  await account('thb', 'THB');
  expect(accountCharge(-5, 'EUR', 'THB', '2026-07-09', exchangeRates)).toEqual({ missing: 'THB' });
  const refused = await act('addTransaction', { ledgerId: 'personal', accountId: 'thb', amount: -5, currency: 'EUR', merchant: 'x', date: '2026-07-09' }).catch((e: { params: { currency: string } }) => e);
  expect((refused as { params: { currency: string } }).params.currency).toBe('THB');
});

describe('a copy', () => {
  const rowOf = async (id: string): Promise<{ tx: Tx; legs: Tx[] }> => {
    const legs = (await state()).transactions.filter((t) => t.entryId === id);
    return { tx: legs[0], legs };
  };
  const copy = async (id: string, other?: Tx) => duplicateStart({ ...await rowOf(id), other }, (await state()).accounts);

  /** Book a start as the form does. */
  const save = async (s: AddStart) => {
    const sign = s.type === 'expense' ? -1 : 1;
    return add({
      ledgerId: s.ledgerId, accountId: s.accountId, amount: sign * Number(s.amount), currency: s.currency, kind: s.type, merchant: s.merchant, categoryId: s.categoryId ?? null,
      tagIds: s.tagIds, refundedTransactionId: s.refundOf, date: '2026-08-01', time: '12:00',
      splits: s.splits?.map((p) => ({ categoryId: p.categoryId || null, amount: sign * Number(p.amount) })),
    });
  };
  const said = ({ tx }: { tx: Tx }) => ({
    kind: tx.kind, account: tx.account, amount: tx.nativeAmount, currency: tx.currency, charged: tx.accountAmount, category: tx.category, merchant: tx.merchant,
    tags: [...(tx.tags ?? [])].sort(), splits: tx.splits?.map((p) => [p.categoryId, p.amount]), refundOf: tx.refundedTransactionId,
  });

  test('saved, it is the same transaction on another day, whatever its kind', async () => {
    const purchase = await add({ amount: -80, time: '08:00' });
    const kinds: Record<string, unknown>[] = [
      {}, { amount: 1200, categoryId: null }, { amount: -1000, currency: 'JPY' }, { tagIds: ['tag-tax', 'tag-business'] },
      { splits: [{ categoryId: 'food', amount: -10.01 }, { categoryId: null, amount: -19.99 }] },
      { amount: -1000, currency: 'JPY', splits: [{ categoryId: 'food', amount: -333 }, { categoryId: 'shop', amount: -667 }] },
      { amount: 12.5, kind: 'refund', refundedTransactionId: purchase },
    ];
    for (const [i, kind] of kinds.entries()) {
      const id = await add({ ...kind, merchant: `Kind ${i}`, note: 'mine', time: `10:0${i}` });
      const start = (await copy(id))!;
      expect([start.note, start.when, start.scheduled, start.copyOf]).toEqual([undefined, undefined, undefined, (await rowOf(id)).tx.id]);
      expect(said(await rowOf(await save(start)))).toEqual(said(await rowOf(id)));
    }
  });

  test('a transfer keeps its direction from either side, and both figures where they differ', async () => {
    await account('yen', 'JPY');
    await act('createTransfer', { fromAccountId: 'chk', toAccountId: 'yen', fromAmount: 10, toAmount: 1500, date: '2026-07-10' });
    await act('createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 25.5, date: '2026-07-11' });
    await act('createInterledgerTransfer', { fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 50, toAmount: 65, date: '2026-07-12' });
    const { transactions, accounts } = await state();
    const both = (date: string) => transactions.filter((t) => t.date === date && ['transfer', 'interledger'].includes(t.kind!));
    const wanted: [string, object][] = [
      ['2026-07-10', { type: 'transfer', accountId: 'chk', toAccountId: 'yen', amount: '10.00', received: '1500' }],
      ['2026-07-11', { type: 'transfer', accountId: 'chk', toAccountId: 'sav', amount: '25.50', received: undefined }],
      ['2026-07-12', { type: 'transfer', accountId: 'chk', toAccountId: 'f-dbs', amount: '50.00', received: '65.00' }],
    ];
    for (const [date, start] of wanted) {
      const [a, b] = both(date);
      for (const [tx, other] of [[a, b], [b, a]]) {
        const got = duplicateStart({ tx, other, legs: [tx, other] }, accounts)!;
        expect({ ...got, amount: Number(got.amount).toFixed(2) }).toMatchObject(start);
      }
      // Half of one, the other gone.
      expect(duplicateStart({ tx: a, legs: [a] }, accounts)).toBeNull();
    }
  });

  test('an adjustment aims for the same difference again; a purchase on several accounts can’t be copied', async () => {
    const id = newId('e');
    const before = await balance('cc');
    await act('adjustAccountBalance', { id, accountId: 'cc', targetBalance: before - 50, date: '2026-07-10' });
    expect(await copy(id)).toMatchObject({ type: 'adjustment', accountId: 'cc', targetBalance: (before - 100).toFixed(2) });
    expect(await copy(await add({ accountId: undefined, accounts: [{ accountId: 'chk', amount: -10 }, { accountId: 'sav', amount: -20 }] }))).toBeNull();
  });

  test('from an archived account it says the currency, so the amount isn’t taken for another one’s', async () => {
    await account('yen', 'JPY');
    const id = await add({ accountId: 'yen', amount: -1000 });
    expect((await copy(id))!.currency).toBeUndefined();
    await act('archiveAccount', { id: 'yen' });
    expect(await copy(id)).toMatchObject({ currency: 'JPY', amount: '1000' });
  });
});

test('a scheduled date in the form says what Post books', async () => {
  const kinds: Record<string, unknown>[] = [
    { type: 'expense', description: 'City Gym', category: 'health', startTime: '07:15' },
    { type: 'income', amount: 12.5 },
    { type: 'transfer', accountId: 'sav', fromAccountId: 'chk', description: 'Save' },
  ];
  for (const [i, kind] of kinds.entries()) {
    await act('createScheduled', { id: `s${i}`, ledgerId: 'personal', name: `Item ${i}`, amount: 30, accountId: 'chk', dayOfMonth: 10, startDate: '2026-07-10', ...kind });
    await act('postScheduled', { templateId: `s${i}`, date: '2026-07-10', time: kind.startTime ? undefined : '09:00' });
    const { scheduled, transactions } = await state();
    const start = scheduledStart(scheduled.find((t) => t.id === `s${i}`)!, '2026-07-10', 'USD', '09:00');
    const [tx, other] = transactions.filter((t) => t.sourceTemplateId === `s${i}`).sort((a, b) => a.amount - b.amount);
    const transfer = start.type === 'transfer';
    expect([start.type, start.accountId, start.toAccountId, Number(start.amount), start.categoryId ?? null, start.when, transfer ? start.note : start.merchant])
      .toEqual([tx.kind as never, tx.account, other?.account, Math.abs(tx.amount), tx.category, `2026-07-10T${tx.time}`, transfer ? tx.note : tx.merchant]);
    expect(start.scheduled).toEqual({ templateId: `s${i}`, name: `Item ${i}`, date: '2026-07-10' });
  }
  // One whose amount varies leaves it to be typed.
  await act('createScheduled', { id: 'v', ledgerId: 'personal', name: 'Power', amount: null, accountId: 'chk' });
  expect(scheduledStart((await state()).scheduled.find((t) => t.id === 'v')!, '2026-07-10', 'USD', '09:00').amount).toBeUndefined();
});

test('the rows the page says can be recategorized are the ones the server changes', async () => {
  await add({ splits: [{ categoryId: 'food', amount: -10 }, { categoryId: 'shop', amount: -20 }] });
  await add({ time: '10:00', accountId: undefined, accounts: [{ accountId: 'chk', amount: -10 }, { accountId: 'sav', amount: -20 }] });
  await add({ time: '10:01', status: 'pending' });
  const cards = [await add({ time: '10:02' }), await add({ time: '10:02', amount: -31 })];
  await sql("UPDATE entries SET group_id = 'g' WHERE id IN (?, ?)", cards);
  await act('createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 5, date: '2026-07-10' });
  await act('createInterledgerTransfer', { fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 5, toAmount: 6, date: '2026-07-10' });
  await act('adjustAccountBalance', { accountId: 'chk', targetBalance: 1, date: '2026-07-10' });
  const rows = activityRows((await state()).transactions, 'personal');
  const counts = { yes: 0, no: 0 };
  for (const row of rows) {
    const can = recategorizableIds(row);
    const { count } = await act('bulkRecategorize', { ids: actionIds(row), categoryId: 'health' });
    expect([row.tx.merchant, row.tx.kind, count]).toEqual([row.tx.merchant, row.tx.kind, can.length]);
    counts[can.length ? 'yes' : 'no']++;
  }
  expect(counts.yes).toBeGreaterThan(5);
  expect(counts.no).toBeGreaterThanOrEqual(5);
  expect(await refusal('bulkRecategorize', { ids: rows.flatMap(recategorizableIds), categoryId: null })).toBe('done');
});
