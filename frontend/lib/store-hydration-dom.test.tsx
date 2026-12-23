// What StoreHydration says when a change that is already on screen isn't answered.

import { afterEach, expect, test } from 'bun:test';
import { toast } from 'sonner';
import { StoreHydration } from '@/components/store-hydration';
import en from '@/shared/messages/en.json';
import { useFinanceStore } from '@/lib/store';
import { setupDom } from './dom.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const consoleError = console.error;
afterEach(() => { console.error = consoleError; });

async function start() {
  console.error = () => {};
  const server = await ledgerServer(dom);
  await server.load();
  await dom.render(<StoreHydration />);
  const [{ id }] = useFinanceStore.getState().transactions;
  const remove = async () => {
    void useFinanceStore.getState().deleteTransaction(id);
    await dom.flush();
    const { title, description } = toast.getHistory().at(-1) as { title?: string; description?: string };
    return { title, description, gone: !useFinanceStore.getState().transactions.some((x) => x.id === id) };
  };
  return { server, remove };
}

test('the answer to a delete is lost: it may have been saved, and the list shows that it was', async () => {
  const { server, remove } = await start();
  server.breaks(() => 'lost');
  expect(await remove()).toEqual({ title: en.error.maybeSaved, description: en.error.checkFirst, gone: true });
});

test('refused by the server: it says it was not saved, and why', async () => {
  const { server, remove } = await start();
  server.breaks(() => 'refused');
  expect(await remove()).toEqual({ title: en.error.syncFailed, description: 'Refused by the test', gone: false });
});

test('a fault of the server or of a proxy can come after the save', async () => {
  const { remove } = await start();
  dom.serve((path) => (path === 'mutate' ? new Response(JSON.stringify({ error: { message: 'disk is full' } }), { status: 500 }) : undefined));
  expect(await remove()).toMatchObject({ title: en.error.maybeSaved, description: 'disk is full' });
});
