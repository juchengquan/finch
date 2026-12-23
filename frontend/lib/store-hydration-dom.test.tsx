// What StoreHydration says when a change that is already on screen isn't answered.

import { afterEach, expect, spyOn, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { toast } from 'sonner';
import { ReachNotice } from '@/components/reach-notice';
import { StoreHydration } from '@/components/store-hydration';
import { _resetHydratedForTests, useHydrated } from '@/components/use-hydrated';
import en from '@/shared/messages/en.json';
import { useFinanceStore } from '@/lib/store';
import { savesOnTheirWay, syncMutation } from '@/lib/store/hydrate';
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

/** A server whose answers the test gives, one by one: `opening` is the page's first save,
 *  `save` the person's, `state` a read. */
function byHand() {
  const waiting: Record<string, ((r: Response) => void)[]> = { opening: [], save: [], state: [] };
  const asked = { opening: 0, save: 0, state: 0, notice: 0 };
  dom.serve((path, init) => {
    const what = path === 'state' ? 'state' : path !== 'mutate' ? null : JSON.parse(String(init!.body)).action === 'generateDueScheduled' ? 'opening' : 'save';
    if (path === 'ledger-notice') asked.notice += 1;
    if (!what) return undefined;
    asked[what] += 1;
    return new Promise<Response>((resolve) => { waiting[what].push(resolve); });
  });
  const reply = async (what: 'opening' | 'save' | 'state', response: Response) => {
    const next = waiting[what].shift();
    if (!next) throw new Error(`nothing asked: ${what}`);
    await act(async () => { next(response); await Bun.sleep(5); });
  };
  /** The one asked last is answered first. */
  const last = (what: 'save', response: Response) => { waiting[what].unshift(waiting[what].pop()!); return reply(what, response); };
  return { asked, reply, last };
}
const having = (...names: string[]) => new Response(JSON.stringify({ tags: names.map((name) => ({ id: name, ledgerId: 'personal', name, color: null })) }), { status: 200 });
const busy = () => new Response(JSON.stringify({ error: { code: 'error.ledgerBusy', params: {}, message: 'busy' } }), { status: 503 });
// A save left unanswered would hold up the files that run after this one.
afterEach(() => { _setWaitsForTests(null); expect(savesOnTheirWay()).toBe(false); });
const alerts = () => document.querySelectorAll('[role="alert"]').length;
/** Add a tag as the pages do: shown at once, then sent. */
const add = (name: string) => act(async () => {
  useFinanceStore.setState((s) => ({ tags: [...s.tags, { id: name, ledgerId: 'personal', name, color: null }] }));
  void syncMutation('createTag', { name });
  await Bun.sleep(5);
});
/** The page is open, its first save unanswered, and the read beside it asked. */
async function opened(beside: ReactNode = null) {
  console.error = () => {};
  dom.setStore();
  const server = byHand();
  const spy = soon();
  try {
    await dom.render(<><StoreHydration />{beside}</>);
    await act(async () => { await Bun.sleep(30); });
  } finally {
    spy.mockRestore();
  }
  expect([server.asked.opening, server.asked.state]).toEqual([1, 1]);
  return server;
}

test('a late answer to the first save doesn’t take back what was saved since', async () => {
  const { asked, reply } = await opened();
  await reply('state', having('a'));
  await add('mine');
  await reply('save', having('a', 'mine'));
  await reply('opening', having('a'));
  expect([tags(), asked.state]).toEqual([['a', 'mine'], 2]);
  await reply('state', having('a', 'mine', 'due'));
  expect([tags(), asked.state, asked.notice]).toEqual([['a', 'mine', 'due'], 2, 1]);
});

test('nor what is still being saved, and it is read again once that is answered', async () => {
  const { asked, reply } = await opened();
  await reply('state', having('a'));
  await add('mine');
  await reply('opening', having('a'));
  expect(tags()).toEqual(['a', 'mine']);
  await reply('state', having('a', 'due'));
  expect(tags()).toEqual(['a', 'mine']);
  // Its answer is from before the first save was done.
  await reply('save', having('a', 'mine'));
  await reply('state', having('a', 'mine', 'due'));
  expect([tags(), asked.state]).toEqual([['a', 'mine', 'due'], 3]);
});

test('the same when nothing was read before', async () => {
  const { reply } = await opened();
  await add('mine');
  await reply('opening', having('a'));
  expect(tags()).toEqual(['mine']);
  await reply('save', having('a', 'mine'));
  expect(tags()).toEqual(['a', 'mine']);
});

test('the read beside it, answered after it, is asked again', async () => {
  const { asked, reply } = await opened();
  await reply('opening', having('newer'));
  await reply('state', having('older'));
  expect([tags(), asked.state]).toEqual([['newer'], 2]);
  await reply('state', having('newest'));
  expect([tags(), asked.notice]).toEqual([['newest'], 1]);
});

test('a ledger that was busy a moment ago puts no notice over a page that works', async () => {
  let server = await opened();
  await server.reply('opening', having('a'));
  await server.reply('state', busy());
  expect([alerts(), tags()]).toEqual([0, ['a']]);
  // The other way round: it is read again, which tells how it is now.
  server = await opened();
  await server.reply('state', having('a'));
  await server.reply('opening', busy());
  expect([alerts(), server.asked.state]).toEqual([0, 2]);
  await server.reply('state', busy());
  expect(alerts()).toBe(1);
});

test('any read that a save overtakes is asked again; after a refusal it doesn’t wait for other saves', async () => {
  const { asked, reply } = await opened();
  await reply('state', having('a'));
  await reply('opening', having('a'));
  await reply('state', having('a'));
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  await add('mine');
  await reply('save', having('a', 'mine'));
  await reply('state', having('a'));
  expect(tags()).toEqual(['a', 'mine']);
  await reply('state', having('a', 'mine'));
  const before = asked.state;
  await add('refused');
  await add('slow');
  await reply('save', new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400 }));
  await reply('state', having('a', 'mine'));
  expect([tags(), asked.state]).toEqual([['a', 'mine'], before + 1]);
  // Its answer can be from before that read, so it is read again.
  await reply('save', having('a', 'mine', 'slow'));
  await reply('state', having('a', 'mine', 'slow'));
  expect([tags(), savesOnTheirWay()]).toEqual([['a', 'mine', 'slow'], false]);
});

