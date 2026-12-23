import { expect, test } from 'bun:test';
import { NextRequest } from 'next/server';
import { CONFIGURED_BASE_PATH } from '@/shared/base-path';
import { API_VERSION } from '@/shared/api/version';
import { proxy } from '@/proxy';

// The production proxy rewrites Tailscale's stripped path back under the base
// path. The query string must survive the rewrite or the API routes lose their
// filters (export?withAttachments=1, transaction queries, ledgerId).
test('the base-path rewrite keeps the query string', () => {
  const cases = [
    ['/api/export?withAttachments=1', `${CONFIGURED_BASE_PATH}/api/export`, '?withAttachments=1'],
    ['/accounts/abc?ledgerId=family', `${CONFIGURED_BASE_PATH}/accounts/abc`, '?ledgerId=family'],
  ] as const;
  for (const [path, expectedPath, expectedSearch] of cases) {
    const res = proxy(new NextRequest(`http://localhost:3000${path}`, { method: 'GET' }));
    const rewrite = res.headers.get('x-middleware-rewrite');
    expect(rewrite).toBeTruthy();
    const url = new URL(rewrite!);
    expect(url.pathname).toBe(expectedPath);
    expect(url.search).toBe(expectedSearch);
  }
});

test('every answer of the API names its version, a refusal too; a page does not', async () => {
  const answered = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) => proxy(new NextRequest(`http://localhost:3000${path}`, init));
  const version = String(API_VERSION);
  for (const path of ['/api/state', `${CONFIGURED_BASE_PATH}/api/export?withAttachments=1`, '/api/no-such-route']) {
    expect(answered(path).headers.get('x-finch-api')).toBe(version);
  }
  const noHeader = answered('/api/mutate', { method: 'POST' });
  expect([noHeader.status, noHeader.headers.get('x-finch-api')]).toEqual([403, version]);
  const older = answered('/api/mutate', { method: 'POST', headers: { 'x-finch-request': '1', 'x-finch-api': '0' }, body: '{' });
  expect([older.status, older.headers.get('x-finch-api')]).toEqual([409, version]);
  expect(await older.json()).toMatchObject({ error: { code: 'error.apiVersion', params: {}, message: expect.stringContaining('version 0') } });
  expect(answered('/accounts').headers.get('x-finch-api')).toBeNull();
});
