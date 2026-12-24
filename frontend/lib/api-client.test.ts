import { afterEach, beforeEach, test, expect } from 'bun:test';
import { API_VERSION } from '@/shared/api/version';
import { asFinch, finchAnswer, ForeignAnswer } from './answer.fixtures';
import { _forgetRequestsForTests, callApi, fetchLedgerNotice, fetchState, mutate, mutateWithOutcome, uploadAttachment, workOnItsWay } from './api-client';
import { isOutdated, useOutdated } from './outdated';
import { _setWaitsForTests, useReach, whenReachableAgain } from './reach';

let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  _forgetRequestsForTests();
  _setWaitsForTests(null);
  useOutdated.setState({ outdated: false });
});

let fetchCalls = 0;
function stubFetch(headers: Record<string, string>): void {
  fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return finchAnswer(JSON.stringify({ transactions: [] }), { status: 200, headers });
  }) as unknown as typeof fetch;
}

test('mutateWithOutcome carries the count from the response header', async () => {
  stubFetch({ 'x-finch-count': '3' });
  const out = await mutateWithOutcome('copyTags', { fromLedgerId: 'a', toLedgerId: 'b' });
  expect(fetchCalls).toBe(1);
  expect(out.count).toBe(3);
  expect(out.state).toEqual({ transactions: [] } as never);
});

test('mutateWithOutcome leaves count undefined when the action reports none', async () => {
  stubFetch({});
  const out = await mutateWithOutcome('addTransaction', { ledgerId: 'personal', merchant: 'x', date: '2026-01-01', amount: -5 });
  expect(fetchCalls).toBe(1);
  expect(out.count).toBeUndefined();
});

test('mutateWithOutcome carries the entry an add created from the response header', async () => {
  stubFetch({ 'x-finch-entry-id': 'entry-1' });
  const out = await mutateWithOutcome('addTransaction', { ledgerId: 'personal', merchant: 'x', date: '2026-01-01', amount: -5 });
  expect(fetchCalls).toBe(1);
  expect(out.entryId).toBe('entry-1');
});

test('mutateWithOutcome leaves entryId undefined when nothing was created', async () => {
  stubFetch({});
  const out = await mutateWithOutcome('setBackupRetention', { retention: 7 });
  expect(fetchCalls).toBe(1);
  expect(out.entryId).toBeUndefined();
});

/** What was sent, and an answer for all of it. */
function record(answer: () => Response) {
  const sent: { url: string; init: RequestInit; headers: Headers }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init, headers: new Headers(init.headers) });
    return answer();
  }) as unknown as typeof fetch;
  return sent;
}
const refusal = (status = 409, code = 'error.apiVersion') => () =>
  finchAnswer(JSON.stringify({ error: { code, params: {}, message: 'finch was updated' } }), { status });

test('every request names the version of the API: reads, uploads, and what is sent as the page closes', async () => {
  const sent = record(() => finchAnswer('{}'));
  await fetchState();
  await mutate('setAccountOrder', { accounts: [], groups: [] }, { keepalive: true });
  await uploadAttachment('t1', new File(['x'], 'r.jpg'), 'att-1');
  await callApi('DELETE /api/backups/[name]', { params: { name: 'a b/c.bak' } });
  expect(sent.map(({ headers }) => [headers.get('x-finch-api'), headers.get('x-finch-request')])).toEqual(Array(4).fill([String(API_VERSION), '1']));
  expect(sent[1].init.keepalive).toBe(true);
  expect(sent.map(({ init }) => init.method)).toEqual(['GET', 'POST', 'POST', 'DELETE']);
  expect(sent[2].headers.has('content-type')).toBe(false); // the browser writes the boundary
  expect(sent[3].url).toEndWith('/api/backups/a%20b%2Fc.bak');
});

