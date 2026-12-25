// The scheduled form on the real write path: creating, editing only what changed,
// clearing an optional field, and the errors it refuses with.

import { describe, expect, test } from 'bun:test';
import * as React from 'react';
import { ScheduledFormProvider, useScheduledForm } from '@/components/scheduled-form-dialog';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';
import type { ScheduledTemplate } from '@/shared/types/scheduled';

const dom = setupDom();
const { sheet, sheets, button, field, input, byId, asked, save, close, alerts } = formTester(dom);
const sheetsOpen = () => sheets().length;
const en = await import('@/shared/messages/en.json');
const t = en.scheduled.form;

function Opener() {
  const { openCreate, openEdit } = useScheduledForm();
  void openEdit;
  return <button type="button" onClick={() => openCreate()}>open</button>;
}

async function start(prepare?: (s: Awaited<ReturnType<typeof ledgerServer>>) => Promise<unknown>) {
  const server = await ledgerServer(dom);
  await prepare?.(server);
  await server.load();
  const page = await dom.render(<ScheduledFormProvider><Opener /></ScheduledFormProvider>, { pathname: '/scheduled' });
  await dom.click(page.querySelector('button')!);
  return server;
}

test('a new item: nothing without an account; with one picked it is created once', async () => {
  const server = await start();
  const before = (await server.state()).scheduled.length;
  await dom.type(byId('sch-name'), 'Rent');
  await dom.type(byId('sch-amount'), '1500');
  await save();
  await dom.flush();
  expect(server.writes).toEqual([]);
  expect(alerts()).toContain(en.scheduled.errors.accountRequired);
  expect(sheet().textContent).toContain(en.scheduled.errors.accountRequired);
  await dom.click(field(t.account));
  await dom.flush();
  await dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith('Chase Checking'))!);
  await save();
  await dom.flush();
  // Auto-post is on, so the generator runs after it.
  expect(server.writes.filter((w) => w !== 'generateDueScheduled')).toEqual(['createScheduled']);
  expect((await server.state()).scheduled.length).toBe(before + 1);
  const item = (await server.state()).scheduled.find((x) => x.name === 'Rent')!;
  expect(item).toMatchObject({ amount: 1500, accountId: 'chk', type: 'expense', autoPost: 1 });
});

test('a refused save keeps the form open with the reason, and a retry does not add twice', async () => {
  const server = await start();
  await dom.type(byId('sch-name'), 'Rent');
  await dom.type(byId('sch-amount'), '1500');
  await dom.click(field(t.account));
  await dom.flush();
  await dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith('Chase Checking'))!);
  server.breaks(() => 'refused');
  await save();
  expect(alerts()).toBe('Refused by the test');
  expect(sheet() !== undefined).toBe(true);
  server.breaks(() => 'lost');
  server.offline(true);
  await save();
  expect(alerts()).toBe(en.scheduled.noAnswer);
  server.breaks(null);
  server.offline(false);
  await save();
  await dom.flush();
  expect((await server.state()).scheduled.filter((x) => x.name === 'Rent')).toHaveLength(1);
});

test('an unanswered save, then a busy ledger: what was sent stays locked, for it may be in the ledger', async () => {
  const server = await start();
  await dom.type(byId('sch-name'), 'Rent');
  await dom.type(byId('sch-amount'), '1500');
  await dom.click(field(t.account));
  await dom.flush();
  await dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith('Chase Checking'))!);
  const locked = () => byId('sch-amount').closest('[inert]') !== null;
  expect(locked()).toBe(false);
  server.breaks(() => 'lost'); // saved, but the answer is lost
  server.offline(true);
  await save();
  expect([alerts(), locked()]).toEqual([en.scheduled.noAnswer, true]);
  // The busy ledger refused this try. That says nothing about the first.
  dom.serve(() => new Response(JSON.stringify({ error: { code: 'error.ledgerBusy', params: {}, message: 'busy' } }), { status: 503 }));
  await save();
  expect([alerts(), locked()]).toEqual([en.scheduled.noAnswer, true]);
  server.breaks(null);
  server.offline(false);
  server.connect();
  await save();
  await dom.flush();
  expect(sheetsOpen()).toBe(0);
  expect((await server.state()).scheduled.filter((x) => x.name === 'Rent').map((x) => x.amount)).toEqual([1500]);
});

