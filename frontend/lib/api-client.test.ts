import { afterEach, beforeEach, test, expect } from 'bun:test';
import { mutateWithOutcome } from './api-client';

let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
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
  const out = await mutateWithOutcome('addTransaction', {});
  expect(fetchCalls).toBe(1);
  expect(out.count).toBeUndefined();
});

test('mutateWithOutcome carries the entry an add created from the response header', async () => {
  stubFetch({ 'x-finch-entry-id': 'entry-1' });
  const out = await mutateWithOutcome('addTransaction', {});
  expect(fetchCalls).toBe(1);
  expect(out.entryId).toBe('entry-1');
});

test('mutateWithOutcome leaves entryId undefined when nothing was created', async () => {
  stubFetch({});
  const out = await mutateWithOutcome('setBackupRetention', { retention: 7 });
  expect(fetchCalls).toBe(1);
  expect(out.entryId).toBeUndefined();
});
