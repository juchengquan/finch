// What StoreHydration says when a change that is already on screen isn't answered.

import { afterEach, expect, spyOn, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { toast } from 'sonner';
import { ReachNotice } from '@/components/reach-notice';
import { Toaster } from '@/components/ui/sonner';
import { StoreHydration } from '@/components/store-hydration';
import { _resetHydratedForTests, useHydrated } from '@/components/use-hydrated';
import en from '@/shared/messages/en.json';
import { SAVE_HEADER, SAVES_HEADER } from '@/shared/saves';
import { STATE_STAMP_HEADER } from '@/shared/state-stamp';
import { useFinanceStore } from '@/lib/store';
import { SYNC_FAILED_EVENT, applyServerState, ownSave, savesOnTheirWay, syncMutation, trySync } from '@/lib/store/hydrate';
import { callApi } from './api-client';
import { _setWaitsForTests, useReach } from './reach';
import { ForeignAnswer } from './answer.fixtures';
import { setupDom } from './dom.fixtures';
import { ledgerServer, outdatedAnswer } from './ledger-server.fixtures';
import { useOutdated } from './outdated';

const dom = setupDom();
const consoleError = console.error;
afterEach(() => { console.error = consoleError; });

async function start() {
  console.error = () => {};
  const server = await ledgerServer(dom);
  await server.load();
  await dom.render(<StoreHydration />);
  for (const { id } of toast.getToasts()) toast.dismiss(id);
  const [{ id }] = useFinanceStore.getState().transactions;
  const remove = async () => {
    void useFinanceStore.getState().deleteTransaction(id);
    await dom.flush();
    const { title, description } = toast.getToasts().at(-1) as { title?: string; description?: string };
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

test('a fault of finch’s can come after the save, and says what it was', async () => {
  const { remove } = await start();
  dom.serve((path) => (path === 'mutate' ? new Response(JSON.stringify({ error: { message: 'disk is full' } }), { status: 500 }) : undefined));
  expect(await remove()).toMatchObject({ title: en.error.maybeSaved, description: 'disk is full' });
});

test('an answer to a save that isn’t finch’s says nothing about it: check, and it is sent once', async () => {
  for (const status of [200, 404, 502, 504]) {
    const { server, remove } = await start();
    let sent = 0;
    dom.serve((path) => (path === 'mutate' ? (sent += 1, new ForeignAnswer('Bad Gateway', { status })) : undefined));
    expect(await remove()).toMatchObject({ title: en.error.maybeSaved, description: en.error.checkFirst });
    await dom.flush();
    // The page's own first save, and the person's.
    expect([sent, server.writes]).toEqual([1, ['generateDueScheduled']]);
  }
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

let servers = 0;
/** The last server made, to settle its leftovers. */
let current: { settleAll: () => Promise<void> } | null = null;

type Asked = 'opening' | 'save' | 'upload' | 'state';
/** A server whose answers the test gives: it handles a request when the test says so
 *  (giving it the next stamp), and the answer reaches the page when the test says that too.
 *  A state it answers with lists the saves it has handled (shared/saves.ts), unless it is `older`.
 *  `opening` is the page's first save, `save` the person's, `upload` a receipt, `state` a read. */
function byHand({ older = false } = {}) {
  const instance = `test-${++servers}`;
  let numbered = 0;
  const done: string[] = [];
  const pending: Record<Asked, { next: (r: Response) => void; lost: (err: Error) => void; id: string | null }[]> = { opening: [], save: [], upload: [], state: [] };
  /** Handled, and the answer not given yet. */
  const untold = new Set<(r: Response) => void>();
  const asked = { opening: 0, save: 0, upload: 0, state: 0, notice: 0 };
  dom.serve((path, init) => {
    const what = path === 'state' ? 'state' : path === 'attachments' ? 'upload' : path !== 'mutate' ? null : JSON.parse(String(init!.body)).action === 'generateDueScheduled' ? 'opening' : 'save';
    if (path === 'ledger-notice') asked.notice += 1;
    if (!what) return undefined;
    asked[what] += 1;
    return new Promise<Response>((next, lost) => { pending[what].push({ next, lost, id: new Headers(init?.headers).get(SAVE_HEADER) }); });
  });
  /** Handle the next request of `what`: it gets the next number. Returns what delivers its answer. */
  const handle = async (what: Asked, response: Response) => {
    const request = pending[what].shift();
    if (!request) throw new Error(`nothing asked: ${what}`);
    const { next, id } = request;
    const n = ++numbered;
    if (response.ok && id) done.push(id);
    const saves: Record<string, string> = older ? {} : { [SAVES_HEADER]: done.join(',') || 'none' };
    const stamped = response.ok
      ? new Response(await response.text(), { status: response.status, headers: { ...Object.fromEntries(response.headers), [STATE_STAMP_HEADER]: `${instance}:${n}`, ...saves } })
      : response;
    untold.add(next);
    return async () => { untold.delete(next); await act(async () => { next(stamped); await Bun.sleep(5); }); };
  };
  const reply = async (what: Asked, response: Response) => { await (await handle(what, response))(); };
  /** Answers whatever is left, refused: no save outlives the test that sent it. Also one that was
   *  handled and never answered, as when the test failed in between: the files after this one
   *  would fail with it. */
  const settleAll = async () => {
    const left = [...untold, ...(['save', 'upload', 'state', 'opening'] as const).flatMap((what) => pending[what].splice(0).map(({ next }) => next))];
    untold.clear();
    for (const next of left) await act(async () => { next(new Response(JSON.stringify({ error: { message: 'the test is over' } }), { status: 400 })); });
    await act(async () => { await Bun.sleep(10); });
  };
  /** The connection of the next request of `what` is lost */
  const lose = (what: Asked) => act(async () => { pending[what].shift()!.lost(new TypeError('Failed to fetch')); await Bun.sleep(5); });
  /** The ledger is replaced: no save from before is in it. */
  const replaced = () => { done.length = 0; };
  current = { settleAll };
  return { asked, handle, reply, lose, replaced };
}
const having = (...names: string[]) => new Response(JSON.stringify({ tags: names.map((name) => ({ id: name, ledgerId: 'personal', name, color: null })) }), { status: 200 });
const busy = () => new Response(JSON.stringify({ error: { code: 'error.ledgerBusy', params: {}, message: 'busy' } }), { status: 503 });
// A save left unanswered would hold up the files that run after this one.
afterEach(async () => {
  await current?.settleAll();
  current = null;
  _setWaitsForTests(null);
  expect(savesOnTheirWay()).toBe(false);
});
const alerts = () => document.querySelectorAll('[role="alert"]').length;
/** Add a tag as the pages do: shown at once, then sent. */
const add = (name: string) => act(async () => {
  useFinanceStore.setState((s) => ({ tags: [...s.tags, { id: name, ledgerId: 'personal', name, color: null }] }));
  void syncMutation('createTag', { name });
  await Bun.sleep(5);
});
/** The page is open, its first save unanswered, and the read beside it asked. */
async function opened(beside: ReactNode = null, how?: Parameters<typeof byHand>[0]) {
  console.error = () => {};
  dom.setStore();
  const server = byHand(how);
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
  const { asked, handle } = await opened();
  const opening = await handle('opening', having('a')); // 1
  const read = await handle('state', having('a')); // 2
  await read();
  await add('mine');
  const save = await handle('save', having('a', 'mine')); // 3
  await save();
  await opening(); // answered late: older than the screen
  expect([tags(), asked.state]).toEqual([['a', 'mine'], 1]);
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  const newer = await handle('state', having('a', 'mine', 'due')); // 4
  await newer();
  expect([tags(), asked.state, asked.notice]).toEqual([['a', 'mine', 'due'], 2, 1]);
});

test('an answer handled before a read, and answered after it, is dropped and nothing is asked', async () => {
  const { asked, handle } = await opened();
  const opening = await handle('opening', having('a')); // 1
  await opening();
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  const read = await handle('state', having('a')); // 2: handled before the save
  await add('mine');
  const save = await handle('save', having('a', 'mine')); // 3
  await save();
  await read();
  expect([tags(), asked.state]).toEqual([['a', 'mine'], 2]);
});

test('nothing read before: while the save is unanswered the opening answer leaves the row as typed', async () => {
  const server = await opened();
  await add('mine');
  const opening = await server.handle('opening', having('a')); // 1
  await opening();
  await act(async () => { await Bun.sleep(10); });
  expect([tags(), server.asked.state]).toEqual([['mine'], 2]);
  // The read goes on beside the save; once the save is answered the screen follows it.
  const read1 = await server.handle('state', having('a')); // 2
  const read2 = await server.handle('state', having('a')); // 3
  const save = await server.handle('save', having('a', 'mine')); // 4
  await save();
  await read1();
  await read2();
  expect(tags()).toEqual(['a', 'mine']);
});

test('a ledger that was busy a moment ago puts no notice over a page that works', async () => {
  let server = await opened();
  const opening = await server.handle('opening', having('a')); // 1
  const read = await server.handle('state', busy()); // the read asked before the opening answered
  await opening();
  await read(); // its busy is older than what the opening answer put on screen
  expect([alerts(), tags()]).toEqual([0, ['a']]);
  // The other way round: the opening save is refused as busy, and it reads again.
  server = await opened();
  await server.reply('state', having('a')); // 1, applied
  await server.reply('opening', busy()); // refused; the read below says how it is now
  await act(async () => { await Bun.sleep(20); });
  expect([alerts(), server.asked.state]).toEqual([0, 2]);
  await server.reply('state', busy());
  expect(alerts()).toBe(1);
});

test('an answer handled before a save and answered after it is not shown', async () => {
  const server = await opened();
  const opening = await server.handle('opening', having('a')); // 1
  await opening();
  const first = await server.handle('state', having('a')); // 2
  await first();
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  const read = await server.handle('state', having('a')); // 3: handled before the save
  await add('mine');
  const save = await server.handle('save', having('a', 'mine')); // 4
  await save();
  await read();
  expect(tags()).toEqual(['a', 'mine']);
});

test('a save answered after another it was sent before, or handled after it, keeps the later state', async () => {
  const server = await opened();
  const opening = await server.handle('opening', having('a')); // 1
  await opening();
  const first = await server.handle('state', having('a')); // 2
  await first();
  await add('first');
  await add('second');
  // Handled the order they were sent: the second is the later state and answers first.
  const one = await server.handle('save', having('a', 'first')); // 3
  const two = await server.handle('save', having('a', 'first', 'second')); // 4
  await two();
  await one();
  expect(tags()).toEqual(['a', 'first', 'second']);

  const second = await opened();
  const op2 = await second.handle('opening', having('a')); // 1
  await op2();
  const read2 = await second.handle('state', having('a')); // 2
  await read2();
  await add('first');
  await add('second');
  // Handled the other way round: the second was sent after, handled first; the first is
  // handled after it and answers after it, with everything.
  const b1 = await second.handle('save', having('a', 'second')); // 3
  const b2 = await second.handle('save', having('a', 'second', 'first')); // 4
  await b1();
  await b2();
  expect(tags()).toEqual(['a', 'second', 'first']);
});

test('after a refused save, its read is not held back by one still on its way', async () => {
  const server = await opened();
  const opening = await server.handle('opening', having('a')); // 1
  await opening();
  const first = await server.handle('state', having('a')); // 2
  await first();
  await add('refused');
  await add('slow');
  const refused = await server.handle('save', new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400 })); // no state
  await refused();
  await act(async () => { await Bun.sleep(10); });
  // The refused change goes, with the read the failure asked for, while 'slow' waits.
  const read = await server.handle('state', having('a')); // 3
  await read();
  expect(tags()).toEqual(['a']);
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
test('a save that never gets an answer doesn’t stop the page from refreshing; answered late, it changes nothing', async () => {
  _setWaitsForTests({ readLimitMs: 400 });
  const server = await opened();
  const opening = await server.handle('opening', having('a')); // 1
  await opening();
  const first = await server.handle('state', having('a')); // 2
  await first();
  await add('mine');
  const save = await server.handle('save', having('a', 'mine')); // 3: handled before the reads, answered later
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  const held = await server.handle('state', having('a', 'due')); // 4
  await held(); // held: the save is still within the 15 s
  expect(tags()).toEqual(['a', 'mine']);
  // After the 15 s (here 400 ms) it reads again, and that goes through: the page follows the ledger.
  await until(() => server.asked.state === 3);
  const later = await server.handle('state', having('a', 'due', 'elsewhere')); // 5
  await later();
  await until(() => tags().length === 3); // however long the page takes over it
  expect(tags()).toEqual(['a', 'due', 'elsewhere']);
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  const newest = await server.handle('state', having('a', 'due', 'elsewhere', 'later')); // 6
  await newest();
  expect(tags()).toEqual(['a', 'due', 'elsewhere', 'later']);
  // Answered after all, but handled before those reads: older, and changes nothing.
  await save();
  expect(tags()).toEqual(['a', 'due', 'elsewhere', 'later']);
});

test('a save handled after the 15 s, and answered later, brings its change back', async () => {
  _setWaitsForTests({ readLimitMs: 60 });
  const server = await opened();
  const opening = await server.handle('opening', having('a')); // 1
  await opening();
  const first = await server.handle('state', having('a')); // 2
  await first();
  await add('mine');
  await act(async () => { await Bun.sleep(80); }); // silent past the limit
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  const read = await server.handle('state', having('a', 'due')); // 3: read goes through without the save
  await read();
  expect(tags()).toEqual(['a', 'due']);
  // Handled only now: its number is later than that read's, so its change comes back.
  const save = await server.handle('save', having('a', 'mine', 'due')); // 4
  await save();
  expect(tags()).toEqual(['a', 'mine', 'due']);
});

/** A page as they all are: placeholders until there is a ledger. */
const Page = () => <p id="page">{useHydrated() ? 'shown' : 'skeleton'}</p>;
const page = () => document.querySelector('#page')!.textContent;
const bars = () => document.querySelectorAll('[data-slot="reach-notice"]').length;
/** The line that says why it takes so long: finch answers, but can't open the ledger. */
const lines = () => document.querySelectorAll('[data-slot="opening-notice"]').length;
/** Opens a page of a tab that has had no ledger yet. */
async function firstPage() {
  console.error = () => {};
  dom.setStore();
  _resetHydratedForTests();
  await dom.render(<><StoreHydration /><ReachNotice /><Page /></>);
}

test('the page keeps its skeleton until there is a ledger, also when its first save and the person’s both hang', async () => {
  _resetHydratedForTests();
  const server = await opened(<Page />);
  await add('mine');
  // Nothing at all was answered yet.
  expect(page()).toBe('skeleton');
  const read = await server.handle('state', having('a')); // 1: held while the save is unanswered
  await read();
  const save = await server.handle('save', having('a', 'mine')); // 2
  await save();
  expect([tags(), page()]).toEqual([['a', 'mine'], 'shown']);
});

test('no answer of finch’s: placeholders and the bar for as long as it takes, then the ledger, which stays', async () => {
  for (const nothing of [
    () => { throw new TypeError('Failed to fetch'); },
    () => new ForeignAnswer('{"tags":[]}', { status: 200 }),
    () => new ForeignAnswer('<html>', { status: 404 }),
    () => new ForeignAnswer(null, { status: 502 }),
  ]) {
    _setWaitsForTests({ retryDelaysMs: [5], askAgainMs: 30 });
    let there = false;
    dom.serve((path) => (there ? (path === 'state' ? tagged('fresh') : undefined) : nothing()));
    const spy = soon();
    try {
      await firstPage();
      await act(async () => { await Bun.sleep(120); });
      expect([page(), bars(), lines(), tags()]).toEqual(['skeleton', 1, 0, []]);
      there = true;
      await until(() => page() === 'shown');
      expect([page(), bars(), tags()]).toEqual(['shown', 0, ['fresh']]);
      // Gone again: what is on screen stays.
      there = false;
      await comeBack();
      await until(() => bars() === 1);
      expect([page(), bars(), tags()]).toEqual(['shown', 1, ['fresh']]);
    } finally {
      spy.mockRestore();
    }
  }
});

test('a server that is only slow is not called unreachable while the placeholders wait', async () => {
  _resetHydratedForTests();
  const server = await opened(<><ReachNotice /><Page /></>); // past the 8 s: the read is out too
  await act(async () => { await Bun.sleep(50); });
  expect([page(), bars()]).toEqual(['skeleton', 0]);
  await server.reply('opening', having('a'));
  expect([page(), bars(), tags()]).toEqual(['shown', 0, ['a']]);
});

test('a fault of finch’s own while the page opens: no bar, and it is asked again until the ledger comes', async () => {
  for (const status of [500, 503]) {
    _setWaitsForTests({ retryDelaysMs: [20, 80], askAgainMs: 60_000 });
    let reads = 0;
    dom.serve((path) => {
      if (path === 'mutate') return new Response('{"error":{"message":"no"}}', { status });
      if (path !== 'state') return undefined;
      reads += 1;
      return reads < 4 ? new Response('{"error":{"message":"no"}}', { status }) : tagged('fresh');
    });
    await firstPage();
    expect([reads > 0, bars()]).toEqual([true, 0]);
    await until(() => page() === 'shown');
    expect([page(), bars(), tags(), reads]).toEqual(['shown', 0, ['fresh'], 4]);
  }
});

test('a fault of finch’s (5xx) is asked again after the first pause, then the next; a refusal, after the last', async () => {
  _setWaitsForTests({ retryDelaysMs: [20, 120], askAgainMs: 60_000 });
  for (const [name, answer, first] of [
    ['a 500', () => new Response('{"error":{"message":"no"}}', { status: 500 }), 20],
    ['a 400', () => new Response('{"error":{"message":"no"}}', { status: 400 }), 120],
    ['a 409', () => new Response('{"error":{"code":"error.apiVersion","message":"no"}}', { status: 409 }), 120],
  ] as const) {
    const asked: number[] = [];
    dom.serve((path) => {
      if (path !== 'state' && path !== 'mutate') return undefined;
      asked.push(performance.now());
      return answer();
    });
    await firstPage();
    for (const end = Date.now() + 4000; asked.length < 6 && Date.now() < end;) await act(() => Bun.sleep(5));
    expect([name, asked.length >= 6]).toEqual([name, true]);
    const all = asked.slice(1).map((t, i) => t - asked[i]);
    // The read after the failed first save comes at once; the other gaps are the pauses.
    const waits = all.filter((g) => g >= 5);
    // A timer may come a little late, never early.
    expect([name, waits.length >= 3, waits.slice(0, 3).map((g, i) => Math.abs(g - (i === 0 ? first : 120)) <= 60)]).toEqual([name, true, [true, true, true]]);
  }
});

/** No ledger comes: the page's first save hangs until `failFirst`, one of the person's is refused,
 *  and a read is answered by `read`. `asked` is when each read was sent. */
function noLedger(read: () => Response | Promise<Response>) {
  const asked: number[] = [];
  const first = Promise.withResolvers<Response>();
  dom.serve((path, init) => {
    if (path === 'state') { asked.push(performance.now()); return read(); }
    if (path !== 'mutate') return undefined;
    return JSON.parse(String(init!.body)).action === 'generateDueScheduled' ? first.promise : new Response('{"error":{"message":"no"}}', { status: 400 });
  });
  return { asked, failFirst: () => act(async () => { first.reject(new TypeError('Failed to fetch')); await Bun.sleep(5); }) };
}
const unreachable = () => { throw new TypeError('Failed to fetch'); };
const failing = () => new Response('{"error":{"message":"no"}}', { status: 500 });

test('reads that start beside one another before there is a ledger go on as one, not as several', async () => {
  for (const [name, read, refused] of [
    // A read starts beside the page's first save, which hangs, and then that save fails.
    ['no answer', unreachable, []],
    // The same, and saves of the person's are refused: each reads again at once.
    ['no answer, and refused saves', unreachable, ['x', 'y']],
    ['a fault of finch’s, and refused saves', failing, ['x', 'y']],
  ] as const) {
    _setWaitsForTests({ retryDelaysMs: [60, 60], askAgainMs: 60_000 });
    const { asked, failFirst } = noLedger(read);
    const spy = soon();
    try {
      await firstPage();
      await until(() => asked.length === 1);
      await act(async () => { await Bun.sleep(20); });
      await failFirst();
      for (const tag of refused) await add(tag);
    } finally {
      spy.mockRestore();
    }
    // From here on every read is a try again, 60 ms after the one before.
    asked.splice(0, asked.length - 1);
    await until(() => asked.length >= 9);
    const gaps = asked.slice(1).map((t, i) => t - asked[i]);
    expect([name, gaps.length >= 8, gaps.filter((gap) => gap < 55)]).toEqual([name, true, []]);
  }
});

test('taken off the screen before there is a ledger, it asks no more', async () => {
  for (const [name, read] of [
    ['in the pause of a read', unreachable],
    ['with a read on its way', async () => { await Bun.sleep(40); return failing(); }],
  ] as const) {
    _setWaitsForTests({ retryDelaysMs: [30, 30], askAgainMs: 60_000 });
    const { asked, failFirst } = noLedger(read);
    await firstPage();
    await failFirst();
    expect([name, asked.length]).toEqual([name, 1]);
    await dom.render(<p />);
    await act(async () => { await Bun.sleep(150); });
    expect([name, asked.length]).toEqual([name, 1]);
  }
});

test('the bar went with another answer: the ledger is asked for all the same', async () => {
  _setWaitsForTests({ retryDelaysMs: [30], askAgainMs: 60_000 });
  let there = false;
  let reads = 0;
  dom.serve((path) => {
    if (path === 'state') reads += 1;
    else if (path !== 'mutate') return undefined;
    if (!there) throw new TypeError('Failed to fetch');
    return tagged('fresh');
  });
  await firstPage();
  await until(() => reads === 2); // the last try of that read
  expect([page(), bars()]).toEqual(['skeleton', 1]);
  await act(async () => { await callApi('GET /api/backups', {}); });
  expect([page(), bars()]).toEqual(['skeleton', 0]);
  there = true;
  await until(() => page() === 'shown');
  expect([page(), tags()]).toEqual(['shown', ['fresh']]);
});

/** Every read of the ledger is answered by the next of these, the last one from then on; a save
 *  by a fault, but `works` once a ledger has been read. */
function answering(...next: (() => Response | Promise<Response>)[]) {
  const asked: number[] = [];
  let works = false;
  dom.serve(async (path) => {
    if (path === 'mutate') return works ? tagged('saved') : failing();
    if (path !== 'state') return undefined;
    asked.push(performance.now());
    const res = await (next.length > 1 ? next.shift()! : next[0])();
    works ||= res.ok;
    return res;
  });
  return { asked, answer: (...more: typeof next) => { next.splice(0, next.length, ...more); } };
}
const refused = (code = 'error.ledgerRefused.unreadable', params = {}) => new Response(JSON.stringify({ error: { code, params, message: 'x' } }), { status: code === 'error.ledgerBusy' ? 503 : 409 });

test('two faults of finch’s own in a row before any ledger: a line says why; one says nothing, and it goes with the ledger', async () => {
  _setWaitsForTests({ retryDelaysMs: [60], askAgainMs: 60_000 });
  const { asked, answer } = answering(failing);
  await firstPage();
  await until(() => asked.length === 1);
  expect([lines(), bars(), page()]).toEqual([0, 0, 'skeleton']);
  await until(() => asked.length === 2);
  await dom.flush();
  expect([lines(), bars(), page()]).toEqual([1, 0, 'skeleton']);
  const line = document.querySelector('[data-slot="opening-notice"]')!;
  expect([...line.querySelectorAll('p')].map((p) => p.textContent)).toEqual(["finch can't open your ledger right now", 'It keeps trying.']);
  expect(line.getAttribute('role')).toBe('status');
  // More of them say it no louder.
  await until(() => asked.length === 4);
  expect(document.querySelector('[data-slot="opening-notice"]') === line).toBe(true);
  answer(() => tagged('fresh'));
  await until(() => page() === 'shown');
  expect([lines(), page(), tags()]).toEqual([0, 'shown', ['fresh']]);
});

test('in a row: another kind of answer, or none, between two faults begins anew', async () => {
  for (const [name, other] of [
    ['no answer', unreachable],
    ['a request it won’t take', () => new Response('{"error":{"message":"no"}}', { status: 400 })],
    ['a refused ledger', () => refused()],
  ] as const) {
    _setWaitsForTests({ retryDelaysMs: [40], askAgainMs: 40 });
    const { asked } = answering(failing, other, failing);
    await firstPage();
    // No answer is tried once more at once by the read itself.
    await until(() => asked.length === 3);
    await act(async () => { await Bun.sleep(10); });
    expect([name, lines()]).toEqual([name, 0]);
  }
});

test('the line makes room for the bar, and isn’t there again when that goes', async () => {
  _setWaitsForTests({ retryDelaysMs: [20], askAgainMs: 60_000 });
  const { answer, asked } = answering(failing);
  await firstPage();
  await until(() => lines() === 1);
  answer(unreachable);
  await until(() => bars() === 1);
  expect([lines(), bars()]).toEqual([0, 1]);
  // Something else is answered: finch is there, but what the ledger does isn't known yet.
  answer(() => new Promise(() => {}));
  await act(async () => { await callApi('GET /api/backups', {}); });
  expect([lines(), bars()]).toEqual([0, 0]);
  expect(asked.length).toBeGreaterThan(2);
});

test('the line goes for the notice of a refused ledger, and with a ledger that the first save brings', async () => {
  _setWaitsForTests({ retryDelaysMs: [20], askAgainMs: 60_000 });
  const { answer } = answering(failing);
  await firstPage();
  await until(() => lines() === 1);
  answer(() => refused());
  await until(() => alerts() === 1);
  expect([lines(), alerts()]).toEqual([0, 1]);

  // The page's first save hangs, and the reads beside it fail.
  const first = Promise.withResolvers<Response>();
  dom.serve((path) => (path === 'mutate' ? first.promise : path === 'state' ? failing() : undefined));
  const spy = soon();
  try {
    await firstPage();
    await until(() => lines() === 1);
    expect([lines(), page()]).toEqual([1, 'skeleton']);
    await act(async () => { first.resolve(tagged('due')); await Bun.sleep(5); });
    expect([lines(), page(), tags()]).toEqual([0, 'shown', ['due']]);
  } finally {
    spy.mockRestore();
  }
});

test('with a ledger on screen finch’s faults put up no line; nor do those of a page that is gone', async () => {
  _setWaitsForTests({ retryDelaysMs: [10], askAgainMs: 60_000 });
  const { answer, asked } = answering(() => tagged('mine'));
  await firstPage();
  await until(() => page() === 'shown');
  answer(failing);
  asked.length = 0;
  for (let i = 0; i < 3; i++) await comeBack();
  expect([asked.length, lines(), bars(), page(), tags()]).toEqual([3, 0, 0, 'shown', ['mine']]);

  const again = answering(failing);
  await firstPage();
  await until(() => lines() === 1);
  again.answer(() => new Promise(() => {}));
  await dom.render(<><ReachNotice /><Page /></>);
  expect(lines()).toBe(0);
});

/** The tab goes to the back, or comes to the front again. */
const visible = (yes: boolean) => act(async () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: yes ? 'visible' : 'hidden' });
  document.dispatchEvent(new window.Event('visibilitychange'));
  if (yes) window.dispatchEvent(new window.Event('focus'));
  await Bun.sleep(5);
});
afterEach(() => { delete (document as { visibilityState?: unknown }).visibilityState; });
/** A page whose ledger finch refuses: from the beginning, or after it was on screen. */
async function refusedPage(onScreen: boolean, askAgainMs: number, code?: string, params?: object) {
  _setWaitsForTests({ retryDelaysMs: [5], askAgainMs });
  const server = answering(onScreen ? () => tagged('mine') : () => refused(code, params));
  await firstPage();
  if (onScreen) {
    await until(() => page() === 'shown');
    server.answer(() => refused(code, params));
    await comeBack();
  }
  await until(() => alerts() === 1);
  expect([alerts(), bars(), lines(), page(), tags()]).toEqual([1, 0, 0, onScreen ? 'shown' : 'skeleton', onScreen ? ['mine'] : []]);
  return server;
}

test('a refused or busy ledger that works again: the notice goes by itself, and nothing is asked after it', async () => {
  for (const onScreen of [false, true]) for (const code of ['error.ledgerRefused.unreadable', 'error.ledgerBusy']) {
    const { asked, answer } = await refusedPage(onScreen, 60, code);
    asked.length = 0;
    await until(() => asked.length === 3);
    // One read at a time, each a while after the one before.
    const gaps = asked.slice(1).map((t, i) => t - asked[i]);
    expect([code, gaps.filter((gap) => gap < 55)]).toEqual([code, []]);
    expect(alerts()).toBe(1);
    answer(() => tagged('works'));
    await until(() => alerts() === 0);
    expect([alerts(), page(), tags()]).toEqual([0, 'shown', ['works']]);
    asked.length = 0;
    await act(async () => { await Bun.sleep(150); });
    expect([code, asked.length]).toEqual([code, 0]);
    // It is over: a fault later on doesn't begin it again.
    answer(failing);
    await comeBack();
    await act(async () => { await Bun.sleep(150); });
    expect([code, asked.length, alerts()]).toEqual([code, 1, 0]);
  }
});

test('hidden, the page asks nothing; in front again it asks once, and goes on', async () => {
  const { asked } = await refusedPage(false, 50);
  await visible(false);
  asked.length = 0;
  await act(async () => { await Bun.sleep(180); });
  expect(asked.length).toBe(0);
  await visible(true); // and the window gets the focus
  expect(asked.length).toBe(1);
  await until(() => asked.length === 3);
  expect(asked.slice(1).map((t, i) => t - asked[i]).filter((gap) => gap < 45)).toEqual([]);
});

test('a read that is refused again changes nothing on the page, and disturbs no “Upgrade anyway”', async () => {
  const { asked } = await refusedPage(false, 30, 'error.ledgerRefused.loweredHeld', { count: 2 });
  const changes: MutationRecord[] = [];
  const observer = new window.MutationObserver((list) => changes.push(...(list as unknown as MutationRecord[])));
  observer.observe(document.body as never, { subtree: true, childList: true, attributes: true, characterData: true });
  asked.length = 0;
  await until(() => asked.length === 3);
  await dom.flush();
  expect([alerts(), changes.length]).toEqual([1, 0]);
  observer.disconnect();

  // While finch upgrades, or an import or a restore is on its way, it has the ledger to itself: a
  // read would wait for it, and look like a server that doesn't answer.
  let upgraded!: () => void;
  dom.serve(async (path) => {
    if (path === 'state') { asked.push(performance.now()); return refused('error.ledgerBusy'); }
    if (path === 'upgrade-anyway') { await new Promise<void>((done) => { upgraded = done; }); return new Response('{"error":{"message":"no"}}', { status: 400 }); }
    return undefined;
  });
  const button = () => [...document.querySelectorAll('button')].find((b) => b.textContent === en.ledgerNotice.upgradeAnyway) as HTMLButtonElement;
  await dom.click(button());
  asked.length = 0;
  await act(async () => { await Bun.sleep(120); });
  expect([asked.length, button().disabled]).toEqual([0, true]);
  await act(async () => { upgraded(); });
  await until(() => asked.length === 1);
  expect(asked.length).toBe(1);
});

test('while a file is being made the page doesn’t look either; while the rest of it arrives, it does', async () => {
  for (const ends of ['well', 'broken off'] as const) {
    const { asked } = await refusedPage(false, 30);
    let begin!: () => void;
    let rest!: ReadableStreamDefaultController<Uint8Array>;
    const made = new Promise<void>((done) => { begin = done; });
    dom.serve(async (path) => {
      if (path === 'state') { asked.push(performance.now()); return refused(); }
      if (!path.startsWith('export')) return undefined;
      await made;
      if (ends === 'broken off') throw new TypeError('Failed to fetch');
      return new Response(new ReadableStream({ start(c) { rest = c; c.enqueue(new TextEncoder().encode('fi')); } }));
    });
    const file = callApi('GET /api/export', { once: true }).then((res) => res.text(), () => 'broken off');
    await act(async () => { await Bun.sleep(5); });
    asked.length = 0;
    await act(async () => { await Bun.sleep(120); });
    expect([ends, asked.length, alerts()]).toEqual([ends, 0, 1]);
    begin();
    await until(() => asked.length === 2);
    expect([ends, asked.length >= 2]).toEqual([ends, true]);
    if (ends === 'well') { rest.enqueue(new TextEncoder().encode('le')); rest.close(); }
    expect(await file).toBe(ends === 'well' ? 'file' : 'broken off');
  }
});

test('a save’s answer comes while the page looks, and then the look is refused: the notice goes', async () => {
  const { asked, answer } = await refusedPage(true, 40);
  let refuse!: () => void;
  answer(async () => { await new Promise<void>((done) => { refuse = done; }); return refused(); }, () => tagged('works'));
  await until(() => refuse !== undefined);
  dom.serve((path) => (path === 'mutate' ? tagged('newer') : path === 'state' ? (asked.push(0), tagged('works')) : undefined));
  await add('mine too');
  expect([alerts(), tags()]).toEqual([1, ['newer']]);
  asked.length = 0;
  await act(async () => { refuse(); await Bun.sleep(5); });
  // The ledger answered something newer than that refusal.
  expect([alerts(), tags()]).toEqual([0, ['newer']]);
  await act(async () => { await Bun.sleep(100); });
  expect([alerts(), asked.length]).toEqual([0, 0]);
});

test('an older look that is refused after a later read was: the notice stays, and so does the looking', async () => {
  const { asked } = await refusedPage(true, 40);
  const reads: (() => void)[] = [];
  let mutate: () => Response = () => tagged('newer');
  dom.serve((path) => {
    if (path === 'mutate') return mutate();
    if (path !== 'state') return undefined;
    asked.push(performance.now());
    return new Promise<Response>((done) => { reads.push(() => done(refused())); });
  });
  await until(() => reads.length === 1); // the look
  await add('mine too'); // its answer puts a newer state on screen
  mutate = () => new Response('{"error":{"message":"no"}}', { status: 400 });
  await add('not this'); // refused, so the page reads again
  expect(reads.length).toBe(2);
  await act(async () => { reads[1](); await Bun.sleep(5); });
  expect(alerts()).toBe(1);
  await act(async () => { reads[0](); await Bun.sleep(5); });
  expect(alerts()).toBe(1);
  asked.length = 0;
  await until(() => asked.length === 1);
  expect(asked.length).toBe(1);
  for (const answer of reads) answer();
});

test('while the notice is up, a read that fails in another way is not the last one either', async () => {
  for (const onScreen of [false, true]) for (const [name, fails] of [['a fault', failing], ['no answer', unreachable]] as const) {
    const { asked, answer } = await refusedPage(onScreen, 40);
    answer(fails, fails, fails, () => refused(), () => tagged('works'));
    asked.length = 0;
    await until(() => page() === 'shown' && tags()[0] === 'works');
    expect([name, onScreen, alerts(), lines(), tags()]).toEqual([name, onScreen, 0, 0, ['works']]);
  }
});

test('a form’s own read that finds the ledger refused: looked at again by itself, too', async () => {
  _setWaitsForTests({ retryDelaysMs: [5], askAgainMs: 40 });
  const { answer, asked } = answering(() => tagged('mine'));
  await firstPage();
  await until(() => page() === 'shown');
  await act(async () => { window.dispatchEvent(new window.CustomEvent(SYNC_FAILED_EVENT, { detail: { action: 'createTag', handled: true, error: Object.assign(new Error('x'), { code: 'error.ledgerBusy', status: 503 }) } })); });
  expect(alerts()).toBe(1);
  // More of them don't make more reads.
  for (let i = 0; i < 3; i++) await act(async () => { window.dispatchEvent(new window.CustomEvent(SYNC_FAILED_EVENT, { detail: { action: 'createTag', handled: true, error: Object.assign(new Error('x'), { code: 'error.ledgerBusy', status: 503 }) } })); });
  asked.length = 0;
  answer(() => refused('error.ledgerBusy'));
  await until(() => asked.length === 3);
  expect(asked.slice(1).map((t, i) => t - asked[i]).filter((gap) => gap < 35)).toEqual([]);
  asked.length = 0;
  answer(() => tagged('works'));
  await until(() => alerts() === 0);
  expect([alerts(), asked.length, tags()]).toEqual([0, 1, ['works']]);
});

test('taken off the screen with the notice up, it asks no more', async () => {
  for (const onItsWay of [false, true]) {
    const { asked, answer } = await refusedPage(false, 30);
    let go!: () => void;
    if (onItsWay) {
      answer(async () => { await new Promise<void>((done) => { go = done; }); return refused(); });
      await until(() => go !== undefined);
    }
    await dom.render(<p />);
    asked.length = 0;
    if (onItsWay) go();
    await act(async () => { await Bun.sleep(100); });
    expect([onItsWay, asked.length]).toEqual([onItsWay, 0]);
  }
});

test('a ledger finch refuses or that is busy: its notice, and still no page of a ledger that isn’t there', async () => {
  for (const code of ['error.ledgerRefused.unreadable', 'error.ledgerBusy']) {
    _setWaitsForTests({ retryDelaysMs: [5], askAgainMs: 10 });
    let open = false;
    dom.serve((path) => (path !== 'state' && path !== 'mutate' ? undefined
      : open ? tagged('fresh') : new Response(JSON.stringify({ error: { code, params: {}, message: 'x' } }), { status: 409 })));
    await firstPage();
    await act(async () => { await Bun.sleep(40); });
    expect([page(), alerts(), bars()]).toEqual(['skeleton', 1, 0]);
    open = true;
    await comeBack();
    expect([page(), alerts(), tags()]).toEqual(['shown', 0, ['fresh']]);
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

test('a ledger that is busy says so again after a good read cleared it', async () => {
  const { reply } = await opened();
  await reply('opening', having('a'));
  await reply('state', having('a'));
  const alarm = () => document.querySelectorAll('[role="alert"]').length;
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  await reply('state', busy());
  expect(alarm()).toBe(1);
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  await reply('state', having('a', 'b'));
  expect(alarm()).toBe(0);
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  await reply('state', busy());
  expect(alarm()).toBe(1);
});

test('the notice also goes when the read that answers is older than what a receipt put on screen', async () => {
  const server = await opened();
  await server.reply('opening', having('a')); // 1
  await server.reply('state', having('a')); // 2
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  await server.reply('state', busy());
  expect(alerts()).toBe(1);
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  const read = await server.handle('state', having('a')); // 3
  let uploaded!: Promise<unknown>;
  await act(async () => { uploaded = useFinanceStore.getState().uploadAttachments('t', [new File(['x'], 'r.jpg', { type: 'image/jpeg' })]); await Bun.sleep(5); });
  const upload = await server.handle('upload', having('a', 'newer')); // 4
  await upload();
  await uploaded;
  expect(tags()).toEqual(['a', 'newer']);
  await read();
  expect([alerts(), tags()]).toEqual([0, ['a', 'newer']]);
});

/** What the messages on screen say. */
const says = () => (toast.getToasts() as { title?: unknown; description?: unknown }[]).map(({ title, description }) => [title, description]);
const notSaved = [en.error.syncFailed, en.error.ledgerBusy];

test('a save refused by a busy ledger that works again: it was not saved, and no notice covers the page', async () => {
  for (const { id } of toast.getToasts()) toast.dismiss(id);
  const server = await opened();
  await server.reply('opening', having('a'));
  await server.reply('state', having('a'));
  await add('mine');
  await server.reply('save', busy());
  expect([alerts(), says(), server.asked.state]).toEqual([0, [notSaved], 2]);
  await server.reply('state', having('a'));
  expect([alerts(), says(), tags()]).toEqual([0, [notSaved], ['a']]);
});

test('a save refused by a ledger that stays busy: the read after it puts the notice up', async () => {
  for (const { id } of toast.getToasts()) toast.dismiss(id);
  const server = await opened();
  await server.reply('opening', having('a'));
  await server.reply('state', having('a'));
  await add('mine');
  await server.reply('save', busy());
  await server.reply('state', busy());
  expect([alerts(), says()]).toEqual([1, [notSaved]]);
});

test('a form tells of its own refused save: nothing from here, and its own read decides about the notice', async () => {
  for (const { id } of toast.getToasts()) toast.dismiss(id);
  const server = await opened();
  await server.reply('opening', having('a'));
  await server.reply('state', having('a'));
  await add('mine'); // another save without an answer holds nothing up
  for (const [answer, notices] of [[() => having('a'), 0], [busy, 1]] as const) {
    let saved!: ReturnType<typeof trySync>;
    const other = await server.handle('save', having('a', 'mine'));
    await act(async () => { saved = trySync('createTag', { name: 'form' }); await Bun.sleep(5); });
    const { state } = server.asked;
    await server.reply('save', busy());
    await server.reply('state', answer());
    expect(await saved).toMatchObject({ ok: false });
    expect([alerts(), says(), server.asked.state - state]).toEqual([notices, [], 1]);
    await other();
    if (!notices) await add('mine');
  }
});

test('a form’s read refused by a ledger that has answered meanwhile puts no notice over the page', async () => {
  const server = await opened();
  await server.reply('opening', having('a'));
  await server.reply('state', having('a'));
  await add('mine');
  const other = await server.handle('save', having('a', 'mine'));
  let saved!: ReturnType<typeof trySync>;
  await act(async () => { saved = trySync('createTag', { name: 'form' }); await Bun.sleep(5); });
  await server.reply('save', busy());
  const read = await server.handle('state', busy());
  await other(); // the ledger works
  await read();
  expect(await saved).toMatchObject({ ok: false });
  expect([alerts(), tags()]).toEqual([0, ['a', 'mine']]);
});

test('a refresh and a form’s save are refused by a busy ledger: the form’s read takes the notice down again', async () => {
  const server = await opened();
  await server.reply('opening', having('a'));
  await server.reply('state', having('a'));
  let saved!: ReturnType<typeof trySync>;
  await act(async () => { saved = trySync('createTag', { name: 'form' }); await Bun.sleep(5); });
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  await server.reply('state', busy());
  expect(alerts()).toBe(1);
  await server.reply('save', busy());
  await server.reply('state', having('a'));
  expect(await saved).toMatchObject({ ok: false });
  expect(alerts()).toBe(0);
});

test('nothing was ever on screen: the notice stays until the ledger’s state is', async () => {
  const server = await opened();
  await add('mine');
  await server.reply('state', busy());
  expect(alerts()).toBe(1);
  await act(async () => { window.dispatchEvent(new window.Event('focus')); });
  await server.reply('state', having('a')); // held back for the save
  expect([alerts(), tags()]).toEqual([1, ['mine']]);
  await server.reply('save', having('a', 'mine'));
  await server.reply('state', having('a', 'mine'));
  expect([alerts(), tags()]).toEqual([0, ['a', 'mine']]);
});

test('the one-time notice doesn’t wait for a save on its way', async () => {
  const read = await opened();
  await add('mine');
  await read.reply('state', having('a'));
  expect([tags(), read.asked.notice]).toEqual([['mine'], 1]);
  await read.reply('opening', having('a'));
  expect(read.asked.notice).toBe(1);
  await read.reply('save', having('a', 'mine'));

  const first = await opened();
  await add('mine');
  await first.reply('opening', having('a'));
  expect([tags(), first.asked.notice]).toEqual([['mine'], 1]);
});

test('the one-time notice is asked for when the first state that answers is older than the screen', async () => {
  const server = await opened();
  const opening = await server.handle('opening', having('a')); // 1
  await act(async () => { applyServerState({ tags: [] }, `test-${servers}:9`); });
  expect(server.asked.notice).toBe(0);
  await opening();
  expect([tags(), server.asked.notice]).toEqual([[], 1]);
  await server.reply('state', having('a'));
  expect(server.asked.notice).toBe(1);
});

// A change that left the screen while its save has no answer (#1085). The 2 s are 40 ms here,
// and the 15 s 80 ms.

/** The messages that say so, and how long each stays. */
const maybe = () => (toast.getToasts() as { title?: unknown; description?: unknown; duration?: number }[]).filter((x) => x.title === en.error.maybeSaved);
const LATE = 60;
/** The page is open and has read the ledger: `a`. With the real toaster. */
async function ready(how?: Parameters<typeof byHand>[0], toaster?: Parameters<typeof Toaster>[0]) {
  for (const { id } of toast.getToasts()) toast.dismiss(id);
  _setWaitsForTests({ saveLateMs: 40, readLimitMs: 80 });
  const server = await opened(<Toaster {...toaster} />, how);
  await server.reply('opening', having('a'));
  await server.reply('state', having('a'));
  return server;
}
const wait = (ms: number) => act(async () => { await Bun.sleep(ms); });
const comeBack = () => act(async () => { window.dispatchEvent(new window.Event('focus')); await Bun.sleep(5); });

test('a change whose save gets no answer: said when a read takes it off, not before; gone with the answer', async () => {
  const server = await ready();
  await add('mine');
  await wait(100);
  // Slow alone says nothing: the change is on screen.
  expect([tags(), maybe()]).toEqual([['a', 'mine'], []]);
  await comeBack();
  await server.reply('state', having('a'));
  expect(tags()).toEqual(['a']);
  expect(maybe()).toMatchObject([{ description: en.error.checkFirst, duration: Infinity }]);
  await server.reply('save', having('a', 'mine'));
  expect([tags(), maybe()]).toEqual([['a', 'mine'], []]);
});

test('taken off by another save’s answer: said once the save has had no answer for 2 s', async () => {
  const server = await ready();
  await add('first');
  await add('second');
  const [first, second] = [await server.handle('save', having('a', 'first')), await server.handle('save', having('a', 'first', 'second'))];
  await first();
  expect([tags(), maybe()]).toEqual([['a', 'first'], []]);
  await wait(LATE);
  expect([tags(), maybe().length]).toEqual([['a', 'first'], 1]);
  await second();
  expect([tags(), maybe()]).toEqual([['a', 'first', 'second'], []]);
});

test('quick changes whose answers come in time say nothing, though each leaves the screen a moment', async () => {
  const server = await ready();
  await add('first');
  await add('second');
  const [first, second] = [await server.handle('save', having('a', 'first')), await server.handle('save', having('a', 'first', 'second'))];
  const before = toast.getHistory().length;
  await first();
  expect(tags()).toEqual(['a', 'first']);
  await second();
  await wait(LATE);
  expect([tags(), toast.getHistory().length - before]).toEqual([['a', 'first', 'second'], 0]);
});

test('taken off by the read after another change was refused: said too, beside the refusal', async () => {
  const server = await ready();
  await add('refused');
  await add('slow');
  await wait(LATE);
  await server.reply('save', new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400 }));
  await server.reply('state', having('a'));
  expect([tags(), maybe().length]).toEqual([['a'], 1]);
  await server.reply('save', having('a', 'slow'));
  expect([tags(), maybe()]).toEqual([['a', 'slow'], []]);
});

test('the server has the change and only its answer is late: nothing is said', async () => {
  const server = await ready();
  await add('mine');
  const save = await server.handle('save', having('a', 'mine'));
  await wait(100);
  await comeBack();
  await server.reply('state', having('a', 'mine'));
  expect([tags(), maybe()]).toEqual([['a', 'mine'], []]);
  await save();
  expect(maybe()).toEqual([]);
});

test('said, and then a later read has the change: the message goes, though no answer came', async () => {
  const server = await ready();
  await add('mine');
  await wait(100);
  await comeBack();
  await server.reply('state', having('a'));
  expect(maybe()).toHaveLength(1);
  const save = await server.handle('save', having('a', 'mine'));
  await comeBack();
  await server.reply('state', having('a', 'mine'));
  expect([tags(), maybe()]).toEqual([['a', 'mine'], []]);
  await save();
});

test('the ledger was replaced by an import: what it had is not in this one, and that is said', async () => {
  const server = await ready();
  await add('mine');
  const save = await server.handle('save', having('a', 'mine'));
  server.replaced();
  await wait(100);
  await comeBack();
  await server.reply('state', having('imported'));
  expect([tags(), maybe().length]).toEqual([['imported'], 1]);
  await save();
});

test('the connection fails after it was said: still one message, which now goes by itself', async () => {
  const server = await ready();
  await add('mine');
  await wait(100);
  await comeBack();
  await server.reply('state', having('a'));
  expect(maybe()).toHaveLength(1);
  await server.lose('save');
  expect(maybe()).toMatchObject([{ description: en.error.checkFirst }]);
  expect(maybe()[0].duration).toBeUndefined();
});

test('refused after it was said: the refusal takes its place', async () => {
  const server = await ready();
  await add('mine');
  await wait(100);
  await comeBack();
  await server.reply('state', having('a'));
  await server.reply('save', new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400 }));
  const said = toast.getToasts() as { title?: unknown; description?: unknown }[];
  expect(said.map(({ title, description }) => [title, description])).toEqual([[en.error.syncFailed, 'no']]);
});

