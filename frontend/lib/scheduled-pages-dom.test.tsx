// The Scheduled list, its calendar and the open item, drawn whole in their frame: what
// each shows, and what a press sends. The dates and the sums are tested in
// scheduled.test.ts, the frame in accounts-pages-dom.test.tsx. Elements are never given
// to `expect` themselves: printing one that differs takes minutes.

import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import * as React from 'react';
import { toast } from 'sonner';
import en from '@/shared/messages/en.json';
import { useFinanceStore } from '@/lib/store';
import { detailsOf, makeTx, pressMenuItem, setupDom } from './dom.fixtures';

const dom = setupDom();
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
afterEach(() => setSystemTime());

const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
const t = en.scheduled;

const item = (id: string, name: string, over: object = {}) => ({
  id, ledgerId: 'personal', name, description: null, type: 'expense', amount: 50, frequency: 'monthly', dayOfMonth: 10, accountId: 'chk',
  account: 'Checking', autoPost: 0, nextRun: '', lastRun: '', color: null, category: 'food', startDate: '2027-01-10', startTime: null,
  endDate: null, maxExecutions: null, installmentTotal: null, installmentPaid: 0, ...over,
});
const posted = (id: string, date: string, over: object = {}) =>
  makeTx({ id: `${id}-${date}`, date, sourceTemplateId: id, occurrenceDate: date, ...over });
const ledger = (id: string, name: string) => ({ id, name, base: 'USD', isDefault: id === 'personal' ? 1 : 0, color: null, tagline: null, accounts: 1, txns: 0 });

/** The section as Next draws it: the layout, with the page inside it. */
async function open(id?: string) {
  const { default: Layout } = await import('@/app/(main)/scheduled/layout');
  const { default: Page } = id ? await import('@/app/(main)/scheduled/[id]/page') : await import('@/app/(main)/scheduled/page');
  const el = await dom.render(<Layout><Page /></Layout>, { pathname: id ? `/scheduled/${id}` : '/scheduled', params: id ? { id } : {} });
  return {
    el,
    /** The list itself, and the calendar that takes its place on a phone. */
    list: el.querySelector('[data-slot="scheduled-list"]')!,
    phone: el.querySelector('section')!,
    detail: el.querySelector('[data-slot="column-detail"]')!,
  };
}
const row = (el: ParentNode, name: string) =>
  [...el.querySelectorAll('[data-slot="money-row"]')].find((r) => r.querySelector('[data-slot="row-title"]')!.textContent === name)!;