test('a query leaves out what is empty', async () => {
  const sent = record(() => finchAnswer(''));
  await callApi('GET /api/export/transactions', { query: { ledger: 'a&b', month: '' } });
  await callApi('GET /api/export/transactions', { query: { ledger: undefined } });
  expect(sent.map(({ url }) => url.replace(/^.*\/api\//, ''))).toEqual(['export/transactions?ledger=a%26b', 'export/transactions']);
});

test('a write refused for its version is remembered, by whatever sent it', async () => {
  for (const write of [
    () => mutate('createTag', { name: 'x' }),
    () => uploadAttachment('t1', new File(['x'], 'r.jpg'), 'att-1'),
    () => fetchLedgerNotice(),
    () => callApi('POST /api/rates', {}),
  ]) {
    useOutdated.setState({ outdated: false });
    record(refusal());
    const failed = await write().then(() => null, (err: unknown) => err);
    expect(useOutdated.getState().outdated).toBe(true);
    if (failed) expect(isOutdated(failed)).toBe(true);
  }
});

test('any other refusal is not: a 409 about the ledger, or no answer at all', async () => {
  for (const [status, code] of [[409, 'error.importOverwrite.count'], [400, 'error.unknownAction']] as const) {
    record(refusal(status, code));
    const failed = await mutate('createTag', { name: 'x' }).then(() => null, (err: unknown) => err);
    expect(failed).toMatchObject({ code, status });
    expect(isOutdated(failed)).toBe(false);
  }
  record(() => { throw new TypeError('Failed to fetch'); });
  expect(isOutdated(await mutate('createTag', { name: 'x' }).catch((err: unknown) => err))).toBe(false);
  record(() => finchAnswer('<html>', { status: 409 }));
  await mutate('createTag', { name: 'x' }).catch(() => {});
  expect(useOutdated.getState().outdated).toBe(false);
});

test('a read tries again while no answer comes, and says so meanwhile', async () => {
  _setWaitsForTests({ retryDelaysMs: [0, 0] });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    if (calls < 3) throw new TypeError('Failed to fetch');
    return finchAnswer(JSON.stringify({ transactions: [] }), { status: 200 });
  }) as unknown as typeof fetch;
  const state = await fetchState();
  expect([calls, state]).toEqual([3, { transactions: [] } as never]);
  expect(useReach.getState().away).toBe(false);
});

test('a read that never answers stops after the last pause, and the bar stays', async () => {
  _setWaitsForTests({ retryDelaysMs: [0, 0] });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  // Bounded: an uncapped retry would never come back.
  const end = await Promise.race([
    fetchState().then(() => 'answered', (err: Error) => `failed: ${err.message}`),
    Bun.sleep(2000).then(() => 'still trying'),
  ]);
  expect([end, calls]).toEqual(['failed: Failed to fetch', 3]);
  expect(useReach.getState().away).toBe(true);
  // The next answer of any kind takes it back.
  globalThis.fetch = (async () => finchAnswer(JSON.stringify({ transactions: [] }), { status: 200 })) as unknown as typeof fetch;
  await fetchState();
  expect(useReach.getState().away).toBe(false);
});

test('a save is never sent twice by itself', async () => {
  _setWaitsForTests({ retryDelaysMs: [0, 0] });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  await expect(mutate('createTag', { name: 'x' })).rejects.toThrow();
  expect(calls).toBe(1);
});

test('an answer that isn’t finch’s is no answer, whatever its status; an error of finch’s own is one', async () => {
  for (const status of [200, 404, 502, 504]) {
    _setWaitsForTests({ retryDelaysMs: [0] });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return calls === 1 ? new ForeignAnswer('{"transactions":[]}', { status }) : finchAnswer('{}', { status: 503 });
    }) as unknown as typeof fetch;
    const res = await callApi('GET /api/state', {});
    expect([calls, res.status, useReach.getState().away]).toEqual([2, 503, false]);
  }
});