test('two changes wait: one message, which stays for the one still waiting, also when the other fails', async () => {
  const server = await ready();
  for (const name of ['one', 'two', 'three']) await add(name);
  await wait(100);
  await comeBack();
  await server.reply('state', having('a'));
  expect([tags(), maybe().length]).toEqual([['a'], 1]);
  await server.reply('save', having('a', 'one'));
  expect(maybe()).toMatchObject([{ duration: Infinity }]);
  await server.lose('save');
  expect(maybe()).toMatchObject([{ duration: Infinity }]);
  await server.reply('save', having('a', 'one', 'three'));
  // Of the one that failed it is still true: it goes by itself, as it does for that one alone.
  expect([tags(), maybe().map((x) => x.duration)]).toEqual([['a', 'one', 'three'], [undefined]]);
});

/** A fault of finch's: the save may have gone through. */
const fault = () => new Response(JSON.stringify({ error: { message: 'disk is full' } }), { status: 500 });
/** Every "may have been saved" on screen: what it says, and whether it stays. */
const said = () => maybe().map(({ description, duration }) => [description, duration === Infinity]);
/** Two changes, both late. */
async function twoLate(toaster?: Parameters<typeof Toaster>[0]) {
  const server = await ready(undefined, toaster);
  await add('one');
  await add('two');
  await wait(100);
  return server;
}