const names = (el: ParentNode) => [...el.querySelectorAll('[data-slot="row-title"]')].map((n) => n.textContent);
const button = (el: ParentNode, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === text)!;
const labelled = (el: ParentNode, label: string) => el.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const labels = (el: ParentNode) => [...el.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label'));
const day = (el: ParentNode, date: string) => el.querySelector<HTMLElement>(`[data-day="${date}"]`)!;
const figures = (el: ParentNode, date: string) => [...day(el, date).querySelectorAll('[data-slot="day-amount"]')].map((n) => n.textContent);
const headings = (el: ParentNode) => [...el.querySelectorAll('h2')].map((h) => h.textContent);
const sent = () => dom.calls.filter((c) => c.action) as { action: string; args: object }[];
/** Past the moment in which a second press is ignored. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 750)); });
const dialog = () => document.querySelector('[data-slot="form-sheet"], [data-slot="dialog-content"]');

test('Scheduled: the list goes by next due month, across the year end, with overdue marked and ended last', async () => {
  dom.setStore({
    scheduled: [
      item('rent', 'Rent', { startDate: '2027-01-01', dayOfMonth: 1, category: 'veg' }),
      item('old', 'Magazine', { startDate: '2026-11-03', dayOfMonth: 3, endDate: '2026-11-30' }),
      item('power', 'Power', { amount: null, startDate: '2026-12-18', dayOfMonth: 18 }),
      item('music', 'Music', { startDate: '2026-12-25', dayOfMonth: 25, autoPost: 1 }),
      item('phone', 'Phone', { startDate: '2026-12-10', installmentTotal: 12, installmentPaid: 3 }),
      item('trip', 'Trip', { ledgerId: 'travel' }),
    ],
    transactions: [posted('old', '2026-11-03'), posted('phone', '2026-12-10', { pending: true })],
  });
  const { list } = await open();
  expect(headings(list)).toEqual(['December 2026', 'January 2027', 'Ended']);
  expect(names(list)).toEqual(['Power', 'Music', 'Rent', 'Phone', 'Magazine']);
  expect(detailsOf(row(list, 'Power'))).toBe('monthly · overdue Dec 18');
  expect(row(list, 'Power').querySelector('.text-destructive')!.textContent).toBe('overdue Dec 18');
  expect(detailsOf(row(list, 'Rent'))).toBe('monthly · next Jan 1, 2027');
  expect(Boolean(row(list, 'Rent').querySelector('.text-destructive'))).toBe(false);
  expect(detailsOf(row(list, 'Magazine'))).toBe('monthly · ended Nov 30');
  expect(row(list, 'Music').textContent).toContain('Auto');
  // Posted and waiting: the row has moved on to January, and says one waits.
  expect(row(list, 'Phone').textContent).toStartWith('Phone, SpendingPending3/12');
});

test('Scheduled: the type gives the sign and the stripe, and no amount reads Variable', async () => {
  dom.setStore({
    scheduled: [
      item('a', 'Rent'), item('b', 'Salary', { type: 'income' }), item('c', 'Save', { type: 'transfer', accountId: 'sav', fromAccountId: 'chk' }),
      item('d', 'Power', { amount: null }),
    ],
  });
  const { list } = await open();
  const shown = (name: string) => [
    row(list, name).querySelector('[data-slot="row-amount"]')!.textContent,
    row(list, name).querySelector('[data-slot="kind-stripe"]')!.getAttribute('data-kind'),
  ];
  expect(['Rent', 'Salary', 'Save', 'Power'].map(shown)).toEqual([['−$50.00', 'expense'], ['$50.00', 'income'], ['$50.00', 'transfer'], ['Variable', 'expense']]);
  expect(Boolean(list.querySelector('[data-slot="row-amount"] .text-negative, [data-slot="row-amount"] .text-success'))).toBe(false);
});

test('Calendar: the money of each day and of the month, today marked, and a name that says it all', async () => {
  dom.setStore({
    accounts: [
      { id: 'chk', ledgerId: 'personal', name: 'Checking', currency: 'USD', isActive: true },
      { id: 'won', ledgerId: 'personal', name: 'Seoul', currency: 'KRW', isActive: true },
    ],
    scheduled: [
      item('class', 'Class', { frequency: 'weekly', weekDay: 1, startDate: '2026-12-07', amount: 25 }), // 7, 14, 21, 28
      item('pay', 'Pay', { type: 'income', amount: 4200.5, startDate: '2026-12-21', dayOfMonth: 21 }),
      item('save', 'Save', { type: 'transfer', startDate: '2026-12-30', dayOfMonth: 30, fromAccountId: 'chk' }),
      item('seoul', 'Seoul phone', { accountId: 'won', amount: 33000, startDate: '2026-12-30', dayOfMonth: 30 }),
    ],
    scheduledSkips: { class: ['2026-12-28'] },
    transactions: [posted('class', '2026-12-07'), posted('class', '2026-12-14', { pending: true })],
  });
  const { detail } = await open();
  expect(detail.querySelector('[data-slot="month-cash"]')!.textContent).toBe('Scheduled in+$4,200.50Scheduled out−$75.00');
  expect(['07', '14', '21', '28', '30'].map((d) => figures(detail, `2026-12-${d}`))).toEqual([['−25'], ['−25'], ['+4.2K+4,200.50', '−25'], [], []]);
  expect(detail.textContent).toContain('Not counted, no exchange rate: Seoul phone (KRW)');
  // Something without a figure leaves a dot; a skipped date leaves nothing.
  expect(['28', '30'].map((d) => Boolean(day(detail, `2026-12-${d}`).querySelector('[data-slot="day-other"]')))).toEqual([false, true]);
  expect(day(detail, '2026-12-21').getAttribute('aria-label')).toBe('Monday, December 21, 2026, 2 items, Scheduled in $4,200.50, Scheduled out $25.00');
  expect(day(detail, '2026-12-28').getAttribute('aria-label')).toBe('Monday, December 28, 2026, nothing scheduled, 1 skipped');
  expect([...detail.querySelectorAll('[aria-current="date"]')].map((d) => d.getAttribute('data-day'))).toEqual(['2026-12-22']);
  // The month's dates, by day, with the state of each.
  expect(headings(detail)).toEqual(['Mon, Dec 7', 'Mon, Dec 14', 'Mon, Dec 21', 'Mon, Dec 28', 'Wed, Dec 30']);
  expect([...detail.querySelectorAll('[data-slot="row-status"]')].map((s) => s.textContent)).toEqual(['Done', 'Pending', 'Overdue', 'Overdue', 'Skipped', 'Upcoming', 'Upcoming']);
});

test('Calendar: a hidden amount leaves its colour and its word, not its size', async () => {
  localStorage.setItem('finch.privacy', '1');
  dom.setStore({ scheduled: [item('a', 'Rent', { startDate: '2026-12-25', dayOfMonth: 25 })] });
  const { detail } = await open();
  expect(figures(detail, '2026-12-25')).toEqual([]);
  expect(day(detail, '2026-12-25').querySelectorAll('[data-slot="day-dot"]')).toHaveLength(1);
  expect(day(detail, '2026-12-25').getAttribute('aria-label')).toBe('Friday, December 25, 2026, 1 item, Scheduled out');
});

test('Calendar: days, months and Today; the place it was at outlives an open item', async () => {
  dom.setStore({ scheduled: [item('rent', 'Rent', { startDate: '2026-12-01', dayOfMonth: 1 })], transactions: [posted('rent', '2026-12-01')] });
  const { default: Layout } = await import('@/app/(main)/scheduled/layout');
  const { default: Page } = await import('@/app/(main)/scheduled/page');
  /** Opening an item takes the calendar's page away; the layout stays. */
  let show: (what: 'calendar' | 'item') => void = () => {};
  function Section() {
    const [what, setWhat] = React.useState<'calendar' | 'item'>('calendar');
    React.useEffect(() => { show = setWhat; }, []);
    return <Layout>{what === 'calendar' ? <Page /> : <p>item</p>}</Layout>;
  }
  const el = await dom.render(<Section />);
  const detail = el.querySelector('[data-slot="column-detail"]')!;
  const at = () => detail.querySelector('[data-day]')!.getAttribute('data-day')!.slice(0, 7);
  await dom.click(labelled(detail, en.monthCalendar.nextMonth));
  await dom.click(day(detail, '2027-01-01'));
  expect(headings(detail)).toEqual(['Fri, Jan 1']);
  await act(() => show('item'));
  expect(detail.textContent).toBe('item');
  await act(() => show('calendar'));
  expect(at()).toBe('2027-01');
  expect(day(detail, '2027-01-01').getAttribute('aria-pressed')).toBe('true');
  expect(headings(detail)).toEqual(['Fri, Jan 1']);
  await dom.click(button(detail, en.monthCalendar.wholeMonth));
  expect(Boolean(detail.querySelector('[data-day][aria-pressed="true"]'))).toBe(false);
  await dom.click(day(detail, '2027-01-02'));
  expect(detail.textContent).toContain(t.calendar.nothingOnDay);
  // Another month lets go of the day.
  await dom.click(labelled(detail, en.monthCalendar.prevMonth));
  await dom.click(labelled(detail, en.monthCalendar.prevMonth));
  expect(at()).toBe('2026-11');
  expect(detail.textContent).toContain(t.calendar.nothingInMonth);
  await dom.click(button(detail, en.monthCalendar.today));
  expect(day(detail, '2026-12-22').getAttribute('aria-pressed')).toBe('true');
});

