// One account's page over the real write path: what it says about a card, Delete, and
// searching inside it. And putting the accounts in order.

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { pressMenuItem, setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { button } = formTester(dom);
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
const consoleError = console.error;
afterEach(() => { setSystemTime(); console.error = consoleError; });

const t = en.accounts;
type Server = Awaited<ReturnType<typeof ledgerServer>>;
const account = (over: object) => ({ id: 'new', ledgerId: 'personal', name: 'New One', type: 'cash', currency: 'USD', openingBalance: 0, ...over });

async function open(id: string | null, prepare?: (s: Server) => Promise<unknown>) {
  const server = await ledgerServer(dom);
  await prepare?.(server);
  await server.load();
  const { default: Layout } = await import('@/app/(main)/accounts/layout');
  const { default: Page } = id ? await import('@/app/(main)/accounts/[id]/page') : await import('@/app/(main)/accounts/page');
  const el = await dom.render(<Layout><Page /></Layout>, { pathname: id ? `/accounts/${id}` : '/accounts', params: id ? { id } : {} });
  return { server, el, list: el.querySelector('section')!, detail: el.querySelector('[data-slot="column-detail"]')! };
}
const menuOf = async (detail: ParentNode, name: string) => {
  await dom.click(detail.querySelector(`[aria-label="Actions for ${name}"]`)!);
  return [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent);
};

describe('what the page says about a card', () => {
  const says = async (balance: number, patch: object) => {
    const { detail } = await open('new', async (s) => {
      await s.elsewhere('createAccount', account({ type: 'credit_card', openingBalance: balance, openingDate: '2026-01-01' }));
      await s.elsewhere('updateAccount', { id: 'new', patch });
    });
    return detail.textContent!;
  };

  test('its bank, the end of its number, its note and its days', async () => {
    const text = await says(0, { institution: 'DBS', accountLast4: '0042', notes: 'For work', statementDay: 22, dueDay: 22 });
    expect(text).toContain('DBS · Ends in 0042');
    expect(text).toContain('For work');
    expect(text).toContain('Statement on the 22nd');
    expect(text).toContain('Payment due Dec 22'); // today still counts
  });

  for (const [balance, limit, expected] of [
    [-300, 1000, '$700.00 of $1,000.00 left'],
    [-1000, 1000, '$0.00 of $1,000.00 left'],
    [-1200, 1000, '$200.00 over the $1,000.00 limit'],
    [50, 1000, '$1,000.00 limit, $50.00 in credit'],
    [-5, 0, '$5.00 over the $0.00 limit'],
  ] as const) {
    test(`${balance} of ${limit}: ${expected}`, async () => {
      expect(await says(balance, { creditLimit: limit })).toContain(expected);
    });
  }

  test('a due day past the end of the month is its last day', async () => {
    setSystemTime(new Date('2027-02-10T12:00:00'));
    expect(await says(0, { dueDay: 31 })).toContain('Payment due Feb 28');
    setSystemTime(new Date('2026-12-21T12:00:00'));
    expect(await says(0, { dueDay: 20 })).toContain('Payment due Jan 20');
  });

  test('none of it once the account is something else', async () => {
    const text = await says(-300, { creditLimit: 1000, dueDay: 5, statementDay: 5, type: 'savings' });
    expect(text).not.toContain('left');
    expect(text).not.toContain('Payment due');
    expect(text).not.toContain('Statement on');
  });

  test('left out of net worth, it says so and the list’s total is without it', async () => {
    const total = async (over: number) => {
      const { detail, list } = await open('new', (s) => s.elsewhere('createAccount', account({ openingBalance: 1000, includeInNetWorth: over })));
      return [detail.textContent!.includes(t.detail.notInNetWorth), Number(list.querySelector('dl dd')!.textContent!.replace(/[^\d.]/g, ''))] as const;
    };
    const [saidIn, withIt] = await total(1);
    const [saidOut, withoutIt] = await total(0);
    expect([saidIn, saidOut]).toEqual([false, true]);
    expect(withIt - withoutIt).toBeCloseTo(1000, 2);
  });
});

describe('Delete', () => {
  const question = () => document.querySelector('[role="alertdialog"]')!;

  test('an account with only an opening balance goes, and the balance with it', async () => {
    const { server, detail } = await open('new', (s) => s.elsewhere('createAccount', account({ openingBalance: 12.5 })));
    await pressMenuItem(dom, detail, 'Actions for New One', t.detail.delete);
    expect(question().textContent).toContain('opening balance of $12.50');
    expect(server.writes).toEqual([]);
    await dom.click(button(en.common.delete, question()));
    expect(server.writes).toEqual(['deleteAccount']);
    expect((await server.state()).accounts.some((a) => a.id === 'new')).toBe(false);
    expect(dom.visits).toEqual(['/accounts']);
    expect(await server.audit()).toEqual([]);
  });

  test('an archived one can be deleted too', async () => {
    const { detail } = await open('new', async (s) => {
      await s.elsewhere('createAccount', account({}));
      await s.elsewhere('archiveAccount', { id: 'new' });
    });
    expect((await menuOf(detail, 'New One')).slice(-2)).toEqual([t.unarchive.button, t.detail.delete]);
  });

  const uses: [string, (s: Server) => Promise<unknown>][] = [
    ['a pending transaction', (s) => s.elsewhere('addTransaction', { ledgerId: 'personal', accountId: 'new', merchant: 'X', amount: -1, currency: 'USD', date: '2026-12-30', status: 'pending' })],
    ['a holding', (s) => s.elsewhere('createHolding', { id: 'h', ledgerId: 'personal', accountId: 'new', symbol: 'VTI', shares: 1, costBasis: 100 })],
    ['a scheduled item', (s) => s.elsewhere('createScheduled', { ledgerId: 'personal', name: 'Rent', type: 'expense', amount: 5, frequency: 'monthly', dayOfMonth: 1, accountId: 'new', startDate: '2027-01-01' })],
    ['a budget', (s) => s.elsewhere('createBudget', { id: 'b', ledgerId: 'personal', name: 'B', type: 'expense', amount: 5, frequency: 'monthly', startDate: '2026-12-01', isRecurring: 1, accountIds: ['new'] })],
  ];
  for (const [what, use] of uses) {
    test(`isn’t offered with ${what}: Archive is`, async () => {
      const { detail } = await open('new', async (s) => {
        await s.elsewhere('createAccount', account({ type: 'investment' }));
        await use(s);
      });
      const items = await menuOf(detail, 'New One');
      expect(items).toContain(t.detail.archive);
      expect(items).not.toContain(t.detail.delete);
    });
  }

  test('refused by the server, because another tab used it meanwhile: the account stays', async () => {
    console.error = () => {};
    const { server, detail } = await open('new', (s) => s.elsewhere('createAccount', account({})));
    await pressMenuItem(dom, detail, 'Actions for New One', t.detail.delete);
    await server.elsewhere('addTransaction', { ledgerId: 'personal', accountId: 'new', merchant: 'X', amount: -1, currency: 'USD', date: '2026-12-20' });
    await dom.click(button(en.common.delete, question()));
    expect((await server.state()).accounts.some((a) => a.id === 'new')).toBe(true);
    expect(dom.visits).toEqual([]);
    expect(detail.textContent).toContain('New One');
  });
});

describe('searching inside an account', () => {
  const add = (merchant: string, amount: number, date: string, status = 'confirmed') => (s: Server) =>
    s.elsewhere('addTransaction', { ledgerId: 'personal', accountId: 'new', merchant, amount, currency: 'USD', date, time: '10:00', status });
  const page = () => open('new', async (s) => {
    await s.elsewhere('createAccount', account({}));
    for (const row of [add('Pay', 500, '2026-11-01'), add('Bakery', -40, '2026-11-15'), add('Cinema', -10, '2026-11-20'), add('Bakery', -5, '2026-12-01'), add('Florist', -7, '2026-12-30', 'pending')]) await row(s);
  });
  const rows = (el: ParentNode) => [...el.querySelectorAll('[data-slot="money-row"]')].map((r) => r.textContent!);

  test('leaves what matches; months total that, and every row keeps its balance', async () => {
    const { detail } = await page();
    const box = detail.querySelector('input')!;
    expect(rows(detail)).toHaveLength(5);
    await dom.type(box, ' bakery ');
    expect(rows(detail)).toHaveLength(2);
    // 500 − 40 = 460, and 460 − 10 − 5 = 445: worked out over the whole list.
    expect(rows(detail)[0]).toContain('$445.00');
    expect(rows(detail)[1]).toContain('$460.00');
    expect(detail.textContent).toContain('Money in $0.00Money out −$40.00');
    // The account's own figure doesn't follow the search.
    expect(detail.querySelector('header')!.textContent).toContain('$445.00');
  });

  test('finds pending rows alone, and says when nothing matches', async () => {
    const { detail } = await page();
    const box = detail.querySelector('input')!;
    await dom.type(box, 'florist');
    expect(rows(detail)).toHaveLength(1);
    expect(detail.textContent).not.toContain(t.detail.noMatches);
    await dom.type(box, 'zebra');
    expect(rows(detail)).toHaveLength(0);
    expect(detail.textContent).toContain(t.detail.noMatches);
    expect(detail.textContent).not.toContain(t.detail.noTransactions);
  });

  test('works while reconciling, where the difference still counts every row', async () => {
    const { detail } = await page();
    await pressMenuItem(dom, detail, 'Actions for New One', t.detail.reconcile);
    const summary = () => /\d+ cleared · \d+ to review/.exec(detail.textContent!)![0];
    const before = summary();
    await dom.type(detail.querySelector(`[aria-label="Search transactions in New One"]`)!, 'cinema');
    expect(rows(detail)).toHaveLength(1);
    expect(summary()).toBe(before);
  });
});

describe('Reorder', () => {
  const start = async (prepare?: (s: Server) => Promise<unknown>) => {
    const opened = await open(null, prepare);
    await pressMenuItem(dom, opened.list, t.filter.aria, t.reorder.start);
    const move = (id: string, dir: 1 | -1) => opened.list.querySelector<HTMLElement>(`[data-move="${id} ${dir}"]`)!;
    const done = () => dom.click(button(en.common.done, opened.list));
    const placed = async (id: string) => (await opened.server.state()).accounts.find((a) => a.id === id)!.groupId;
    /** The ledger's accounts and groups as the server lists them. */
    const order = async () => {
      const s = await opened.server.state();
      return {
        accounts: s.accounts.filter((a) => a.ledgerId === 'personal').map((a) => a.id),
        groups: s.accountGroups.filter((g) => g.ledgerId === 'personal').map((g) => g.id),
      };
    };
    return { ...opened, move, done, placed, order };
  };

  test('within a group: nothing is written until Done, and the button keeps the focus', async () => {
    const { server, move, done, order } = await start();
    expect((await order()).accounts.slice(0, 2)).toEqual(['chk', 'sav']);
    await dom.click(move('chk', 1));
    expect(document.activeElement === move('chk', 1)).toBe(true);
    expect(server.writes).toEqual([]);
    await done();
    expect((await order()).accounts.slice(0, 2)).toEqual(['sav', 'chk']);
    expect(server.writes).toEqual(['setAccountOrder']);
    // Only the rows whose place changed: the other groups are left alone.
    const { groups, accounts } = dom.calls.at(-1)!.args as { groups: unknown[]; accounts: { id: string }[] };
    expect(groups).toEqual([]);
    expect(accounts.length > 0 && accounts.every((a) => ['chk', 'sav'].includes(a.id))).toBe(true);
  });

  test('past the end of its group an account goes on into the next one, which the button says', async () => {
    const { move, done, placed, list } = await start();
    expect(move('sav', 1).getAttribute('aria-label')).toBe('Move Marcus Savings to Credit Cards');
    await dom.click(move('sav', 1));
    expect(list.querySelector('[data-slot="accounts-reorder"] [role="status"]')!.textContent).toStartWith('Credit Cards: ');
    await done();
    expect(await placed('sav')).toBe('credit');
  });

  test('up out of the first group it has none, and on into an empty group it can go', async () => {
    const { move, done, placed } = await start();
    expect(move('chk', -1).getAttribute('aria-label')).toBe('Move Chase Checking out of its group');
    await dom.click(move('chk', -1));
    await dom.click(move('inv', 1)); // Loans & Mortgage has none
    await done();
    expect([await placed('chk'), await placed('inv')]).toEqual([null, 'loan']);
  });

  test('a group moves with what is in it, and only groups are written', async () => {
    const { server, move, done, order } = await start();
    const before = (await order()).groups;
    await dom.click(move('invest', -1));
    await done();
    expect(before).toEqual(['cash', 'credit', 'invest', 'loan']);
    expect((await order()).groups).toEqual(['cash', 'invest', 'credit', 'loan']);
    expect(server.writes).toEqual(['setAccountOrder']);
    expect((dom.calls.at(-1)!.args as { accounts: unknown[] }).accounts).toEqual([]);
  });

  test('where there is no further to go the arrow stays, and does nothing', async () => {
    const { server, move, done } = await start();
    expect(move('cash', -1).getAttribute('aria-disabled')).toBe('true');
    await dom.click(move('cash', -1));
    await done();
    expect(server.writes).toEqual([]);
  });

  test('moved there and back writes nothing; leaving without Done writes what was moved', async () => {
    const back = await start();
    await dom.click(back.move('chk', 1));
    await dom.click(back.move('chk', -1));
    await back.done();
    expect(back.server.writes).toEqual([]);

    const left = await start();
    await dom.click(left.move('sav', 1));
    await dom.rerender(<p>elsewhere</p>);
    await dom.flush();
    expect(await left.placed('sav')).toBe('credit');
  });
});

test('in Chinese an account’s type is named in Chinese', async () => {
  window.localStorage.setItem('finch.locale', 'zh-CN');
  const { detail } = await open('cc');
  expect(detail.textContent).toContain('信用卡 · USD');
  expect(detail.textContent).not.toContain('Credit');
});