test('a fault while the message is up for another change: still that one message, then the fault’s own', async () => {
  const server = await twoLate();
  await comeBack();
  await server.reply('state', having('a'));
  expect([tags(), said()]).toEqual([['a'], [[en.error.checkFirst, true]]]);
  await server.reply('save', fault());
  expect(said()).toEqual([[en.error.checkFirst, true]]);
  await server.reply('save', having('a', 'two'));
  expect([tags(), said()]).toEqual([['a', 'two'], [['disk is full', false]]]);
});

test('a fault, and then the read after it takes another late change off: the same message goes on for that', async () => {
  const server = await twoLate();
  await server.reply('save', fault());
  // The other is still on screen: only the fault is spoken of.
  expect([tags(), said()]).toEqual([['a', 'one', 'two'], [['disk is full', false]]]);
  await server.reply('state', having('a'));
  expect([tags(), said()]).toEqual([['a'], [[en.error.checkFirst, true]]]);
  await server.reply('save', having('a', 'two'));
  expect([tags(), said()]).toEqual([['a', 'two'], [['disk is full', false]]]);
});

/** The messages the toaster has on screen, but for one that is closing. */
const drawn = () => [...document.querySelectorAll('[data-sonner-toast]:not([data-removed="true"])')].map((x) => x.querySelector('[data-description]')!.textContent);
const closeIt = () => dom.click(document.querySelector('[data-sonner-toast] [data-close-button]')!);
/** Wait for what the toaster has to show first, however slow the machine. */
const until = async (there: () => boolean) => { for (const end = Date.now() + 3000; !there() && Date.now() < end;) await wait(5); };
/** The toaster takes a closing one out after 200 ms. */
const GONE = 260;