test('no answer of finch’s to the end: the bar stays, it is still asked again, and a save is sent once', async () => {
  for (const status of [200, 404, 502, 504]) {
    _setWaitsForTests({ retryDelaysMs: [0], askAgainMs: 20 });
    let asked = 0;
    const stop = whenReachableAgain(() => asked++);
    let calls = 0;
    globalThis.fetch = (async () => { calls += 1; return new ForeignAnswer('Bad Gateway', { status }); }) as unknown as typeof fetch;
    const failed = await fetchState().catch((err: unknown) => err);
    expect(failed).toBeInstanceOf(TypeError);
    expect(failed).not.toHaveProperty('status');
    expect([calls, useReach.getState().away]).toEqual([2, true]);
    // Nor does a save that gets one take the bar away.
    const unsaved = await mutate('createTag', { name: 'x' }).catch((err: unknown) => err);
    expect(unsaved).toBeInstanceOf(TypeError);
    expect(unsaved).not.toHaveProperty('status');
    expect([calls, useReach.getState().away]).toEqual([3, true]);
    await Bun.sleep(50);
    expect(asked).toBeGreaterThanOrEqual(1);
    stop();
  }
});

test('a file that isn’t finch’s is not taken for one: a page of the web app, say', async () => {
  _setWaitsForTests({ retryDelaysMs: [0] });
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; return new ForeignAnswer('<html>', { status: 200 }); }) as unknown as typeof fetch;
  await expect(callApi('GET /api/export', {})).rejects.toBeInstanceOf(TypeError);
  expect(calls).toBe(2);
});

test('any other failure is thrown at once, and is not the server being away', async () => {
  _setWaitsForTests({ retryDelaysMs: [0, 0] });
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; throw new DOMException('stopped', 'AbortError'); }) as unknown as typeof fetch;
  await expect(fetchState()).rejects.toThrow('stopped');
  expect([calls, useReach.getState().away]).toEqual([1, false]);
});

test('a read asked for once isn’t tried again', async () => {
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
  await expect(fetchState({ once: true })).rejects.toThrow('Failed to fetch');
  expect([calls, useReach.getState().away]).toEqual([1, true]);
});

/** A server that takes the request and never answers. As fetch does, it stops when told to. */
function hangs(): { calls: () => number; dropped: () => number } {
  let calls = 0;
  let dropped = 0;
  globalThis.fetch = ((_: unknown, init?: RequestInit) => new Promise((_resolve, reject) => {
    calls += 1;
    init?.signal?.addEventListener('abort', () => { dropped += 1; reject(new DOMException('aborted', 'AbortError')); });
  })) as unknown as typeof fetch;
  return { calls: () => calls, dropped: () => dropped };
}

test('a read that hangs is dropped, tried again, and counts as no answer', async () => {
  _setWaitsForTests({ retryDelaysMs: [0, 0], readLimitMs: 20 });
  const server = hangs();
  const failed = await Promise.race([fetchState().catch((err: unknown) => err), Bun.sleep(2000)]);
  expect(failed).toBeInstanceOf(TypeError); // said as "finch didn't answer" (use-error-text.ts)
  expect([server.calls(), server.dropped(), useReach.getState().away]).toEqual([3, 3, true]);
});

/** An answer whose body comes in `pieces`, one every `every` ms; then it ends, breaks off, or
 *  never says anything again. As with fetch, stopping the request breaks the body. */
function inPieces(pieces: string[], every: number, end: 'ends' | 'breaks' | 'stalls') {
  let calls = 0;
  let dropped = 0;
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    calls += 1;
    return finchAnswer(new ReadableStream({
      async start(c) {
        let open = true;
        init?.signal?.addEventListener('abort', () => { dropped += 1; open = false; c.error(new DOMException('aborted', 'AbortError')); });
        for (const piece of pieces) { await Bun.sleep(every); if (open) c.enqueue(new TextEncoder().encode(piece)); }
        if (open && end === 'ends') c.close();
        if (open && end === 'breaks') c.error(new Error('connection reset'));
      },
    }), { status: 200, headers: { 'content-type': 'application/json', 'x-finch-count': '3' } });
  }) as unknown as typeof fetch;
  return { calls: () => calls, dropped: () => dropped };
}
/** What came of it, within 2 s. */
const outcome = (asked: Promise<unknown>) => Promise.race([asked.then(() => 'answered', (err: unknown) => err), Bun.sleep(2000).then(() => 'still waiting')]);
const PIECES = ['{"trans', 'actions"', ':', '[]}'];

