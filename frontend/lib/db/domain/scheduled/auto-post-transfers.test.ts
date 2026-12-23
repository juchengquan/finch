// Scheduled transfers that post themselves: one currency, two, none known, an account that
// was archived, and where a plan ends.

import { beforeEach, expect, test } from 'bun:test';
import { ledgerFile } from '../../ledger-file.fixtures';

const { act, refusal, sql, balance, state } = ledgerFile();

// The seed's own items would post on the first run too.
beforeEach(async () => { await sql('UPDATE scheduled_templates SET is_active = 0'); });

const item = (over: Record<string, unknown> = {}) => act('createScheduled', {
  id: 's', ledgerId: 'personal', name: 'To savings', type: 'transfer', amount: 100, accountId: 'sav', fromAccountId: 'chk',
  dayOfMonth: 10, startDate: '2026-07-10', autoPost: true, ...over,
});
const run = (today: string) => act('generateDueScheduled', { today, time: '09:00' }, { origin: 'ambient' });
const legs = () => sql(`SELECT e.date, e.status, p.account_id AS account, p.amount, p.amount_base AS base FROM entries e JOIN postings p ON p.entry_id = e.id
  WHERE e.source_template_id = 's' AND p.account_id IS NOT NULL ORDER BY e.date, p.sort_order`);
const dates = async () => [...new Set((await legs()).map((l) => l.date))];
const account = (currency: string) => act('createAccount', { id: 'far', ledgerId: 'personal', name: 'Far', type: 'savings', currency });

test('one currency: both balances move, once per date however often finch is opened', async () => {
  await item();
  const [chk, sav] = [await balance('chk'), await balance('sav')];
  await run('2026-08-15');
  await run('2026-08-15');
  await run('2026-08-20');
  expect(await legs()).toEqual(['2026-07-10', '2026-08-10'].flatMap((date) => [
    { date, status: 'confirmed', account: 'chk', amount: -100, base: -100 }, { date, status: 'confirmed', account: 'sav', amount: 100, base: 100 },
  ]));
  expect([await balance('chk'), await balance('sav')]).toEqual([chk - 200, sav + 200]);
});

test('without Auto-post it waits, and moves nothing', async () => {
  await item({ autoPost: false });
  const chk = await balance('chk');
  await run('2026-07-15');
  expect((await legs()).map((l) => l.status)).toEqual(['pending', 'pending']);
  expect(await balance('chk')).toBe(chk);
});

test('two currencies: each date at its own rate, to the receiving currency’s own precision', async () => {
  await account('JPY');
  await act('setExchangeRate', { date: '2026-07-10', currency: 'JPY', rate: 0.0064 });
  await act('setExchangeRate', { date: '2026-08-10', currency: 'JPY', rate: 0.007 });
  await item({ accountId: 'far', amount: 100 });
  await run('2026-08-15');
  // 100 / 0.0064 = 15,625 and 100 / 0.007 = 14,285.7 yen.
  expect((await legs()).filter((l) => l.account === 'far').map((l) => l.amount)).toEqual([15625, 14286]);
  expect(await balance('far')).toBe(29911);
});

test('no rate: that date is left out and written down, and can be posted once there is one', async () => {
  await account('KWD');
  await item({ accountId: 'far', endDate: '2026-08-31' });
  const chk = await balance('chk');
  await run('2026-08-15');
  expect(await legs()).toEqual([]);
  expect(await balance('chk')).toBe(chk);
  const refused = async () => (await state()).scheduled.find((t) => t.id === 's')!.refused;
  expect(await refused()).toEqual(['2026-07-10', '2026-08-10']);
  expect(await refusal('postScheduled', { templateId: 's', date: '2026-07-10', expectOpen: true })).toBe('error.fx.noRate');
  await act('setExchangeRate', { date: '2026-07-01', currency: 'KWD', rate: 3.25 });
  // The run doesn't go back for it; a person does.
  await run('2026-08-20');
  expect(await legs()).toEqual([]);
  await act('postScheduled', { templateId: 's', date: '2026-07-10', expectOpen: true });
  // 100 / 3.25 = 30.7692…, and a dinar has three decimals.
  expect(await balance('far')).toBe(30.769);
  await run('2026-08-21');
  expect(await refused()).toEqual(['2026-08-10']);
});

test('it stops with the plan, the until date, or the item', async () => {
  await item({ installmentTotal: 3 });
  await run('2026-12-15');
  expect(await dates()).toEqual(['2026-07-10', '2026-08-10', '2026-09-10']);
  await act('createScheduled', { id: 'u', ledgerId: 'personal', name: 'Until', type: 'transfer', amount: 5, accountId: 'sav', fromAccountId: 'chk', dayOfMonth: 16, startDate: '2026-12-16', endDate: '2027-01-16', autoPost: true });
  await run('2027-06-01');
  expect((await sql("SELECT date FROM entries WHERE source_template_id = 'u' ORDER BY date")).map((r) => r.date)).toEqual(['2026-12-16', '2027-01-16']);
  expect(await dates()).toHaveLength(3);
});

test('a skipped date is not posted and spends no payment of the plan', async () => {
  await item({ installmentTotal: 2 });
  await act('skipScheduledOccurrence', { templateId: 's', date: '2026-08-10' });
  await run('2026-12-15');
  expect(await dates()).toEqual(['2026-07-10', '2026-09-10']);
});

test('archiving an account doesn’t stop its item, as in the native engine: the money still moves', async () => {
  await item();
  await act('archiveAccount', { id: 'sav' });
  const chk = await balance('chk');
  await run('2026-07-15');
  expect(await dates()).toEqual(['2026-07-10']);
  expect(await balance('chk')).toBe(chk - 100);
});