test('another change goes missing while the message of a fault is closing by its time: said, and it stays', async () => {
  const server = await twoLate({ duration: 60 });
  _setWaitsForTests({ saveLateMs: 40, readLimitMs: 5000 });
  await server.reply('save', fault());
  await until(() => drawn().length === 1);
  await until(() => drawn().length === 0);
  expect([drawn(), document.querySelectorAll('[data-sonner-toast]').length]).toEqual([[], 1]); // closing
  await server.reply('state', having('a'));
  await wait(GONE);
  expect([tags(), drawn(), said()]).toEqual([['a'], [en.error.checkFirst], [[en.error.checkFirst, true]]]);
  await server.reply('save', having('a', 'two'));
  await wait(GONE);
  expect([tags(), drawn()]).toEqual([['a', 'two'], []]);
});

test('another save fails while the message of a fault is closing by its time: that one is said too', async () => {
  const server = await twoLate({ duration: 300 });
  await server.reply('save', new Response(JSON.stringify({ error: { message: 'first' } }), { status: 500 }));
  await until(() => drawn().length === 1);
  await until(() => drawn().length === 0);
  expect([drawn(), document.querySelectorAll('[data-sonner-toast]').length]).toEqual([[], 1]); // closing
  await server.reply('save', fault());
  await until(() => drawn().length === 1);
  expect(drawn()).toEqual(['disk is full']);
  // It has its own full time: it is still there when the first has been taken out.
  await wait(210);
  expect([drawn(), document.querySelectorAll('[data-sonner-toast]').length]).toEqual([['disk is full'], 1]);
});