test('an answer that stalls halfway doesn’t stop the page from reading again', async () => {
  console.error = () => {};
  dom.setStore();
  _setWaitsForTests({ retryDelaysMs: [], readLimitMs: 30, askAgainMs: 60_000 });
  let stalls = false;
  dom.serve((path) => (path !== 'state' ? undefined
    : stalls ? new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"tags"')); } }), { status: 200 }) : having('fresh')));
  await dom.render(<><StoreHydration /><ReachNotice /></>);
  await dom.flush();
  const back = (ms: number) => act(async () => { window.dispatchEvent(new window.Event('focus')); await Bun.sleep(ms); });
  const bar = () => document.querySelectorAll('[data-slot="reach-notice"]').length;
  stalls = true;
  await back(80);
  expect(bar()).toBe(1);
  stalls = false;
  await back(10);
  expect([bar(), tags()]).toEqual([0, ['fresh']]);
});

/** The person's save hangs: after `readLimitMs` the page goes on without its answer. */
test('a save that never gets an answer doesn’t stop the page from refreshing', async () => {
  _setWaitsForTests({ readLimitMs: 60 });
  const { asked, reply } = await opened();
  await reply('state', having('a'));
  await add('mine');
  // At first what is on screen is kept, also over what was just read.
  await reply('opening', having('a'));
  await reply('state', having('a', 'due'));
  expect(tags()).toEqual(['a', 'mine']);
  // Then it is read again by itself, and the page follows the ledger.
  await act(async () => { await Bun.sleep(80); });
  await reply('state', having('a', 'due', 'elsewhere'));
  expect(tags()).toEqual(['a', 'due', 'elsewhere']);
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  await reply('state', having('a', 'due', 'elsewhere', 'later'));
  expect(tags()).toEqual(['a', 'due', 'elsewhere', 'later']);
  // An answer after all can be from long ago: it is read again instead.
  const before = asked.state;
  await reply('save', having('a', 'mine'));
  expect([tags(), asked.state]).toEqual([['a', 'due', 'elsewhere', 'later'], before + 1]);
  await reply('state', having('a', 'mine', 'due', 'elsewhere', 'later'));
  expect(tags()).toEqual(['a', 'mine', 'due', 'elsewhere', 'later']);
});

test('nor does its late answer take back a save made after it', async () => {
  const { asked, reply, last } = await opened();
  await reply('state', having('a'));
  await add('first');
  await add('second');
  await last('save', having('a', 'first', 'second'));
  const before = asked.state;
  await reply('save', having('a', 'first'));
  expect([tags(), asked.state]).toEqual([['a', 'first', 'second'], before + 1]);
  await reply('state', having('a', 'first', 'second'));
});

test('the page leaves its skeleton also when its first save and the person’s both hang', async () => {
  _resetHydratedForTests();
  const Page = () => <p id="page">{useHydrated() ? 'shown' : 'skeleton'}</p>;
  const { reply } = await opened(<Page />);
  await add('mine');
  // Nothing at all was answered yet.
  expect(document.querySelector('#page')!.textContent).toBe('shown');
  await reply('state', having('a'));
  await reply('save', having('a', 'mine'));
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
