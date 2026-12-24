// What StoreHydration says when a change that is already on screen isn't answered.

import { afterEach, expect, spyOn, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { toast } from 'sonner';
import { ReachNotice } from '@/components/reach-notice';
import { StoreHydration } from '@/components/store-hydration';
import { _resetHydratedForTests, useHydrated } from '@/components/use-hydrated';
import en from '@/shared/messages/en.json';
import { STATE_STAMP_HEADER } from '@/shared/state-stamp';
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

let servers = 0;
/** The last server made, to settle its leftovers. */
let current: { settleAll: () => Promise<void> } | null = null;

type Asked = 'opening' | 'save' | 'upload' | 'state';
/** A server whose answers the test gives: it handles a request when the test says so
 *  (giving it the next stamp), and the answer reaches the page when the test says that too.
 *  `opening` is the page's first save, `save` the person's, `upload` a receipt, `state` a read. */
function byHand() {
  const instance = `test-${++servers}`;
  let numbered = 0;
  const pending: Record<Asked, ((r: Response) => void)[]> = { opening: [], save: [], upload: [], state: [] };
  const asked = { opening: 0, save: 0, upload: 0, state: 0, notice: 0 };
  dom.serve((path, init) => {
    const what = path === 'state' ? 'state' : path === 'attachments' ? 'upload' : path !== 'mutate' ? null : JSON.parse(String(init!.body)).action === 'generateDueScheduled' ? 'opening' : 'save';
    if (path === 'ledger-notice') asked.notice += 1;
    if (!what) return undefined;
    asked[what] += 1;
    return new Promise<Response>((resolve) => { pending[what].push(resolve); });
  });
  /** Handle the next request of `what`: it gets the next number. Returns what delivers its answer. */
  const handle = async (what: Asked, response: Response) => {
    const next = pending[what].shift();
    if (!next) throw new Error(`nothing asked: ${what}`);
    const n = ++numbered;
    const stamped = response.ok
      ? new Response(await response.text(), { status: response.status, headers: { ...Object.fromEntries(response.headers), [STATE_STAMP_HEADER]: `${instance}:${n}` } })
      : response;
    return async () => { await act(async () => { next(stamped); await Bun.sleep(5); }); };
  };
  const reply = async (what: Asked, response: Response) => { await (await handle(what, response))(); };
  /** Answers whatever is left, refused: no save outlives the test that sent it. */
  const settleAll = async () => {
    for (const what of ['save', 'upload', 'state', 'opening'] as const) {
      for (const left of pending[what].splice(0)) await act(async () => { left(new Response(JSON.stringify({ error: { message: 'the test is over' } }), { status: 400 })); });
    }
    await act(async () => { await Bun.sleep(10); });
  };
  current = { settleAll };
  return { asked, handle, reply };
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
  _setWaitsForTests({ readLimitMs: 60 });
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
  // After the 15 s (here 60 ms) the read goes through: the page follows the ledger.
  await act(async () => { await Bun.sleep(80); });
  const later = await server.handle('state', having('a', 'due', 'elsewhere')); // 5
  await later();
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

test('the page leaves its skeleton also when its first save and the person’s both hang', async () => {
  _resetHydratedForTests();
  const Page = () => <p id="page">{useHydrated() ? 'shown' : 'skeleton'}</p>;
  const server = await opened(<Page />);
  await add('mine');
  // Nothing at all was answered yet.
  expect(document.querySelector('#page')!.textContent).toBe('shown');
  const read = await server.handle('state', having('a')); // 1: held while the save is unanswered
  await read();
  const save = await server.handle('save', having('a', 'mine')); // 2
  await save();
  expect(tags()).toEqual(['a', 'mine']);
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
