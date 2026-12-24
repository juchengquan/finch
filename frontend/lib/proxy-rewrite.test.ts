import { expect, test } from 'bun:test';
import { NextRequest } from 'next/server';
import { CONFIGURED_BASE_PATH } from '@/shared/base-path';
import { proxy } from '@/proxy';

// The production proxy rewrites Tailscale's stripped path back under the base
// path. The query string must survive the rewrite, or a page loses what it was opened for.
test('the base-path rewrite keeps the query string', () => {
  const cases = [
    ['/?tab=all', CONFIGURED_BASE_PATH, '?tab=all'],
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