test('Phone: a switch between the calendar and the list, on the calendar first', async () => {
  dom.setStore({ scheduled: [item('rent', 'Rent')] });
  const { phone, list } = await open();
  const shown = () => [Boolean(phone.querySelector('[data-slot="scheduled-calendar"]')), !list.className.split(' ').includes('hidden')];
  expect(button(phone, 'Calendar').getAttribute('aria-pressed')).toBe('true');
  expect(shown()).toEqual([true, false]);
  // Beside the calendar the list is always there.
  expect(list.className).toContain('columns:flex');
  await dom.click(button(phone, 'List'));
  expect(shown()).toEqual([false, true]);
});

test('Months, weekdays and dates follow the app’s language', async () => {
  localStorage.setItem('finch.locale', 'zh-CN');
  dom.setStore({ scheduled: [item('rent', 'Rent', { startDate: '2026-12-25', dayOfMonth: 25 })] });
  const { detail, list } = await open();
  expect(headings(list)).toEqual(['2026年12月']);
  expect(detailsOf(row(list, 'Rent'))).toBe('每月 · 下次 12月25日');
  expect(headings(detail)[0]).toMatch(/^12月25日 ?周五$/); // the space depends on the ICU version
  expect(detail.textContent).toContain('十二月');
  expect(detail.textContent).toContain('周日周一周二周三周四周五周六');
  for (const word of ['December', 'Dec', 'Fri', 'Sun']) expect(detail.textContent).not.toContain(word);
});

