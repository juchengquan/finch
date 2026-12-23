// Posting a scheduled date through the add form, over the real write path: a bill whose
// amount varies, and changing something before it is posted.

import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { applyServerState } from '@/lib/store/hydrate';
import { detailsOf, pressMenuItem, setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { missing, sheets, sheet, button, field, input, asked, save, close, alerts, choose } = formTester(dom);
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
const consoleError = console.error;
afterEach(() => { setSystemTime(); console.error = consoleError; });
const quiet = () => { console.error = () => {}; };

const base = { id: 'it', ledgerId: 'personal', type: 'expense', frequency: 'monthly', dayOfMonth: 20, accountId: 'chk', startDate: '2026-12-20' };

/** The Scheduled page with one item on it. */
async function page(over: object) {
  const server = await ledgerServer(dom);
  await server.exec('DELETE FROM scheduled_templates');
  await server.elsewhere('createScheduled', { ...base, ...over });
  await server.load();
  const { default: Layout } = await import('@/app/(main)/scheduled/layout');
  const { default: Page } = await import('@/app/(main)/scheduled/page');
  const el = await dom.render(<Layout><Page /></Layout>, { pathname: '/scheduled' });
  const row = () => el.querySelector('[data-slot="scheduled-list"] [data-slot="money-row"]')!;
  const booked = async () => (await server.state()).transactions.filter((x) => x.sourceTemplateId === 'it');
  return { server, row, booked };
}
const settle = () => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 750)); });

test('a bill whose amount varies: Post asks for the amount, and books that date once', async () => {
  const { server, row, booked } = await page({ name: 'Power', amount: null, category: 'health' });
  expect(detailsOf(row())).toBe('monthly · overdue Dec 20');
  await dom.click(button('Post Power for Dec 20', row()));
  expect(server.writes).toEqual([]);
  expect(sheet().textContent).toContain('Post Power');
  expect(sheet().textContent).toContain('This counts for Dec 20');
  expect(missing(() => button(en.add.types.income, sheet()))).toBe(true); // what it is, is settled
  expect(input(en.add.fields.amount).value).toBe('');
  expect(field('Category').textContent).toContain('Health');
  await save();
  expect(sheet().textContent).toContain(en.add.errors.amount);
  await dom.type(input(en.add.fields.amount), '61.2');
  // Paid two days late: still the date it was due.
  await dom.type(input(en.add.fields.date), '2026-12-22T10:00');
  await save();
  expect(server.writes).toEqual(['addTransaction']);
  expect(sheets()).toHaveLength(0);
  expect(await booked()).toMatchObject([{ merchant: 'Power', nativeAmount: -61.2, date: '2026-12-22', occurrenceDate: '2026-12-20', category: 'health' }]);
  expect(detailsOf(row())).toBe('monthly · next Jan 20, 2027');
  expect(await server.audit()).toEqual([]);
});

test('closing the form untouched posts nothing, and doesn’t ask', async () => {
  const { server, row } = await page({ name: 'Power', amount: null });
  await dom.click(button('Post Power for Dec 20', row()));
  await close();
  expect(asked()).toBe(false);
  expect(sheets()).toHaveLength(0);
  expect(server.writes).toEqual([]);
});

test('income that varies is booked as income', async () => {
  const { row, booked } = await page({ name: 'Bonus', type: 'income', amount: null });
  await dom.click(button('Post Bonus for Dec 20', row()));
  await dom.type(input(en.add.fields.amount), '300');
  await save();
  expect(await booked()).toMatchObject([{ kind: 'income', nativeAmount: 300, occurrenceDate: '2026-12-20' }]);
});

