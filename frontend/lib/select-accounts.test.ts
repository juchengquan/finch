// What the Accounts pages print: the balance after each row, the month totals and
// the net worth card. All of it is checked against the account's own balance, so
// a row that is counted twice, or not at all, shows.

import { describe, expect, test } from 'bun:test';
import { makeTx } from './dom.fixtures';
import { accountAmountOf, ledgerAmountOf, monthFeed, netWorthByAccountType, netWorthByMonth, netWorthTotals, runningBalances, selectTransactions } from '@/lib/select';
import type { AccountRow } from '@/lib/db/domain/accounts/types';
import type { Tx } from '@/lib/store';

const account = (over: Partial<AccountRow> = {}): AccountRow => ({
  id: 'eur', ledgerId: 'personal', name: 'Euro', currency: 'EUR', type: 'savings', color: null, groupId: null, groupName: null,
  balance: 0, openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0,
  lastReconciledAt: null, lastReconciledBalance: null, archivedAt: null, ...over,
});

/** A euro account in a dollar ledger that opened with €500. `accountAmount` is
 *  what the row moved the account by, `amount` what it counts for in the ledger. */
const OPENING = 500;
const history: Tx[] = [
  makeTx({ id: 'wait', date: '2026-12-21', amount: -10.8, nativeAmount: -10, accountAmount: -10, pending: true }),
  makeTx({ id: 'shop', date: '2026-12-20', amount: -43.2, nativeAmount: -40, accountAmount: -40 }),
  // Typed in yen on the euro account.
  makeTx({ id: 'yen', date: '2026-12-10', amount: -8.04, nativeAmount: -1200, currency: 'JPY', accountAmount: -7.4 }),
  makeTx({ id: 'pay', date: '2026-12-05', amount: 1080, nativeAmount: 1000, accountAmount: 1000, kind: 'income' }),
  makeTx({ id: 'adjust', date: '2026-11-30', amount: 2.7, nativeAmount: 2.5, accountAmount: 2.5, kind: 'adjustment', category: null }),
  // The other half of this transfer is on a dollar account.
  makeTx({ id: 'out', date: '2026-11-15', amount: -216, nativeAmount: -200, accountAmount: -200, kind: 'transfer', category: null }),
  makeTx({ id: 'back', date: '2026-10-02', amount: 21.6, nativeAmount: 20, accountAmount: 20, kind: 'refund' }),
].map((t) => ({ ...t, account: 'eur', currency: t.id === 'yen' ? 'JPY' : 'EUR' }));

const posted = history.filter((t) => !t.pending);
const moved = (rows: Tx[]) => Math.round(rows.reduce((s, t) => s + (t.accountAmount ?? 0), 0) * 100) / 100;
const BALANCE = OPENING + moved(posted);

describe('running balances of a foreign-currency account', () => {
  const listed = selectTransactions(history, { ledgerId: 'personal', accountId: 'eur' });
  const balances = runningBalances(listed, BALANCE);

  test('start at the account’s balance and end where the account opened', () => {
    expect(balances.get('shop')).toBe(BALANCE);
    expect(Math.round((balances.get('back')! - 20) * 100) / 100).toBe(OPENING);
  });

  test('step by what each row moved the account, adjustments and transfers included', () => {
    expect([...balances]).toEqual([
      ['shop', 1275.1], ['yen', 1315.1], ['pay', 1322.5], ['adjust', 322.5], ['out', 320], ['back', 520],
    ]);
  });

  test('a pending row has none, and does not move the ones below it', () => {
    expect(balances.has('wait')).toBe(false);
    expect([...runningBalances(posted, BALANCE)]).toEqual([...balances]);
  });

  test('showing more rows changes neither a balance nor a month total', () => {
    const full = monthFeed(posted, accountAmountOf);
    for (let limit = 1; limit <= posted.length; limit++) {
      const page = monthFeed(posted, accountAmountOf, limit);
      const shown = page.sections.flatMap((s) => s.txns);
      expect(shown.map((t) => t.id)).toEqual(posted.slice(0, limit).map((t) => t.id));
      expect(page.remaining).toBe(posted.length - limit);
      page.sections.forEach((s, i) => {
        expect([s.month, s.moneyIn, s.moneyOut]).toEqual([full.sections[i].month, full.sections[i].moneyIn, full.sections[i].moneyOut]);
      });
    }
  });
});

