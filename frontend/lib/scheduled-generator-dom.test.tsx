// What the Scheduled pages say about dates the generator leaves out, over the real
// write path: those before an item was covered, and those it had no exchange rate for.

import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import en from '@/shared/messages/en.json';
import { ScheduledFormProvider, useScheduledForm } from '@/components/scheduled-form-dialog';
import { useFinanceStore } from '@/lib/store';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import { detailsOf, setupDom } from './dom.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
afterEach(() => setSystemTime());
const past = en.scheduled.form.past;

async function server() {
  const s = await ledgerServer(dom);
  await s.exec('DELETE FROM scheduled_templates');
  return s;
}
const item = { ledgerId: 'personal', type: 'expense', amount: 50, frequency: 'monthly', dayOfMonth: 1, accountId: 'chk', startDate: '2026-01-01' };
const run = (s: Awaited<ReturnType<typeof server>>, today: string) => s.elsewhere('generateDueScheduled', { today });

async function open(id?: string) {
  const { default: Layout } = await import('@/app/(main)/scheduled/layout');
  const { default: Page } = id ? await import('@/app/(main)/scheduled/[id]/page') : await import('@/app/(main)/scheduled/page');
  return dom.render(<Layout><Page /></Layout>, { pathname: id ? `/scheduled/${id}` : '/scheduled', params: id ? { id } : {} });
}
const row = (el: ParentNode, name: string) =>
  [...el.querySelectorAll('[data-slot="scheduled-list"] [data-slot="money-row"]')].find((r) => r.querySelector('[data-slot="row-title"]')!.textContent === name)!;

test('a new auto-post item that began in the past does not read overdue, and books nothing old', async () => {
  const s = await server();
  await run(s, '2026-12-22');
  await s.load();
  const el = await open();
  useFinanceStore.getState().createScheduled({ ...item, name: 'Gym', autoPost: true });
  await dom.flush();
  await new Promise((resolve) => setTimeout(resolve, 50));
  await dom.flush();
  expect(s.writes).toEqual(['createScheduled', 'generateDueScheduled']);
  expect(detailsOf(row(el, 'Gym'))).toBe('monthly · next Jan 1, 2027');
  expect((await s.state()).transactions.filter((tx) => tx.sourceTemplateId)).toEqual([]);
});

test('dates left out for want of a rate stay named after later ones are booked, until they are posted or skipped', async () => {
  const s = await server();
  await s.exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('krw','personal','Seoul','cash','KRW',0,99,1,1,'x','x')",
  );
  await s.elsewhere('createScheduled', { ...item, id: 'seoul', name: 'Seoul rent', amount: 500000, accountId: 'krw', autoPost: true, startDate: '2026-08-01' });
  await run(s, '2026-11-20');
  await s.elsewhere('setExchangeRate', { date: '2026-11-25', currency: 'KRW', rate: 0.0007 });
  await run(s, '2026-12-22');
  await s.load();
  const el = await open();
  const note = () => el.querySelector('[data-slot="scheduled-refused"]')?.textContent ?? null;
  // December is booked, so the four before it have lapsed: the row says what is next.
  expect(detailsOf(row(el, 'Seoul rent'))).toBe('monthly · next Jan 1, 2027');
  expect(note()).toBe('Not added, no exchange rate when due: Seoul rent (Aug 1, Sep 1, Oct 1, +1). Post or skip them on their days in the calendar.');
  const { skipScheduledOccurrence, postScheduled } = useFinanceStore.getState();
  await skipScheduledOccurrence('seoul', '2026-08-01');
  await postScheduled('seoul', '2026-09-01');
  await dom.flush();
  expect(note()).toContain('Seoul rent (Oct 1, Nov 1).');

  const detail = await open('seoul');
  expect(detail.querySelector('[data-slot="column-detail"]')!.textContent).toContain('Not added, no exchange rate when due: Oct 1, Nov 1');
  await postScheduled('seoul', '2026-10-01');
  await postScheduled('seoul', '2026-11-01');
  await dom.flush();
  expect(detail.textContent).not.toContain('Not added');
});

test('the form says that earlier dates are not added, and by what a date due does', async () => {
  const edit = async (over: Partial<ScheduledTemplate>) => {
    const template = { ...item, id: 'x', name: 'Gym', account: 'Checking', autoPost: 0, nextRun: '', lastRun: '', ...over } as ScheduledTemplate;
    function Opener() {
      const { openEdit } = useScheduledForm();
      return <button type="button" onClick={() => openEdit(template)}>open</button>;
    }
    const page = await dom.render(<ScheduledFormProvider><Opener /></ScheduledFormProvider>, { pathname: '/scheduled' });
    await dom.click(page.querySelector('button')!);
    return document.querySelector('[data-slot="past-dates"]')?.textContent ?? null;
  };
  await (await server()).load();
  expect(await edit({ autoPost: 1 })).toBe(past.auto);
  expect(await edit({})).toBe(past.confirm);
  expect(await edit({ startDate: '2026-12-22' })).toBeNull();
  // Neither is ever added by itself.
  expect(await edit({ amount: null })).toBeNull();
  expect(await edit({ type: 'income', splits: [{ accountId: 'chk', account: '', pct: 100, abs: null, label: '' }] })).toBeNull();
  // One that is already there may well have been posted.
  expect(await edit({ frequency: 'once' })).toBeNull();
});

test('a new one-off on a day gone by is not added at all', async () => {
  const { PastDatesNote } = await import('@/components/past-dates-note');
  const text = async (startDate: string, isNew = true) =>
    (await dom.render(<PastDatesNote startDate={startDate} recurring={false} isNew={isNew} autoPost generates />, { pathname: '/scheduled' })).textContent;
  expect(await text('2026-12-21')).toBe(past.once);
  expect(await text('2026-12-21', false)).toBe('');
  expect(await text('2026-12-22')).toBe('');
});