test('the same while it is closing because the person closed it', async () => {
  const server = await twoLate({ closeButton: true });
  _setWaitsForTests({ saveLateMs: 40, readLimitMs: 5000 });
  await server.reply('save', fault());
  await until(() => drawn().length === 1);
  expect(drawn()).toEqual(['disk is full']);
  await closeIt();
  expect(drawn()).toEqual([]);
  await server.reply('state', having('a'));
  await wait(GONE);
  expect([tags(), drawn()]).toEqual([['a'], [en.error.checkFirst]]);
});

test('its time is up at the very moment another change goes missing: said all the same', async () => {
  const server = await twoLate({ duration: 300 });
  _setWaitsForTests({ saveLateMs: 40, readLimitMs: 5000 });
  await server.reply('save', fault());
  await until(() => drawn().length === 1);
  expect(drawn()).toEqual(['disk is full']);
  await act(async () => {
    // The page is busy while the time runs out, and the toaster draws in a task of its own.
    for (const end = Date.now() + 320; Date.now() < end;);
    applyServerState({ tags: [] }, undefined, 'none');
    await Bun.sleep(GONE);
  });
  expect(drawn()).toEqual([en.error.checkFirst]);
});

/** A save fails with a fault of the server, in this very task. */
const fail = (message: string) => window.dispatchEvent(new CustomEvent(SYNC_FAILED_EVENT, { detail: { action: 'createTag', error: Object.assign(new Error(message), { status: 500 }) } }));