describe('month totals', () => {
  test('of an account add up the rows under them, in its own currency, whatever the kind', () => {
    const { sections, remaining } = monthFeed(posted, accountAmountOf);
    expect(sections.map((s) => [s.month, s.moneyIn, s.moneyOut])).toEqual([
      ['2026-12', 1000, -47.4],
      ['2026-11', 2.5, -200],
      ['2026-10', 20, 0],
    ]);
    expect(remaining).toBe(0);
  });

  test('of an account are what takes it from one month’s balance to the next', () => {
    const balances = runningBalances(posted, BALANCE);
    let after = BALANCE;
    for (const { txns, moneyIn, moneyOut } of monthFeed(posted, accountAmountOf).sections) {
      expect(balances.get(txns[0].id)).toBe(after);
      after = Math.round((after - moneyIn - moneyOut) * 100) / 100;
    }
    expect(after).toBe(OPENING);
  });

  test('of a list that mixes accounts are the ledger’s figures, as on iOS', () => {
    expect(monthFeed(posted, ledgerAmountOf).sections.map((s) => [s.month, s.moneyIn, s.moneyOut])).toEqual([
      ['2026-12', 1080, -51.24],
      ['2026-11', 2.7, -216],
      ['2026-10', 21.6, 0],
    ]);
  });

  test('leave a pending row out', () => {
    const [december] = monthFeed(history, accountAmountOf).sections;
    expect(december.txns.map((t) => t.id)).toEqual(['wait', 'shop', 'yen', 'pay']);
    expect(december.moneyOut).toBe(-47.4);
  });

  test('do not collect float dust, and nothing gives no months', () => {
    const cents = Array.from({ length: 3 }, (_, i) => makeTx({ id: `c${i}`, amount: -0.1, nativeAmount: -0.1 }));
    expect(monthFeed(cents, accountAmountOf).sections[0].moneyOut).toBe(-0.3);
    expect(monthFeed([], accountAmountOf)).toEqual({ sections: [], remaining: 0 });
  });
});

describe('net worth and liabilities', () => {
  const toBase = (amount: number, currency: string) => (currency === 'EUR' ? amount * 1.08 : amount);
  const accounts = [
    account({ id: 'cash', currency: 'USD', type: 'cash', balance: 1000 }),
    account({ id: 'eur', balance: 100 }),
    account({ id: 'card', currency: 'USD', type: 'credit_card', balance: -300 }),
    // Overdrawn, and not a card: still money owed.
    account({ id: 'over', balance: -50 }),
    account({ id: 'left-out', currency: 'USD', type: 'credit_card', balance: -9999, includeInNetWorth: 0 }),
    account({ id: 'archived', currency: 'USD', balance: -7777, isActive: false }),
    account({ id: 'elsewhere', currency: 'USD', balance: 5555, ledgerId: 'travel' }),
  ];

  test('count the accounts Insights counts, in the ledger’s currency', () => {
    const { netWorth, liabilities } = netWorthTotals(accounts, 'personal', toBase, 'USD');
    expect(netWorth).toBe(754); // 1000 + 108 − 300 − 54
    expect(liabilities).toBe(-354); // −300 − 54

    const [month] = netWorthByMonth([], accounts, 'personal', '2026-12', 1, toBase, 'USD');
    expect(netWorth).toBe(month.v);
    const byType = netWorthByAccountType(accounts, 'personal', toBase, 'USD').reduce((s, t) => s + t.balance, 0);
    expect(netWorth).toBe(byType);
  });

  test('are zero for a ledger with no accounts', () => {
    expect(netWorthTotals([], 'personal', toBase, 'USD')).toEqual({ netWorth: 0, liabilities: 0 });
  });
});
