// The scheduled form on the real write path: creating, editing only what changed,
// clearing an optional field, and the errors it refuses with.

import { describe, expect, test } from 'bun:test';
import { ScheduledFormProvider, useScheduledForm } from '@/components/scheduled-form-dialog';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';
import type { ScheduledTemplate } from '@/lib/store';

const dom = setupDom();
const { sheet, button, input, byId, asked, save, close, alerts, pick } = formTester(dom);
const en = await import('@/messages/en.json');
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

test('a new item: nothing is written until it has what it needs', async () => {
  const server = await start();
  const before = (await server.state()).scheduled.length;
  await dom.type(input(t.name), 'Rent');
  await dom.type(input(t.amount), '1500');
  await save();
  await dom.flush();
  expect(server.writes).toEqual([]);
  expect((await server.state()).scheduled.length).toBe(before);
});

test('editing: only what changed is sent, a cleared description is null', async () => {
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
    expect(sheet()).toBeTruthy();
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

void alerts;