test('Post: today’s date at once and for that date, once however often it is pressed', async () => {
  dom.setStore({ scheduled: [item('rent', 'Rent', { startDate: '2026-12-22', dayOfMonth: 22 })] });
  const { list } = await open();
  // The server's answer moves the row to its next date, under the same button.
  const after = { scheduled: useFinanceStore.getState().scheduled, transactions: [posted('rent', '2026-12-22')] };
  dom.answer(after);
  const post = () => row(list, 'Rent').querySelector<HTMLElement>('[data-slot="row-hover-actions"] button:last-child')!;
  expect(post().getAttribute('aria-label')).toBe('Post Rent for Dec 22');
  await act(() => { post().click(); post().click(); });
  await dom.click(post());
  expect(post().getAttribute('aria-label')).toBe('Post Rent for Jan 22, 2027');
  await dom.click(post());
  expect(Boolean(dialog())).toBe(false);
  expect(sent()).toEqual([{ action: 'postScheduled', args: { templateId: 'rent', date: '2026-12-22', occurrenceDate: '2026-12-22', expectOpen: true } }]);
});

test('Post: a date still to come is asked about first; a refusal is not a success', async () => {
  dom.setStore({ scheduled: [item('rent', 'Rent', { startDate: '2026-12-25', dayOfMonth: 25, accountId: 'chk' })] });
  const { list } = await open();
  await dom.click(labelled(row(list, 'Rent'), 'Post Rent for Dec 25'));
  expect(dialog()!.textContent).toContain('Post Rent early?');
  expect(dialog()!.textContent).toContain('It is due on Dec 25. Posting it now changes the balance today: Checking −$50.00. The entry is dated Dec 25.');
  // The second half of a double press must not answer it.
  await dom.click(button(dialog()!, 'Post'));
  expect(sent()).toEqual([]);
  await settle();
  const success = spyOn(toast, 'success');
  dom.refuse('error.scheduled.skipped');
  await dom.click(button(dialog()!, 'Post'));
  expect(success).not.toHaveBeenCalled();
  success.mockRestore();
  expect(sent()).toMatchObject([{ action: 'postScheduled', args: { date: '2026-12-25', expectOpen: true } }]);
  expect(row(list, 'Rent').textContent).toContain('next Dec 25');
});

