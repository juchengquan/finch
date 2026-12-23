import { afterEach, beforeEach, test, expect } from 'bun:test';
import { API_VERSION } from '@/shared/api/version';
import { callApi, fetchLedgerNotice, fetchState, mutate, mutateWithOutcome, uploadAttachment } from './api-client';
import { isOutdated, useOutdated } from './outdated';
import { _setWaitsForTests, useReach, whenReachableAgain } from './reach';

let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  _setWaitsForTests(null);
  useOutdated.setState({ outdated: false });
});

let fetchCalls = 0;
function stubFetch(headers: Record<string, string>): void {
  fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ transactions: [] }), { status: 200, headers });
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
  new Response(JSON.stringify({ error: { code, params: {}, message: 'finch was updated' } }), { status });

test('every request names the version of the API: reads, uploads, and what is sent as the page closes', async () => {
  const sent = record(() => new Response('{}'));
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
  const sent = record(() => new Response(''));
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
  record(() => new Response('<html>', { status: 409 }));
  await mutate('createTag', { name: 'x' }).catch(() => {});
  expect(useOutdated.getState().outdated).toBe(false);
});

test('a read tries again while no answer comes, and says so meanwhile', async () => {
  _setWaitsForTests({ retryDelaysMs: [0, 0] });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    if (calls < 3) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({ transactions: [] }), { status: 200 });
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
  globalThis.fetch = (async () => new Response(JSON.stringify({ transactions: [] }), { status: 200 })) as unknown as typeof fetch;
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

test('a 502 is no answer, a 503 is the server’s own', async () => {
  _setWaitsForTests({ retryDelaysMs: [0] });
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('{}', { status: calls === 1 ? 502 : 503 });
  }) as unknown as typeof fetch;
  const res = await callApi('GET /api/state', {});
  expect([calls, res.status]).toEqual([2, 503]);
});

test('a gateway error to the end is no answer: the bar stays, and it is still asked again', async () => {
  for (const status of [502, 504]) {
    _setWaitsForTests({ retryDelaysMs: [0], askAgainMs: 20 });
    let asked = 0;
    const stop = whenReachableAgain(() => asked++);
    let calls = 0;
    globalThis.fetch = (async () => { calls += 1; return new Response('Bad Gateway', { status }); }) as unknown as typeof fetch;
    expect(await fetchState().catch((err: { status?: number }) => err.status)).toBe(status);
    expect([calls, useReach.getState().away]).toEqual([2, true]);
    // Nor does a save that gets one take the bar away.
    expect(await mutate('createTag', { name: 'x' }).catch((err: { status?: number }) => err.status)).toBe(status);
    expect([calls, useReach.getState().away]).toEqual([3, true]);
    await Bun.sleep(50);
    expect(asked).toBeGreaterThanOrEqual(1);
    stop();
  }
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

test('an answer that begins in time is read to its end, however long that takes', async () => {
  _setWaitsForTests({ retryDelaysMs: [], readLimitMs: 30 });
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    signal = init?.signal;
    return new Response(new ReadableStream({
      async start(c) { await Bun.sleep(80); c.enqueue(new TextEncoder().encode('{"transactions":[]}')); c.close(); },
    }));
  }) as unknown as typeof fetch;
  expect(await fetchState()).toEqual({ transactions: [] } as never);
  expect(signal?.aborted).toBe(false);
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