test('an answer that keeps coming is kept whole, however long it takes', async () => {
  _setWaitsForTests({ retryDelaysMs: [], readLimitMs: 60 });
  const server = inPieces(PIECES, 30, 'ends');
  const started = Date.now();
  expect(await fetchState()).toEqual({ transactions: [] } as never);
  expect(Date.now() - started).toBeGreaterThan(60);
  expect([server.calls(), server.dropped()]).toEqual([1, 0]);
});

test('an answer that stalls or breaks off halfway is no answer, for any read of a page', async () => {
  for (const end of ['stalls', 'breaks'] as const) {
    for (const ask of [() => fetchState(), () => callApi('GET /api/backups', {}), () => callApi('GET /api/rates', {})]) {
      _setWaitsForTests({ retryDelaysMs: [0], readLimitMs: 40 });
      const server = inPieces(PIECES.slice(0, 2), 5, end);
      expect(await outcome(ask())).toBeInstanceOf(TypeError);
      expect([end, server.calls(), useReach.getState().away]).toEqual([end, 2, true]);
      expect(server.dropped()).toBe(end === 'stalls' ? 2 : 0);
    }
  }
});

test('the bar waits for the whole answer, and one with an error or no body is an answer too', async () => {
  _setWaitsForTests({ retryDelaysMs: [], readLimitMs: 200 });
  useReach.getState().lost();
  inPieces(PIECES, 20, 'ends');
  const read = fetchState();
  await Bun.sleep(30); // the headers and the first piece are there
  expect(useReach.getState().away).toBe(true);
  await read;
  expect(useReach.getState().away).toBe(false);
  // The body and the headers are the server's own.
  globalThis.fetch = (async () => finchAnswer(JSON.stringify({ error: { message: 'busy' } }), { status: 503, headers: { 'x-finch-count': '3' } })) as unknown as typeof fetch;
  const refused = await callApi('GET /api/state', {});
  expect([refused.status, refused.ok, (refused as unknown as Response).headers.get('x-finch-count'), await refused.json()]).toEqual([503, false, '3', { error: { message: 'busy' } }] as never);
  globalThis.fetch = (async () => finchAnswer(null, { status: 204 })) as unknown as typeof fetch;
  expect((await callApi('GET /api/state', {})).status).toBe(204);
});

test('a save whose answer stalls is neither dropped nor sent again, and doesn’t take the bar away', async () => {
  _setWaitsForTests({ retryDelaysMs: [0], readLimitMs: 20 });
  useReach.getState().lost();
  const server = inPieces(PIECES.slice(0, 1), 5, 'stalls');
  const said = await Promise.race([mutate('createTag', { name: 'x' }).catch((err: unknown) => err), Bun.sleep(100).then(() => 'still waiting')]);
  expect([said, server.calls(), server.dropped(), useReach.getState().away]).toEqual(['still waiting', 1, 0, true]);
});

test('a file takes as long as it takes, and one that breaks off isn’t asked for again', async () => {
  _setWaitsForTests({ retryDelaysMs: [0], readLimitMs: 20 });
  const slow = inPieces(PIECES, 50, 'ends');
  const file = await callApi('GET /api/export', {});
  expect([await file.arrayBuffer().then((b) => b.byteLength), slow.calls(), slow.dropped()]).toEqual([PIECES.join('').length, 1, 0]);
  const broken = inPieces(PIECES.slice(0, 1), 5, 'breaks');
  expect(await outcome(callApi('GET /api/export', {}).then((res) => res.arrayBuffer()))).toBeInstanceOf(Error);
  expect(broken.calls()).toBe(1);
});