test('editing: a cleared description is saved, and split shares can be changed and saved', async () => {
  const server = await start(async (s) => {
    await s.elsewhere('createScheduled', {
      ledgerId: 'personal', name: 'Gym', type: 'expense', amount: 45, frequency: 'monthly', dayOfMonth: 15,
      accountId: 'chk', startDate: '2026-01-15', description: 'Monthly gym',
    });
  });
  const item = (await server.state()).scheduled.find((x) => x.name === 'Gym')!;
  server.writes.length = 0;
  await dom.render(<ScheduledFormProvider><EditHost item={item} /></ScheduledFormProvider>, { pathname: '/scheduled' });
  await dom.click(document.querySelector('button')!);
  await dom.type(byId('sch-description'), '');
  await save();
  await dom.flush();
  expect(server.writes).toEqual(['updateScheduled']);
  expect((await server.state()).scheduled.find((x) => x.id === item.id)!.description).toBeFalsy();
});

test('splits: a changed share is saved against the server, and a changed share asks before closing', async () => {
  const server = await start(async (s) => {
    await s.elsewhere('createScheduled', {
      ledgerId: 'personal', name: 'Bonus', type: 'income', amount: 100, frequency: 'monthly', dayOfMonth: 1,
      accountId: 'chk', startDate: '2026-01-01',
    });
    const item = (await s.state()).scheduled.find((x) => x.name === 'Bonus')!;
    await s.elsewhere('addScheduledSplit', { templateId: item.id, accountId: 'chk', pct: 60 });
    await s.elsewhere('addScheduledSplit', { templateId: item.id, accountId: 'sav', pct: 40 });
  });
  const item = (await server.state()).scheduled.find((x) => x.name === 'Bonus')!;
  server.writes.length = 0;
  await dom.render(<ScheduledFormProvider><EditHost item={item} /></ScheduledFormProvider>, { pathname: '/scheduled' });
  await dom.click(document.querySelector('button')!);
  const share = document.querySelector('input[aria-label="Share for Chase Checking"]') as HTMLInputElement;
  await dom.type(share, '70');
  await close();
  expect(asked()).toBe(true);
  await dom.click(button('Keep editing'));
  await save();
  await dom.flush();
  expect(server.writes).toContain('removeScheduledSplit');
  expect(server.writes).toContain('addScheduledSplit');
  const after = (await server.state()).scheduled.find((x) => x.id === item.id)!;
  expect(after.splits?.map((sp) => sp.pct)).toEqual([70, 40]);
});

test('a new item asks about a description or an account even with no name', async () => {
  await start();
  await dom.type(byId('sch-description'), 'Note');
  await close();
  expect(asked()).toBe(true);
  await dom.click(button('Keep editing'));
  await dom.click(field(t.account));
  await dom.flush();
  await dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith('Chase Checking'))!);
  await close();
  expect(asked()).toBe(true);
});

test('opening New after an item with splits does not think it is changed', async () => {
  const server = await start(async (s) => {
    await s.elsewhere('createScheduled', { ledgerId: 'personal', name: 'Bonus', type: 'income', amount: 100, frequency: 'monthly', dayOfMonth: 1, accountId: 'chk', startDate: '2026-01-01' });
    const item = (await s.state()).scheduled.find((x) => x.name === 'Bonus')!;
    await s.elsewhere('addScheduledSplit', { templateId: item.id, accountId: 'chk', pct: 60 });
  });
  const item = (await server.state()).scheduled.find((x) => x.name === 'Bonus')!;
  await dom.render(<ScheduledFormProvider><EditHost item={item} /></ScheduledFormProvider>, { pathname: '/scheduled' });
  await dom.click(document.querySelector('button')!);
  await close();
  expect(asked()).toBe(false);
  // Now New from the same provider.
  await dom.render(<ScheduledFormProvider><Opener /></ScheduledFormProvider>, { pathname: '/scheduled' });
  await dom.click(document.querySelector('button')!);
  await close();
  expect(asked()).toBe(false);
  expect(sheetsOpen()).toBe(0);
});

