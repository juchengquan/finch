import { afterEach, test, expect } from 'bun:test';
import { mutateWithOutcome } from './api-client';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(headers: Record<string, string>): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ transactions: [] }), { status: 200, headers })) as unknown as typeof fetch;
}

test('mutateWithOutcome carries the count from the response header', async () => {
  stubFetch({ 'x-finch-count': '3' });
  const out = await mutateWithOutcome('copyTags', { fromLedgerId: 'a', toLedgerId: 'b' });
  expect(out.count).toBe(3);
  expect(out.state).toEqual({ transactions: [] } as never);
});

test('mutateWithOutcome leaves count undefined when the action reports none', async () => {
  stubFetch({});
  const out = await mutateWithOutcome('addTransaction', {});
  expect(out.count).toBeUndefined();
});

test('mutateWithOutcome carries the entry an add created from the response header', async () => {
  stubFetch({ 'x-finch-entry-id': 'entry-1' });
  const out = await mutateWithOutcome('addTransaction', {});
  expect(out.entryId).toBe('entry-1');
});

test('mutateWithOutcome leaves entryId undefined when nothing was created', async () => {
  stubFetch({});
  const out = await mutateWithOutcome('setBackupRetention', { retention: 7 });
  expect(out.entryId).toBeUndefined();
});