test('nothing is missing any more, and a save fails at once: one message, about that', async () => {
  const server = await ready();
  await add('mine');
  await wait(100);
  await comeBack();
  await server.reply('state', having('a'));
  await until(() => drawn().length === 1);
  expect(drawn()).toEqual([en.error.checkFirst]);
  await act(async () => {
    applyServerState({ tags: [] }); // the message goes, a moment later
    fail('disk is full');
    await Bun.sleep(GONE);
  });
  expect(drawn()).toEqual(['disk is full']);
  // The first one's going doesn't count for the second: that is the one that changes next.
  await act(async () => { applyServerState({ tags: [] }, undefined, 'none'); await Bun.sleep(GONE); });
  expect(drawn()).toEqual([en.error.checkFirst]);
});

test('its time is up at the very moment another save fails: that one is said all the same', async () => {
  const server = await twoLate({ duration: 300 });
  await server.reply('save', new Response(JSON.stringify({ error: { message: 'first' } }), { status: 500 }));
  await until(() => drawn().length === 1);
  expect(drawn()).toEqual(['first']);
  await act(async () => {
    for (const end = Date.now() + 320; Date.now() < end;);
    fail('second');
    await Bun.sleep(GONE);
  });
  expect(drawn()).toEqual(['second']);
});

test('closed by the person while a change is missing: not said again for it, but a save that fails then is', async () => {
  const server = await ready(undefined, { closeButton: true });
  await add('one');
  await add('two');
  await wait(100);
  await comeBack();
  await server.reply('state', having('a'));
  await until(() => drawn().length === 1);
  expect(drawn()).toEqual([en.error.checkFirst]);
  await closeIt();
  await comeBack();
  await server.reply('state', having('a', 'b'));
  await wait(GONE);
  expect([tags(), drawn()]).toEqual([['a', 'b'], []]);
  await server.reply('save', fault());
  await until(() => drawn().length === 1);
  expect(drawn()).toEqual([en.error.checkFirst]);
});

