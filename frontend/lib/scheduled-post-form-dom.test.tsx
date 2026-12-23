// Posting one date of a scheduled item through the add form ("Change…", or Post on an
// item without an amount): it books what plain Post would, and says what it did.

import { expect, test } from 'bun:test';
import { toast } from 'sonner';
import en from '@/shared/messages/en.json';
import { useAddExpense } from '@/components/add-expense-dialog';
import { scheduledStart } from '@/lib/add-start';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { sheet, sheets, button, input, save } = formTester(dom);
const said = () => (toast.getHistory().at(-1) as { title?: string }).title;

function Change({ item, date }: { item: ScheduledTemplate; date: string }) {
  const { openAddExpense } = useAddExpense();
  return <button type="button" onClick={() => openAddExpense(scheduledStart(item, date, 'USD', '09:00'))}>open</button>;
}

/** The form for a date well after today. */
async function change(over: Record<string, unknown> = {}) {
  const server = await ledgerServer(dom);
  await server.elsewhere('createScheduled', {
    ledgerId: 'personal', name: 'Rent', type: 'expense', amount: 1500, frequency: 'monthly', dayOfMonth: 1, accountId: 'chk', startDate: '2099-01-01', ...over,
  });
  await server.load();
  const item = (await server.state()).scheduled.find((s) => s.name === 'Rent')!;
  const page = await dom.render(<Change item={item} date="2099-01-01" />);
  await dom.click(page.querySelector('button')!);
  const booked = async () => (await server.state()).transactions.filter((x) => x.date === '2099-01-01');
  return { server, booked };
}
const status = (name: string) => button(name, sheet()).getAttribute('aria-pressed') ?? button(name, sheet()).getAttribute('aria-checked');

test('a date still to come is posted, as plain Post does', async () => {
  const { server, booked } = await change();
  expect([status(en.txn.status.confirmed), status(en.txn.status.pending)]).toEqual(['true', 'false']);
  await save();
  expect(sheets()).toHaveLength(0);
  expect(await booked()).toMatchObject([{ merchant: 'Rent', nativeAmount: -1500, pending: false }]);
  expect(said()).toBe(en.scheduled.toasts.posted);
  expect(await server.audit()).toEqual([]);
});

test('an item without an amount too, once it has one', async () => {
  const { booked } = await change({ amount: null });
  await dom.type(input(en.add.fields.amount), '90');
  await save();
  expect(await booked()).toMatchObject([{ nativeAmount: -90, pending: false }]);
});

for (const [type, accounts] of [['expense', {}], ['transfer', { fromAccountId: 'chk', accountId: 'sav' }]] as const) {
  test(`${type}: made pending by hand, it says it waits to be confirmed`, async () => {
    const { booked } = await change({ type, ...accounts });
    await dom.click(button(en.txn.status.pending, sheet()));
    await save();
    const rows = await booked();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((x) => x.pending)).toBe(true);
    expect(said()).toBe(en.scheduled.toasts.postedPending);
  });
}
