// The scheduled form's Auto-post and until date, and the charges finch detects, over the
// real write path.

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { ScheduledFormProvider, useScheduledForm } from '@/components/scheduled-form-dialog';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { sheets, sheet, button, field, input, byId, asked, save, close, alerts, choose, missing } = formTester(dom);
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
afterEach(() => setSystemTime());
const t = en.scheduled.form;
type Server = Awaited<ReturnType<typeof ledgerServer>>;

function Buttons({ item }: { item?: ScheduledTemplate }) {
  const { openCreate, openEdit } = useScheduledForm();
  return <button type="button" onClick={() => (item ? openEdit(item) : openCreate())}>open</button>;
}
/** The form: new, or for the item `args` makes. */
async function form(args?: Record<string, unknown>, prepare?: (s: Server) => Promise<unknown>, stored?: (s: Server) => Promise<unknown>) {
  const server = await ledgerServer(dom);
  await server.exec('DELETE FROM scheduled_templates');
  await prepare?.(server);
  if (args) await server.elsewhere('createScheduled', { id: 'it', ledgerId: 'personal', name: 'Gym', type: 'expense', amount: 45, frequency: 'monthly', dayOfMonth: 15, accountId: 'chk', startDate: '2026-12-15', ...args });
  await stored?.(server);
  await server.load();
  const item = async () => (await server.state()).scheduled.at(-1)!;
  const page = await dom.render(<ScheduledFormProvider><Buttons item={args && await item()} /></ScheduledFormProvider>, { pathname: '/scheduled' });
  await dom.click(page.querySelector('button')!);
  const booked = async () => (await server.state()).transactions.filter((x) => x.sourceTemplateId);
  return { server, item, booked };
}
const autoPost = () => button(t.autoPost, sheet());
const off = (b: Element) => b.hasAttribute('data-disabled');
const on = () => autoPost().getAttribute('aria-checked') === 'true';

describe('Auto-post', () => {
  test('is on for a new item once it has an amount: due today, it is booked by the save', async () => {
    const { booked, server } = await form();
    expect([on(), off(autoPost())]).toEqual([false, true]);
    expect(sheet().textContent).toContain(t.autoPostOff.amount);
    await dom.type(byId('sch-name'), 'Gym');
    await dom.type(byId('sch-amount'), '45');
    expect([on(), off(autoPost())]).toEqual([true, false]);
    expect(sheet().textContent).toContain(t.autoPostOn);
    await choose('Account', 'Chase');
    await dom.type(byId('sch-day'), '22');
    await save();
    await dom.flush();
    await dom.flush();
    expect(await booked()).toMatchObject([{ merchant: 'Gym', nativeAmount: -45, date: '2026-12-22' }]);
    expect((await booked())[0].pending).toBeFalsy();
    expect(await server.audit()).toEqual([]);
  });

  test('switched off, the date waits to be confirmed', async () => {
    const { item, booked } = await form();
    await dom.type(byId('sch-name'), 'Gym');
    await dom.type(byId('sch-amount'), '45');
    await dom.click(autoPost());
    expect(sheet().textContent).toContain(t.autoPostConfirm);
    await choose('Account', 'Chase');
    await dom.type(byId('sch-day'), '22');
    await save();
    await dom.flush();
    await dom.flush();
    expect((await item()).autoPost).toBeFalsy();
    expect((await booked()).filter((x) => !x.pending)).toEqual([]);
  });

  test('without an amount it can’t be used and is saved off; the choice comes back with the amount', async () => {
    const { item } = await form({ autoPost: true });
    await dom.type(byId('sch-amount'), '');
    expect([on(), off(autoPost())]).toEqual([false, true]);
    await dom.type(byId('sch-amount'), '50');
    expect(on()).toBe(true);
    await dom.type(byId('sch-amount'), '');
    await save();
    expect(await item()).toMatchObject({ amount: null });
    expect((await item()).autoPost).toBeFalsy();
  });

  test('income split over accounts isn’t posted by itself, and says so', async () => {
    const { server } = await form();
    await server.elsewhere('createScheduled', { id: 'pay', ledgerId: 'personal', name: 'Pay', type: 'income', amount: 100, frequency: 'monthly', dayOfMonth: 1, accountId: 'chk', startDate: '2027-01-01', autoPost: true });
    await server.elsewhere('addScheduledSplit', { templateId: 'pay', accountId: 'sav', pct: 40 });
    await server.load();
    const pay = (await server.state()).scheduled.find((s) => s.id === 'pay')!;
    const page = await dom.render(<ScheduledFormProvider><Buttons item={pay} /></ScheduledFormProvider>, { pathname: '/scheduled' });
    await dom.click(page.querySelector('button')!);
    expect([on(), off(autoPost())]).toEqual([false, true]);
    expect(sheet().textContent).toContain(t.autoPostOff.splits);
  });

  test('0 is no amount, and a transfer to the same account is refused', async () => {
    const { server } = await form();
    await dom.click(button(t.types.transfer, sheet()));
    await dom.type(byId('sch-name'), 'Sweep');
    await dom.type(byId('sch-amount'), '0');
    await choose(t.fromAccount, 'Chase');
    await choose(t.toAccount, 'Chase');
    await save();
    expect(alerts()).toContain(en.scheduled.errors.amountInvalid);
    expect(alerts()).toContain(en.scheduled.errors.sameAccount);
    expect(server.writes).toEqual([]);
  });
});