test('Post early: split income names what each account gets, a transfer both sides', async () => {
  const from = { startDate: '2026-12-25', dayOfMonth: 25 };
  dom.setStore({
    scheduled: [
      item('bonus', 'Bonus', { ...from, type: 'income', amount: 1000, splits: [{ accountId: 'chk', account: 'Checking', pct: 60, abs: null, label: '' }, { accountId: 'sav', account: 'Savings', pct: 30, abs: null, label: '' }] }),
      item('move', 'Move', { ...from, type: 'transfer', accountId: 'sav', fromAccountId: 'chk' }),
    ],
  });
  const { list, detail } = await open();
  expect(figures(detail, '2026-12-25')).toEqual(['+900']);
  await dom.click(labelled(list, 'Post Bonus for Dec 25'));
  expect(dialog()!.textContent).toContain('the balance today: Checking +$600.00, Savings +$300.00.');
  await dom.click(button(dialog()!, 'Cancel'));
  await dom.click(labelled(list, 'Post Move for Dec 25'));
  expect(dialog()!.textContent).toContain('the balance today: Checking −$50.00, Savings +$50.00.');
});

test('Unskip an old date: later ones are paid, so the row still says what is next, and no load books it', async () => {
  dom.setStore({
    scheduled: [item('class', 'Class', { startDate: '2026-10-10', autoPost: 1 })],
    scheduledSkips: { class: ['2026-10-10'] },
    transactions: [posted('class', '2026-11-10'), posted('class', '2026-12-10')],
  });
  const { list, detail } = await open('class');
  expect(detailsOf(row(list, 'Class'))).toBe('monthly · next Jan 10, 2027');
  await dom.click(labelled(detail, 'Unskip Class on Oct 10'));
  expect(detailsOf(row(list, 'Class'))).toBe('monthly · next Jan 10, 2027');
  expect(labels(detail)).not.toContain('Unskip Class on Oct 10');
});

test('Post and Skip are offered only where they can be done, each naming its date', async () => {
  const from = { startDate: '2026-12-22', dayOfMonth: 22 };
  dom.setStore({
    scheduled: [
      item('ok', 'Rent', from), item('varies', 'Power', { ...from, amount: null }),
      item('move', 'Top up', { ...from, type: 'transfer', amount: null, fromAccountId: 'sav' }),
      item('lost', 'Lost', { ...from, type: 'transfer' }),
      item('over', 'Over', { startDate: '2026-11-01', dayOfMonth: 1, endDate: '2026-11-30' }),
    ],
    transactions: [posted('over', '2026-11-01')],
  });
  const { list } = await open();
  const offered = (name: string) => labels(row(list, name)).slice(0, -1);
  expect(offered('Rent')).toEqual(['Skip Rent on Dec 22', 'Post Rent for Dec 22']);
  // Posting one whose amount varies asks for the amount.
  expect(offered('Power')).toEqual(['Skip Power on Dec 22', 'Post Power for Dec 22']);
  expect(offered('Top up')).toEqual(['Skip Top up on Dec 22', 'Post Top up for Dec 22']);
  expect(offered('Lost')).toEqual(['Skip Lost on Dec 22']);
  expect(offered('Over')).toEqual([]);

  const menu = async (name: string) => {
    await dom.click(labelled(row(list, name), `Actions for ${name}`));
    const items = [...document.querySelectorAll('[role="menuitem"]')];
    const text = items.map((i) => (i.getAttribute('aria-disabled') === 'true' ? `(${i.textContent})` : i.textContent));
    await dom.click(labelled(row(list, name), `Actions for ${name}`));
    return text;
  };
  expect(await menu('Rent')).toEqual(['Edit', 'Post Dec 22', 'Change before posting Dec 22', 'Skip Dec 22', 'Delete']);
  // The form it opens is where everything can be changed, so that isn't offered twice.
  expect(await menu('Top up')).toEqual(['Edit', `Post Dec 22${t.enterAmount}`, 'Skip Dec 22', 'Delete']);
  expect(await menu('Lost')).toEqual(['Edit', '(Post Dec 22This transfer is missing a source account)', 'Skip Dec 22', 'Delete']);
  expect(await menu('Over')).toEqual(['Edit', 'Delete']);
});