test('two faults: one message, the last one’s', async () => {
  const server = await twoLate();
  await server.reply('save', new Response(JSON.stringify({ error: { message: 'first' } }), { status: 500 }));
  await server.reply('save', fault());
  expect(said()).toEqual([['disk is full', false]]);
});

test('a fault that was read already isn’t said again when another change comes back', async () => {
  const server = await twoLate({ closeButton: true });
  _setWaitsForTests({ saveLateMs: 40, readLimitMs: 5000 });
  await server.reply('save', fault());
  await until(() => drawn().length === 1);
  await closeIt();
  await wait(GONE);
  await server.reply('state', having('a'));
  expect(said()).toEqual([[en.error.checkFirst, true]]);
  await server.reply('save', having('a', 'two'));
  expect([tags(), said()]).toEqual([['a', 'two'], []]);
});

test('drawn again while a change is missing: the message is there again', async () => {
  const server = await ready();
  await add('mine');
  await wait(100);
  await comeBack();
  await server.reply('state', having('a'));
  expect(maybe()).toHaveLength(1);
  await dom.render(<></>);
  expect(maybe()).toEqual([]);
  await dom.render(<><StoreHydration /><Toaster /></>);
  await until(() => drawn().length === 1);
  expect([said(), drawn()]).toEqual([[[en.error.checkFirst, true]], [en.error.checkFirst]]);
  await server.reply('save', having('a', 'mine'));
  expect(maybe()).toEqual([]);
});