test('a save that hangs is not dropped, nor is a file the server is still making', async () => {
  _setWaitsForTests({ retryDelaysMs: [0], readLimitMs: 10 });
  for (const ask of [
    () => mutate('createTag', { name: 'x' }),
    () => uploadAttachment('t', new File(['a'], 'a.jpg'), 'att-1'),
    () => callApi('GET /api/export', {}),
  ]) {
    const server = hangs();
    void ask().catch(() => {});
    await Bun.sleep(60);
    expect([server.calls(), server.dropped(), useReach.getState().away]).toEqual([1, 0, false]);
  }
});

/** A server where a save takes until `answer`, and `/api/health` does what the test says. */
function whileSaving(health: 'answers' | 'hangs') {
  const saves: ((r: Response) => void)[] = [];
  const asked: string[] = [];
  let now = 0;
  let most = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method} ${url.replace(/^.*\/api\//, '')}`);
    if (init?.method !== 'GET') return new Promise<Response>((resolve) => { saves.push(resolve); });
    most = Math.max(most, ++now);
    try {
      if (health === 'hangs') await new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      return finchAnswer('{}', { status: 200 });
    } finally {
      now -= 1;
    }
  }) as unknown as typeof fetch;
  return {
    reads: () => asked.filter((a) => a.startsWith('GET')),
    sent: () => asked.filter((a) => !a.startsWith('GET')).length,
    most: () => most,
    answerOne: () => saves.shift()?.(finchAnswer('{"transactions":[]}', { status: 200 })),
    answer: async () => { for (const save of saves.splice(0)) save(finchAnswer('{"transactions":[]}', { status: 200 })); await Bun.sleep(1); },
  };
}

test('saves that hang: one read at a time finds out that the server is away, and they are left alone', async () => {
  // One that was answered leaves nothing behind that these would wait for.
  const earlier = whileSaving('answers');
  const done = mutate('createTag', { name: 'x' });
  await Bun.sleep(1);
  await earlier.answer();
  await done;
  _setWaitsForTests({ saveQuietMs: 100, readLimitMs: 150, retryDelaysMs: [0] });
  const server = whileSaving('hangs');
  const saves = [mutate('createTag', { name: 'x' }), uploadAttachment('t', new File(['a'], 'a.jpg'), 'att-1')];
  await Bun.sleep(170);
  expect([server.reads(), useReach.getState().away]).toEqual([['GET health'], false]);
  await Bun.sleep(250);
  expect([server.most(), server.sent(), useReach.getState().away]).toEqual([1, 2, true]);
  await server.answer();
  await Promise.all(saves);
  expect(useReach.getState().away).toBe(false);
  // The read that was still waiting then doesn't bring the bar back.
  // And nothing more is asked once they are answered.
  await Bun.sleep(200);
  const reads = server.reads().length;
  await Bun.sleep(200);
  expect([server.reads().length, useReach.getState().away]).toEqual([reads, false]);
});

test('a save that is only slow raises no bar, and a fast one asks nothing', async () => {
  _setWaitsForTests({ saveQuietMs: 20, readLimitMs: 30 });
  const slow = whileSaving('answers');
  const save = mutate('createTag', { name: 'x' });
  await Bun.sleep(70);
  // It goes on looking: the server can freeze later.
  expect(slow.reads().length).toBeGreaterThanOrEqual(2);
  expect(useReach.getState().away).toBe(false);
  await slow.answer();
  await save;
  const fast = whileSaving('answers');
  for (let i = 0; i < 8; i++) {
    const one = mutate('createTag', { name: 'x' });
    await Bun.sleep(5);
    await fast.answer();
    await one;
  }
  // Also when there is always one under way.
  _setWaitsForTests({ saveQuietMs: 200, readLimitMs: 30 });
  for (let i = 0; i < 25; i++) {
    const one = mutate('createTag', { name: 'x' });
    const two = Bun.sleep(15).then(() => fast.answerOne());
    if (i > 0) await two;
    void one;
  }
  await fast.answer();
  await Bun.sleep(30);
  expect([fast.sent(), fast.reads()]).toEqual([33, []]);
});

