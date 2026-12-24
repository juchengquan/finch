import { expect, test } from 'bun:test';
import { finchAnswer } from '@/lib/answer.fixtures';

test('ledger-notice is POST only', async () => {
  const route = await import('@/backend/api/ledger-notice/route');
  expect('GET' in route).toBe(false);
  expect(typeof route.POST).toBe('function');
  const res = await route.POST();
  expect(res.status).toBe(200);
  expect(await res.json()).toHaveProperty('notice');
});

test('fetchLedgerNotice sends POST', async () => {
  const { fetchLedgerNotice } = await import('@/lib/api-client');
  const original = globalThis.fetch;
  const seen: { url?: string; method?: string } = {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.url = String(input);
    seen.method = init?.method;
    return finchAnswer(JSON.stringify({ notice: null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    expect(await fetchLedgerNotice()).toBeNull();
  } finally {
    globalThis.fetch = original;
  }
  expect(seen.method).toBe('POST');
  expect(seen.url).toMatch(/\/api\/ledger-notice$/);
});