test('number fields take digits only, and a value out of range is refused', async () => {
  const server = await start();
  await dom.type(byId('sch-name'), 'Rent');
  await dom.click(field(t.account));
  await dom.flush();
  await dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith('Chase Checking'))!);
  const day = byId('sch-day') as HTMLInputElement;
  await dom.type(day, '45');
  await save();
  expect(alerts()).toContain(en.scheduled.errors.dayOfMonth);
  expect(server.writes).toEqual([]);
  await dom.type(day, '12x');
  expect(day.value).toBe('12');
  await dom.type(byId('sch-repeat'), '12x');
  expect((byId('sch-repeat') as HTMLInputElement).value).toBe('12');
});

test('privacy mode hides the amount until pressed', async () => {
  localStorage.setItem('finch.privacy', '1');
  await start();
  expect(document.querySelector('#sch-amount') === null).toBe(true);
  await dom.click(field(t.amount));
  expect(document.querySelector('#sch-amount') !== null).toBe(true);
});

function EditHost({ item }: { item: ScheduledTemplate }) {
  const { openEdit } = useScheduledForm();
  return <button type="button" onClick={() => openEdit(item)}>edit</button>;
}

describe('what it refuses', () => {
  test('nothing without a name', async () => {
    const server = await start();
    await save();
    expect(server.writes).toEqual([]);
    // The toast says why; nothing closed.
    expect(sheet() !== undefined).toBe(true);
  });

  test('unsaved changes are asked about, and kept', async () => {
    await start();
    await dom.type(input(t.name), 'Half');
    await close();
    expect(asked()).toBe(true);
    await dom.click(button('Keep editing'));
    expect(input(t.name).value).toBe('Half');
  });
});


/** One provider, and a button that opens New again in it, as the page's + does. */
async function onePage(prepare?: (s: Awaited<ReturnType<typeof ledgerServer>>) => Promise<unknown>) {
  const server = await ledgerServer(dom);
  await prepare?.(server);
  await server.load();
  const page = await dom.render(<ScheduledFormProvider><Opener /></ScheduledFormProvider>, { pathname: '/scheduled' });
  const again = () => dom.click(page.querySelector('button')!);
  await again();
  return { server, again };
}

const fillAndSave = async (name: string) => {
  await dom.type(byId('sch-name'), name);
  await dom.click(field(t.account));
  await dom.flush();
  await dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith('Chase Checking'))!);
  await save();
  await dom.flush();
};

test('two new items in a row: the second is saved too', async () => {
  const { server, again } = await onePage();
  await fillAndSave('Rent');
  await again();
  await fillAndSave('Gym');
  const names = (await server.state()).scheduled.map((x) => x.name);
  expect([names.includes('Rent'), names.includes('Gym')]).toEqual([true, true]);
});

test('a refused edit says so, and does not claim it was updated', async () => {
  const server = await ledgerServer(dom);
  await server.load();
  await server.elsewhere('createScheduled', { ledgerId: 'personal', name: 'Gym', type: 'expense', amount: 45, frequency: 'monthly', dayOfMonth: 15, accountId: 'chk', startDate: '2026-01-15' });
  const item = (await server.state()).scheduled.find((x) => x.name === 'Gym')!;
  await dom.render(<ScheduledFormProvider><EditHost item={item} /></ScheduledFormProvider>, { pathname: '/scheduled' });
  await dom.click(document.querySelector('button')!);
  // Not the name: the old check could only tell the name apart.
  await dom.type(byId('sch-description'), 'New words');
  server.breaks(() => 'refused');
  await save();
  expect(alerts()).toBe('Refused by the test');
  expect(document.body.textContent).not.toContain(en.scheduled.toasts.updated);
  expect(sheet() !== undefined).toBe(true);
  expect((await server.state()).scheduled.find((x) => x.id === item.id)!.description).toBeFalsy();
});