describe('the until date', () => {
  test('one with a time from another app is shown, kept by another edit, and can be cleared', async () => {
    // Only in ledgers from before: the server takes a plain day now.
    const { item } = await form({}, undefined, (s) => s.exec("UPDATE scheduled_templates SET end_date = '2027-06-30T23:59'"));
    expect(input(t.untilDate).value).toBe('2027-06-30');
    await dom.type(byId('sch-description'), 'In town');
    await save();
    expect((await item()).endDate!.slice(0, 10)).toBe('2027-06-30');
    await dom.click(document.querySelector('button')!);
    await dom.click(button(t.clearUntilDate, sheet()));
    expect(document.activeElement === byId('sch-until')).toBe(true); // the button is gone
    await save();
    expect((await item()).endDate).toBeNull();
  });

  test('before the start it is refused; on the start day it isn’t', async () => {
    const { server, item } = await form({});
    await dom.type(input(t.untilDate), '2026-12-14');
    await save();
    expect(alerts()).toContain(en.scheduled.errors.endBeforeStart);
    expect(server.writes).toEqual([]);
    await dom.type(input(t.untilDate), '2026-12-15');
    await save();
    expect((await item()).endDate).toBe('2026-12-15');
  });

  test('a one-off has none', async () => {
    await form();
    await dom.click(button(t.recurring, sheet()));
    expect(missing(() => input(t.untilDate))).toBe(true);
  });
});

describe('Detected charges', () => {
  async function page() {
    const server = await ledgerServer(dom);
    await server.exec('DELETE FROM scheduled_templates');
    await server.exec('DELETE FROM entries');
    for (const date of ['2026-08-20', '2026-09-20', '2026-10-20', '2026-11-20']) {
      await server.elsewhere('addTransaction', { ledgerId: 'personal', accountId: 'cc', merchant: 'Streamly', categoryId: 'subs', amount: -12.5, currency: 'USD', date, time: '10:00' });
    }
    await server.load();
    const { default: Layout } = await import('@/app/(main)/scheduled/layout');
    const { default: Page } = await import('@/app/(main)/scheduled/page');
    const el = await dom.render(<Layout><Page /></Layout>, { pathname: '/scheduled' });
    const section = () => el.querySelector<HTMLElement>('[data-slot="detected-charges"]');
    return { server, el, section };
  }

  test('one that repeats is offered; the form is filled in, closes without a question, and once saved it leaves the list', async () => {
    const { server, section } = await page();
    expect(section()!.textContent).toContain(en.scheduled.list.detected);
    const row = () => section()!.querySelector<HTMLElement>('[data-slot="money-row"] button')!;
    expect(row().textContent).toContain('Streamly');
    expect(row().textContent).toContain('−$12.50');
    await dom.click(row());
    expect((byId('sch-name') as HTMLInputElement).value).toBe('Streamly');
    expect(Number((byId('sch-amount') as HTMLInputElement).value)).toBe(12.5);
    expect(field('Account').textContent).toContain('Amex Gold');
    expect(field('Category').textContent).toContain('Subscriptions');
    await close();
    expect(asked()).toBe(false);
    expect(sheets()).toHaveLength(0);
    expect(server.writes).toEqual([]);
    await dom.click(row());
    await save();
    await dom.flush();
    expect((await server.state()).scheduled).toMatchObject([{ name: 'Streamly', amount: 12.5, frequency: 'monthly', accountId: 'cc', category: 'subs' }]);
    expect(section() === null).toBe(true);
  });

  test('it can be folded, which is remembered', async () => {
    const { section } = await page();
    await dom.click(section()!.querySelector('h2 button')!);
    expect(section()!.querySelectorAll('[data-slot="money-row"]')).toHaveLength(0);
    expect(window.localStorage.getItem('finch.scheduled.closedGroups.personal')).toBe('["detected"]');
  });

  test('privacy mode hides what they cost', async () => {
    window.localStorage.setItem('finch.privacy', '1');
    const { section } = await page();
    expect(section()!.textContent).not.toMatch(/12\.5|\$\d/);
  });
});
