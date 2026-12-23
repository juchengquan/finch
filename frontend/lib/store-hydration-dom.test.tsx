// What StoreHydration says when a change that is already on screen isn't answered.

import { afterEach, expect, spyOn, test } from 'bun:test';
import { act } from 'react';
import { toast } from 'sonner';
import { ReachNotice } from '@/components/reach-notice';
import { StoreHydration } from '@/components/store-hydration';
import en from '@/shared/messages/en.json';
import { useFinanceStore } from '@/lib/store';
import { _setWaitsForTests, useReach } from './reach';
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

test('what was said about the ledger makes room for the bar while the server can’t be reached', async () => {
  console.error = () => {};
  dom.setStore();
  dom.serve(() => new Response(JSON.stringify({ error: { code: 'error.ledgerRefused.unreadable', params: {}, message: 'x' } }), { status: 409 }));
  await dom.render(<StoreHydration />, { pathname: '/settings/backups' });
  await dom.flush();
  const notices = () => document.querySelectorAll('[role="alert"]').length;
  try {
    expect(notices()).toBe(1);
    await act(async () => useReach.getState().lost());
    expect(notices()).toBe(0);
    await act(async () => useReach.getState().back());
    expect(notices()).toBe(1);
  } finally {
    _setWaitsForTests(null);
  }
});

/** The page waits 8 s for its first load, a save, before a read starts beside it: here 10 ms. */
function soon() {
  const wait = globalThis.setTimeout;
  return spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => wait(fn, ms === 8000 ? 10 : ms)) as typeof setTimeout);
}
const tagged = (name: string) => new Response(JSON.stringify({ tags: [{ id: name, ledgerId: 'personal', name, color: null }] }), { status: 200 });
const tags = () => useFinanceStore.getState().tags.map((tag) => tag.name);

test('the server goes away and comes back: the page loads the ledger again by itself, and the bar goes', async () => {
  console.error = () => {};
  dom.setStore();
  _setWaitsForTests({ retryDelaysMs: [5], askAgainMs: 30 });
  let answers = false;
  dom.serve((path) => {
    if (!answers) throw new TypeError('Failed to fetch');
    return path === 'state' ? tagged('fresh') : undefined;
  });
  const bar = () => document.querySelectorAll('[data-slot="reach-notice"]').length;
  try {
    await dom.render(<><StoreHydration /><ReachNotice /></>);
    await act(async () => { await Bun.sleep(60); });
    expect([bar(), tags()]).toEqual([1, []]);
    answers = true;
    await act(async () => { await Bun.sleep(100); });
    expect([bar(), tags()]).toEqual([0, ['fresh']]);
  } finally {
    _setWaitsForTests(null);
  }
});

// The read is answered from before the save, whichever of the two arrives first.
test.each(['read', 'save'])('a read beside the first save leaves nothing older on screen: the %s is answered first', async (first) => {
  dom.setStore();
  const answer: Record<string, (r: Response) => void> = {};
  dom.serve((path) => (path === 'mutate' || path === 'state' ? new Promise<Response>((resolve) => { answer[path] = resolve; }) : undefined));
  const spy = soon();
  try {
    await dom.render(<StoreHydration />);
    await act(async () => { await Bun.sleep(30); });
    const read = () => act(async () => { answer.state(tagged('older')); await Bun.sleep(5); });
    const save = () => act(async () => { answer.mutate(tagged('newer')); await Bun.sleep(5); });
    if (first === 'read') {
      await read();
      expect(tags()).toEqual(['older']);
      await save();
    } else {
      await save();
      await read();
    }
    expect(tags()).toEqual(['newer']);
  } finally {
    spy.mockRestore();
  }
});

test('the server hangs while the page opens: reads go on beside the first save, and the bar shows', async () => {
  console.error = () => {};
  dom.setStore();
  _setWaitsForTests({ retryDelaysMs: [], readLimitMs: 20 });
  const asked: string[] = [];
  let saveDropped = false;
  dom.serve((path, init) => new Promise((_resolve, reject) => {
    asked.push(path);
    init?.signal?.addEventListener('abort', () => { saveDropped ||= path === 'mutate'; reject(new DOMException('aborted', 'AbortError')); });
  }));
  const spy = soon();
  try {
    await dom.render(<StoreHydration />);
    await act(async () => { await Bun.sleep(100); });
    // The providers around it read too.
    expect(asked.filter((path) => path === 'mutate' || path === 'state')).toEqual(['mutate', 'state']);
    expect([saveDropped, useReach.getState().away]).toEqual([false, true]);
  } finally {
    spy.mockRestore();
    _setWaitsForTests(null);
  }
});