test('privacy mode: revealing one amount does not reveal the next item', async () => {
  localStorage.setItem('finch.privacy', '1');
  const { again } = await onePage();
  await dom.click(field(t.amount));
  expect(document.querySelector('#sch-amount') !== null).toBe(true);
  await close();
  await again();
  expect(document.querySelector('#sch-amount') === null).toBe(true);
});

test('splits: one comma in a share is always the decimal sign, in a row and in a new share', async () => {
  const server = await start(async (s) => {
    await s.elsewhere('createScheduled', {
      ledgerId: 'personal', name: 'Bonus', type: 'income', amount: 100, frequency: 'monthly', dayOfMonth: 1,
      accountId: 'chk', startDate: '2026-01-01',
    });
    const item = (await s.state()).scheduled.find((x) => x.name === 'Bonus')!;
    await s.elsewhere('addScheduledSplit', { templateId: item.id, accountId: 'chk', pct: 60 });
  });
  const item = (await server.state()).scheduled.find((x) => x.name === 'Bonus')!;
  await dom.render(<ScheduledFormProvider><EditHost item={item} /></ScheduledFormProvider>, { pathname: '/scheduled' });
  await dom.click(document.querySelector('button')!);
  const share = (name: string) => document.querySelector(`input[aria-label="${name}"]`) as HTMLInputElement;
  await dom.type(share('Share for Chase Checking'), '33,333');
  expect(share('Share for Chase Checking').value).toBe('33,333');
  await dom.click(field(t.splitAccount));
  await dom.flush();
  await dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.startsWith('Marcus Savings'))!);
  await dom.type(share(t.splitPct), '66,667');
  await dom.click(document.querySelector(`button[aria-label="${t.splitAdd}"]`)!);
  await save();
  await dom.flush();
  const after = (await server.state()).scheduled.find((x) => x.id === item.id)!;
  expect(after.splits?.map((sp) => sp.pct)).toEqual([33.333, 66.667]);
});

test('split rows name their account, also when the accounts arrive after the form opened', async () => {
  const server = await ledgerServer(dom);
  await server.load();
  await server.elsewhere('createScheduled', { ledgerId: 'personal', name: 'Bonus', type: 'income', amount: 100, frequency: 'monthly', dayOfMonth: 1, accountId: 'chk', startDate: '2026-01-01' });
  const item = (await server.state()).scheduled.find((x) => x.name === 'Bonus')!;
  await server.elsewhere('addScheduledSplit', { templateId: item.id, accountId: 'sav', pct: 60 });
  await server.load();
  const withSplit = (await server.state()).scheduled.find((x) => x.id === item.id)!;
  // The split opens on a page whose accounts are not there yet (as before hydration).
  const accounts = (await server.state()).accounts;
  const { useFinanceStore } = await import('@/lib/store');
  const { transactions, ...rest } = await server.state();
  void transactions;
  await React.act(async () => { useFinanceStore.setState({ ...rest, accounts: [] } as never); });
  await dom.flush();
  await dom.render(<ScheduledFormProvider><EditHost item={withSplit} /></ScheduledFormProvider>, { pathname: '/scheduled' });
  await dom.click(document.querySelector('button')!);
  expect(sheet().textContent).toContain('sav');
  await React.act(async () => { useFinanceStore.setState({ accounts } as never); });
  await dom.flush();
  expect(sheet().textContent).toContain('Marcus Savings');
  expect(document.querySelector('input[aria-label="Share for Marcus Savings"]') !== null).toBe(true);
});
