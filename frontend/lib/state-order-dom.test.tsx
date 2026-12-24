// The server's numbers, tried through the real paths: saves, refused saves, the read after
// one, focus reads, receipt uploads, the rates answer and the run a scheduled save makes.
// Requests are handled in one order, answered in another, and the page must never go back.

import { afterEach, expect, setSystemTime, test } from 'bun:test';
import * as React from 'react';
import { StoreHydration } from '@/components/store-hydration';
import { refreshRatesNow } from '@/components/use-rate-updates';
import { useFinanceStore } from '@/lib/store';
import { _resetStampsForTests, _shownForTests, trySync } from '@/lib/store/hydrate';
import { STATE_STAMP_HEADER } from '@/shared/state-stamp';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import { setupDom } from './dom.fixtures';

const dom = setupDom();
const act = React.act as (cb: () => Promise<void>) => Promise<void>;
const consoleError = console.error;
/** What a failed test left unanswered: a save on its way would hold up the next one. */
let leftovers: Req[] = [];
afterEach(async () => {
  for (const { resolve } of leftovers.splice(0)) resolve(new Response('{}', { status: 400 }));
  await act(() => Bun.sleep(5));
  setSystemTime();
  console.error = consoleError;
});

function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

interface Snap {
  tags: { id: string; name: string }[];
  attachments: { id: string; transactionId: string; filename: string }[];
  scheduled: ScheduledTemplate[];
  exchangeRates: { currency: string; rate: number }[];
}
interface Req {
  path: string;
  action?: string;
  args?: Record<string, unknown>;
  fileName?: string;
  resolve: (r: Response) => void;
}