test('two saves that hang get one read between them', async () => {
  _setWaitsForTests({ saveQuietMs: 200, readLimitMs: 1000 });
  const server = whileSaving('answers');
  const first = mutate('createTag', { name: 'x' });
  await Bun.sleep(60);
  const second = mutate('createTag', { name: 'y' });
  await Bun.sleep(250); // 310 ms: the first look was at 200, the next is due at 400
  expect(server.reads()).toEqual(['GET health']);
  await server.answer();
  await Promise.all([first, second]);
});

test('nothing is asked beside a read that is on its way already', async () => {
  _setWaitsForTests({ saveQuietMs: 20, readLimitMs: 60, retryDelaysMs: [] });
  const server = whileSaving('hangs');
  const save = mutate('createTag', { name: 'x' });
  const read = callApi('GET /api/rates', {}).catch(() => {});
  await Bun.sleep(45);
  expect(server.reads()).toEqual(['GET rates']);
  await read;
  await server.answer();
  await save;
});

test('a download that takes long doesn’t count as a read that finds out', async () => {
  _setWaitsForTests({ saveQuietMs: 30, readLimitMs: 30 });
  const server = whileSaving('hangs');
  void callApi('GET /api/export', {}).catch(() => {});
  const save = mutate('createTag', { name: 'x' });
  await Bun.sleep(150);
  expect([server.reads().includes('GET health'), useReach.getState().away]).toEqual([true, true]);
  await server.answer();
  await save;
});

test('nor does a read in one of its pauses: nothing of it is on its way', async () => {
  _setWaitsForTests({ saveQuietMs: 30, readLimitMs: 30, retryDelaysMs: [60_000] });
  globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
  void callApi('GET /api/rates', {}).catch(() => {});
  await Bun.sleep(5);
  // The server answered something else, so the bar went. Then it freezes during a save.
  useReach.getState().back();
  const server = whileSaving('hangs');
  const save = mutate('createTag', { name: 'x' });
  await Bun.sleep(150);
  expect([server.reads().includes('GET health'), useReach.getState().away]).toEqual([true, true]);
  await server.answer();
  await save;
});

test('work is on its way: a change until it is answered, and a file until its answer begins', async () => {
  const tick = () => Bun.sleep(5);
  let give!: (res: Response | Error) => void;
  globalThis.fetch = (() => new Promise<Response>((done, fail) => { give = (res) => (res instanceof Error ? fail(res) : done(asFinch(res))); })) as unknown as typeof fetch;
  for (const [route, counts] of [
    ['POST /api/backups', true], ['GET /api/export', true], ['GET /api/export/transactions', true], ['GET /api/export/report', true],
    ['GET /api/backups', false], ['GET /api/state', false],
  ] as const) for (const [how, answer] of [
    ['well', () => new Response('{}')], ['with an error', () => new Response('{"error":{"message":"no"}}', { status: 500 })], ['not at all', () => new TypeError('Failed to fetch')],
  ] as const) {
    const asked = callApi(route as 'GET /api/export', { once: true, body: {} } as never).catch(() => {});
    await tick();
    expect([route, how, workOnItsWay()]).toEqual([route, how, counts]);
    give(answer());
    await asked;
    expect([route, how, workOnItsWay()]).toEqual([route, how, false]);
  }
  // The rest of a file can take long, or never be read. Its body comes as it was sent.
  const sent = new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('fi')) }));
  const file = callApi('GET /api/export', {});
  await tick();
  give(sent);
  expect([(await file).body === sent.body, workOnItsWay()]).toEqual([true, false]);
});