test('taken away before it has looked whether something is missing: nothing is said', async () => {
  const server = await ready();
  await add('mine');
  await wait(100);
  await comeBack();
  await server.reply('state', having('a'));
  await dom.render(<Toaster />);
  await wait(GONE);
  const before = toast.getHistory().length;
  // Here, not at the top: React DOM has to load when there is a document (dom.fixtures.tsx).
  const [{ flushSync }, { createRoot }] = [await import('react-dom'), await import('react-dom/client')];
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => {
    flushSync(() => root.render(<NextIntlClientProvider locale="en" messages={en}><StoreHydration /></NextIntlClientProvider>));
    root.unmount();
    await Bun.sleep(30);
  });
  expect([toast.getHistory().length - before, drawn()]).toEqual([0, []]);
});

test('finch was updated: that refusal adds nothing to the message, or to a page without one', async () => {
  const server = await twoLate();
  await server.reply('save', outdatedAnswer());
  expect(toast.getToasts()).toEqual([]);
  await server.reply('state', having('a'));
  expect(said()).toEqual([[en.error.checkFirst, true]]);
  await server.reply('save', outdatedAnswer());
  expect(toast.getToasts()).toEqual([]);
  useOutdated.setState({ outdated: false });
});

test('a dialog’s own save, a form’s, and finch’s own give no message', async () => {
  const server = await ready();
  await act(async () => {
    void ownSave(() => syncMutation('createTag', { name: 'dialog' }));
    void trySync('createTag', { name: 'form' });
    void trySync('generateDueScheduled', { today: '2026-12-24' }, { origin: 'ambient' });
    await Bun.sleep(5);
  });
  await wait(100);
  await comeBack();
  await server.reply('state', having('a'));
  await wait(LATE);
  expect(maybe()).toEqual([]);
  // The mark is for that one save: the next is the person's again.
  await add('mine');
  await wait(100);
  await comeBack();
  await server.reply('state', having('a'));
  expect(maybe()).toHaveLength(1);
});

test('an older server doesn’t say what a state includes: nothing at 2 s, and the usual message in the end', async () => {
  const server = await ready({ older: true });
  await add('mine');
  await wait(100);
  await comeBack();
  await server.reply('state', having('a'));
  await wait(LATE);
  expect([tags(), maybe()]).toEqual([['a'], []]);
  await server.lose('save');
  expect(maybe()).toMatchObject([{ description: en.error.checkFirst }]);
});