test('a transfer that varies moves the amount typed, from the item’s own account', async () => {
  const { server, row, booked } = await page({ name: 'Top up', type: 'transfer', amount: null, accountId: 'chk', fromAccountId: 'sav' });
  await dom.click(button('Post Top up for Dec 20', row()));
  expect(field(en.add.fields.from).textContent).toContain('Marcus Savings');
  expect(field(en.add.fields.to).textContent).toContain('Chase Checking');
  await dom.type(input(en.add.fields.sent), '40');
  await save();
  expect(server.writes).toEqual(['createTransfer']);
  expect((await booked()).map((x) => [x.account, x.nativeAmount, x.occurrenceDate]).sort()).toEqual([['chk', 40, '2026-12-20'], ['sav', -40, '2026-12-20']]);
  expect(detailsOf(row())).toBe('monthly · next Jan 20, 2027');
});

test('Change before posting: filled in as Post would book it, and what is changed is what is booked', async () => {
  const { server, row, booked } = await page({ name: 'Gym', amount: 45, category: 'health', description: 'Gym in town' });
  await pressMenuItem(dom, row(), 'Actions for Gym', 'Change before posting Dec 20');
  expect(server.writes).toEqual([]);
  expect(input(en.add.fields.amount).value).toBe('45.00');
  expect(field('Merchant').textContent).toContain('Gym in town');
  expect(input(en.add.fields.date).value.slice(0, 10)).toBe('2026-12-20');
  await dom.type(input(en.add.fields.amount), '39');
  await choose('Account', 'Amex');
  await save();
  expect(await booked()).toMatchObject([{ nativeAmount: -39, account: 'cc', occurrenceDate: '2026-12-20', merchant: 'Gym in town' }]);
  // The item itself is as it was.
  expect((await server.state()).scheduled[0]).toMatchObject({ amount: 45, accountId: 'chk' });
});

test('one posted in another tab while the form is open is refused, not booked twice', async () => {
  quiet();
  const { server, row, booked } = await page({ name: 'Power', amount: null });
  await dom.click(button('Post Power for Dec 20', row()));
  await dom.type(input(en.add.fields.amount), '61');
  await server.elsewhere('addTransaction', {
    ledgerId: 'personal', accountId: 'chk', merchant: 'Power', amount: -58, currency: 'USD', date: '2026-12-20', time: '08:00',
    sourceTemplateId: 'it', occurrenceDate: '2026-12-20',
  });
  await save();
  expect(alerts()).toContain('Not saved.');
  expect(sheets()).toHaveLength(1);
  expect((await booked()).map((x) => x.nativeAmount)).toEqual([-58]);
});

test('an answer that got lost: ✓ again finds out, and it is booked once', async () => {
  quiet();
  const { server, row, booked } = await page({ name: 'Power', amount: null });
  await dom.click(button('Post Power for Dec 20', row()));
  await dom.type(input(en.add.fields.amount), '61');
  server.breaks(() => 'lost');
  server.offline(true);
  await save();
  expect(alerts()).toBe(en.add.noAnswer);
  server.breaks(null);
  server.offline(false);
  await save();
  expect(sheets()).toHaveLength(0);
  expect((await booked()).map((x) => x.nativeAmount)).toEqual([-61]);
});

test('income split over accounts can only be posted as it is', async () => {
  const { server, row, booked } = await page({ name: 'Pay', type: 'income', amount: 100 });
  const menu = async () => {
    await dom.click(row().querySelector('[aria-label="Actions for Pay"]')!);
    return [...document.querySelectorAll('[role="menuitem"]')];
  };
  await server.elsewhere('addScheduledSplit', { templateId: 'it', accountId: 'chk', pct: 60 });
  await server.elsewhere('addScheduledSplit', { templateId: 'it', accountId: 'sav', pct: 40 });
  await React.act(async () => applyServerState(await server.state()));
  await dom.flush();
  const items = await menu();
  expect(items.map((i) => i.textContent)).toEqual(['Edit', 'Post Dec 20', 'Skip Dec 20', 'Delete']);
  await dom.click(items[1]);
  await settle();
  expect((await booked()).map((x) => [x.account, x.nativeAmount]).sort()).toEqual([['chk', 60], ['sav', 40]]);
});