test.each([11, 29, 47, 53, 71, 83, 97, 101])('through the real paths, handled in one order and answered in another (seed %i)', async (seed) => {
  setSystemTime(new Date('2026-12-22T12:00:00'));
  console.error = () => {}; // the refused saves
  _resetStampsForTests();
  dom.setStore({ attachments: [], scheduledSkips: {}, exchangeRates: [] });

  const next = random(seed);
  const server: Snap = { tags: [], attachments: [], scheduled: [], exchangeRates: [] };
  const snapshots = new Map<number, Snap>();
  const clone = (): Snap => JSON.parse(JSON.stringify(server)) as Snap;
  let seq = 0;
  let rate = 100;
  const refused = new Set<string>(); // by name: the store makes the ids
  const failUploads = new Set<string>();
  const sent: { action?: string; id?: string; upload?: string }[] = [];
  const pending: Req[] = leftovers = [];
  const answered: { req: Req; res: Response }[] = [];
  let active = 0;

  dom.serve((path, init) => {
    const method = init?.method ?? 'GET';
    const asks = path === 'state' || path === 'mutate' || (method === 'POST' && (path === 'attachments' || path === 'rates'));
    if (!asks) return undefined;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { action?: string; args?: Record<string, unknown> } : null;
    const fileName = init?.body instanceof FormData ? (init.body.get('file') as File).name : undefined;
    return new Promise<Response>((resolve) => { pending.push({ path, action: body?.action, args: body?.args, fileName, resolve }); });
  });

  const stampOf = (n: number) => `srv:${n}`;
  /** The server handles `req`: the next number, and what the ledger holds after it. */
  const handle = (req: Req): Response => {
    const json = (status: number, body: unknown, stamp?: number) =>
      new Response(JSON.stringify(body), { status, headers: stamp === undefined ? {} : { 'content-type': 'application/json', [STATE_STAMP_HEADER]: stampOf(stamp) } });
    if (req.path === 'state') {
      const n = ++seq; snapshots.set(n, clone());
      return json(200, clone(), n);
    }
    if (req.path === 'attachments') {
      if (req.fileName && failUploads.has(req.fileName)) return json(400, { error: { message: 'no' } });
      server.attachments.push({ id: `att-${server.attachments.length + 1}`, transactionId: 'txn-1', filename: req.fileName ?? '' });
      const n = ++seq; snapshots.set(n, clone());
      return json(200, clone(), n);
    }
    if (req.path === 'rates') {
      rate += 7;
      server.exchangeRates = [{ currency: 'EUR', rate }];
      const n = ++seq; snapshots.set(n, clone());
      return json(200, {
        result: { kind: 'done', written: 1, same: 0, kept: 0, held: [], missing: [] },
        status: { allowed: true, auto: true, lastUpdated: null, lastFailed: null, held: [] },
        rates: server.exchangeRates,
      }, n);
    }
    if (req.path === 'mutate') {
      const action = req.action;
      const args = req.args ?? {};
      if (action === 'createTag') {
        const id = String(args.id);
        if (refused.has(String(args.name))) return json(400, { error: { message: 'no' } });
        server.tags.push({ id, name: String(args.name) });
        const n = ++seq; snapshots.set(n, clone());
        return json(200, clone(), n);
      }
      if (action === 'createScheduled') {
        const id = String(args.id);
        if (refused.has(String(args.name))) return json(400, { error: { message: 'no' } });
        server.scheduled.push({
          id, ledgerId: 'personal', name: String(args.name), type: String(args.type), amount: Number(args.amount),
          frequency: String(args.frequency), dayOfMonth: Number(args.dayOfMonth), accountId: String(args.accountId),
          account: '', autoPost: args.autoPost ? 1 : 0, nextRun: '', lastRun: '', startDate: String(args.startDate),
        } as ScheduledTemplate);
        const n = ++seq; snapshots.set(n, clone());
        return json(200, clone(), n);
      }
      if (action === 'generateDueScheduled') {
        const n = ++seq; snapshots.set(n, clone());
        return json(200, clone(), n);
      }
      return json(400, { error: { message: 'unknown' } });
    }
    return json(404, { error: { message: 'no route' } });
  };

  // The test's work: the things the page does.
  let n = 0;
  const tagId = () => `t${++n}`;
  /** A tag's id is the time it was made: no two in the same millisecond. */
  let clock = Date.parse('2026-12-22T12:00:00');
  const tick = () => setSystemTime(new Date(++clock));
  const launchSave = (refuse: boolean, how: 'optimistic' | 'form') => {
    const id = tagId();
    const name = `n-${id}`;
    if (refuse) refused.add(name);
    tick();
    active++;
    if (how === 'optimistic') {
      const { synced } = useFinanceStore.getState().createTag({ name });
      void synced.finally(() => { active--; });
    } else {
      void trySync('createTag', { id, ledgerId: 'personal', name, color: null }).finally(() => { active--; });
    }
  };
  const launchFocus = () => { window.dispatchEvent(new window.Event('focus')); };
  const launchUpload = (fail: boolean) => {
    const name = `r-${++n}.jpg`;
    if (fail) failUploads.add(name);
    active++;
    void useFinanceStore.getState().uploadAttachments('txn-1', [new File(['x'], name, { type: 'image/jpeg' })]).finally(() => { active--; });
  };
  const launchRates = () => {
    active++;
    void refreshRatesNow().finally(() => { active--; });
  };
  const launchScheduled = () => {
    active++;
    const { synced } = useFinanceStore.getState().createScheduled({ name: 'Rent', amount: 50, accountId: 'chk', startDate: '2026-10-22', dayOfMonth: 22 });
    void synced.finally(() => { active--; });
  };

  // A fixed supply of each kind, in a shuffled order, then two more focus reads at the end.
  const todo: (() => void)[] = [
    ...Array.from({ length: 5 }, () => () => launchSave(false, 'optimistic')),
    ...Array.from({ length: 9 }, () => () => launchSave(next() < 0.4, next() < 0.5 ? 'optimistic' : 'form')),
    ...Array.from({ length: 5 }, () => () => launchFocus()),
    ...Array.from({ length: 3 }, () => () => launchUpload(false)),
    ...Array.from({ length: 2 }, () => () => launchUpload(true)),
    ...Array.from({ length: 3 }, () => () => launchRates()),
    () => launchScheduled(),
  ];
  for (let i = todo.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [todo[i], todo[j]] = [todo[j], todo[i]];
  }

  let lastState = -1;
  let lastRates = -1;
  const shownTags = new Set<string>();
  const shownScheduled = new Set<string>();
  /** What the screen says, and whether that is a state it was ever past. */
  const observe = () => {
    const { state, rates } = _shownForTests();
    const s = useFinanceStore.getState();
    if (state) {
      expect(state.seq).toBeGreaterThanOrEqual(lastState);
      lastState = state.seq;
      const snap = snapshots.get(state.seq)!;
      expect(s.attachments.map((a) => a.id)).toEqual(snap.attachments.map((a) => a.id));
      for (const t of snap.tags) shownTags.add(t.name);
      for (const name of shownTags) expect(s.tags.map((t) => t.name)).toContain(name);
      for (const item of snap.scheduled) shownScheduled.add(item.id);
      for (const id of shownScheduled) expect(s.scheduled.map((x) => x.id)).toContain(id);
    }
    if (rates) {
      expect(rates.seq).toBeGreaterThanOrEqual(lastRates);
      lastRates = rates.seq;
      expect(s.exchangeRates.map((r) => r.rate)).toEqual(snapshots.get(rates.seq)!.exchangeRates.map((r) => r.rate));
    }
  };
  const flush = () => act(() => Bun.sleep(1));

  const drain = async () => {
    let idle = 0;
    for (let guard = 0; guard < 4000; guard++) {
      const choices: (() => Promise<void>)[] = [];
      if (todo.length > 0) choices.push(async () => { todo.shift()!(); await flush(); });
      if (pending.length > 0) choices.push(async () => {
        const at = Math.floor(next() * pending.length);
        const req = pending.splice(at, 1)[0];
        sent.push({ action: req.action, id: req.args?.id === undefined ? undefined : String(req.args.id), upload: req.fileName });
        answered.push({ req, res: handle(req) });
        await flush();
      });
      if (answered.length > 0) choices.push(async () => {
        const at = Math.floor(next() * answered.length);
        const { req, res } = answered.splice(at, 1)[0];
        req.resolve(res);
        await flush();
        observe();
      });
      if (choices.length === 0) {
        // A read held back while a save was unanswered is asked a moment after it.
        if (active === 0 && ++idle > 5) break;
        await flush();
        continue;
      }
      idle = 0;
      await choices[Math.floor(next() * choices.length)]();
    }
    expect([todo.length, pending.length, answered.length, active]).toEqual([0, 0, 0, 0]);
  };

  await dom.render(<StoreHydration />);
  await drain();
  // A last read settles a refused change that was shown as if saved.
  launchFocus();
  await drain();

  const snap = snapshots.get(seq)!;
  const s = useFinanceStore.getState();
  expect(s.tags.map((t) => ({ id: t.id, name: t.name })).sort((a, b) => a.id.localeCompare(b.id))).toEqual(snap.tags.sort((a, b) => a.id.localeCompare(b.id)));
  expect(s.attachments.map((a) => a.id)).toEqual(snap.attachments.map((a) => a.id));
  expect(s.scheduled.map((x) => [x.id, x.dayOfMonth])).toEqual(snap.scheduled.map((x) => [x.id, x.dayOfMonth] as never));
  expect(s.exchangeRates.map((r) => r.rate)).toEqual(snap.exchangeRates.map((r) => r.rate));

  // No save was sent twice; each was sent once. One due scheduled save makes one due run.
  const saves = sent.filter((x) => x.action === 'createTag' && x.id);
  expect(new Set(saves.map((x) => x.id)).size).toBe(saves.length);
  expect(saves).toHaveLength(5 + 9);
  const uploads = sent.filter((x) => x.upload);
  expect(new Set(uploads.map((x) => x.upload)).size).toBe(uploads.length);
  expect(uploads).toHaveLength(5);
  // The page's own on opening, and that one.
  expect(sent.filter((x) => x.action === 'generateDueScheduled')).toHaveLength(2);
  expect(snap.scheduled).toHaveLength(1);
  expect(snap.tags.length + snap.attachments.length + snap.scheduled.length).toBeGreaterThan(0);
});