test('Skip moves the row on to its next date, once for a double press; Unskip brings it back', async () => {
  dom.setStore({ scheduled: [item('class', 'Class', { frequency: 'weekly', weekDay: 1, startDate: '2026-12-28' })] });
  const { list, detail } = await open();
  const skip = () => row(list, 'Class').querySelector<HTMLElement>('[data-slot="row-hover-actions"] button')!;
  await act(() => { skip().click(); skip().click(); });
  await dom.click(skip());
  expect(sent()).toEqual([{ action: 'skipScheduledOccurrence', args: { templateId: 'class', date: '2026-12-28' } }]);
  expect(detailsOf(row(list, 'Class'))).toBe('weekly · next Jan 4, 2027 · skipping Dec 28');

  // On the day itself: marked, struck through, no amount or dot, and only Unskip.
  const skipped = row(detail, 'Class');
  expect(detailsOf(skipped)).toBe('Skipped · weekly · Checking');
  expect(skipped.querySelector('.line-through')!.textContent).toBe('−$50.00');
  expect(Boolean(day(detail, '2026-12-28').querySelector('[data-slot]'))).toBe(false);
  expect(labels(skipped)).toEqual(['Unskip Class on Dec 28', 'Actions for Class']);
  await settle();
  await pressMenuItem(dom, row(detail, 'Class'), 'Actions for Class', 'Unskip Dec 28');
  expect(sent().at(-1)).toEqual({ action: 'unskipScheduledOccurrence', args: { templateId: 'class', date: '2026-12-28' } });
  expect(figures(detail, '2026-12-28')).toEqual(['−50']);
});

test('The second click of a double click does nothing to the item that moved up under it', async () => {
  dom.setStore({ scheduled: [item('a', 'First', { startDate: '2026-12-25', dayOfMonth: 25 }), item('b', 'Second', { startDate: '2026-12-26', dayOfMonth: 26 })] });
  const { list } = await open();
  const press = (el: Element, detail: number) => act(() => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail })); });
  await press(labelled(list, 'Skip First on Dec 25'), 1);
  await press(labelled(list, 'Skip Second on Dec 26'), 2);
  await press(row(list, 'Second').querySelector('a')!, 2);
  expect(sent()).toEqual([{ action: 'skipScheduledOccurrence', args: { templateId: 'a', date: '2026-12-25' } }]);
  // A press of its own does, straight away.
  await press(labelled(list, 'Skip Second on Dec 26'), 1);
  expect(sent()).toHaveLength(2);
});

test('A calendar row acts on its own date, and a posted one offers neither Post nor Skip', async () => {
  dom.setStore({
    scheduled: [item('class', 'Class', { frequency: 'weekly', weekDay: 2, startDate: '2026-12-15' })], // Tuesdays: 15, 22, 29
    transactions: [posted('class', '2026-12-15')],
  });
  const { detail } = await open();
  const rows = [...detail.querySelectorAll('[data-slot="money-row"]')];
  expect(rows.map((r) => labels(r).slice(0, -1))).toEqual([[], ['Skip Class on Dec 22', 'Post Class for Dec 22'], ['Skip Class on Dec 29', 'Post Class for Dec 29']]);
  await dom.click(labelled(rows[2], 'Skip Class on Dec 29'));
  expect(sent()).toEqual([{ action: 'skipScheduledOccurrence', args: { templateId: 'class', date: '2026-12-29' } }]);
});

test('The open item: its row is marked, what is next, each date with Skip or Unskip, and its facts', async () => {
  dom.setStore({
    scheduled: [
      item('phone', 'Phone', {
        startDate: '2026-10-31', dayOfMonth: 31, startTime: '09:00', installmentTotal: 12, installmentPaid: 1, description: 'The old one', autoPost: 1,
      }),
      item('rent', 'Rent'),
    ],
    scheduledSkips: { phone: ['2027-01-31'] },
    transactions: [posted('phone', '2026-10-31'), posted('phone', '2026-11-30', { pending: true })],
  });
  const { list, detail } = await open('phone');
  expect([...list.querySelectorAll('[aria-current="page"]')].map((a) => a.getAttribute('href'))).toEqual(['/scheduled/phone']);
  expect(detail.querySelector('header')!.textContent).toBe('Phonenext Dec 31');
  const text = detail.textContent!;
  expect(text).toContain('Waiting to be confirmed: Nov 30');
  expect(labels(detail)).toEqual([
    'Actions for Phone', 'Skip Phone on Dec 31', 'Change Phone before posting it for Dec 31', 'Post Phone for Dec 31',
    'Skip Phone on Dec 31', ...['Feb 28', 'Mar 31', 'Apr 30', 'May 31', 'Jun 30'].map((d) => `Skip Phone on ${d}, 2027`),
    'Unskip Phone on Jan 31, 2027',
  ]);
  for (const fact of ['Day of month31', 'StartsOct 31 · 09:00', 'Installments1 of 12 paid', 'When duePosted automatically', 'AccountChecking', 'CategoryGroceries', 'DescriptionThe old one']) {
    expect(text).toContain(fact);
  }
  await dom.click(labelled(detail, 'Unskip Phone on Jan 31, 2027'));
  expect(sent()).toEqual([{ action: 'unskipScheduledOccurrence', args: { templateId: 'phone', date: '2027-01-31' } }]);
});

test('Delete asks first, and closes the item; one that was never there says so', async () => {
  dom.setStore({ scheduled: [item('rent', 'Rent')] });
  const { detail } = await open('rent');
  await pressMenuItem(dom, detail, 'Actions for Rent', 'Delete');
  expect(sent()).toEqual([]);
  expect(dialog()!.textContent).toContain('Delete Rent?');
  await settle();
  await dom.click(button(dialog()!, 'Delete'));
  expect(sent()).toEqual([{ action: 'deleteScheduled', args: { id: 'rent' } }]);
  expect(dom.visits).toEqual(['/scheduled']);

  dom.setStore({ scheduled: [] });
  const gone = await open('rent');
  expect(gone.detail.textContent).toContain(t.detail.notFound);
  await dom.click(button(gone.detail, t.detail.back));
  expect(dom.visits.at(-1)).toBe('/scheduled');
});

test('An item of another ledger shows that ledger’s list beside it', async () => {
  dom.setStore({ ledgers: [ledger('personal', 'Personal'), ledger('travel', 'Travel')], scheduled: [item('rent', 'Rent'), item('hotel', 'Hotel', { ledgerId: 'travel' })] });
  const { list, detail } = await open('hotel');
  expect(names(list)).toEqual(['Hotel']);
  expect(detail.querySelector('h1')!.textContent).toBe('Hotel');
  expect(dom.visits).toEqual([]);
});

test('An empty page says how to add the first item, and Edit and New open the form', async () => {
  dom.setStore({ scheduled: [] });
  const empty = await open();
  expect(empty.phone.textContent).toContain(`Nothing scheduled in Personal yet${t.empty.description}`);
  await dom.click(button(empty.phone, t.newAria));
  expect(dialog()!.textContent).toContain(t.form.newTitle);

  dom.setStore({ scheduled: [], accounts: [] });
  expect((await open()).phone.textContent).toContain(t.empty.noAccount);

  dom.setStore({ scheduled: [item('rent', 'Rent')] });
  const { list } = await open();
  await pressMenuItem(dom, row(list, 'Rent'), 'Actions for Rent', 'Edit');
  expect(dialog()!.textContent).toContain(t.form.editTitle);
  expect(dialog()!.querySelector<HTMLInputElement>('input')!.value).toBe('Rent');
});
