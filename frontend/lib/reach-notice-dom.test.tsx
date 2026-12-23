// The quiet bar: it shows while the server can't be reached, and goes by itself.

import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { ReachNotice } from '@/components/reach-notice';
import { _setWaitsForTests, useReach } from './reach';
import { setupDom } from './dom.fixtures';

const dom = setupDom();
afterEach(() => _setWaitsForTests(null));

const shown = () => document.querySelector('[data-slot="reach-notice"]') !== null;

test('nothing while the server answers', async () => {
  await dom.render(<ReachNotice />);
  expect(shown()).toBe(false);
});

test('a line while it can’t be reached, gone when it can', async () => {
  _setWaitsForTests({ askAgainMs: 60_000 });
  await dom.render(<ReachNotice />);
  await act(async () => useReach.getState().lost());
  expect(shown()).toBe(true);
  expect(document.body.textContent).toContain("finch can't be reached");
  await act(async () => useReach.getState().back());
  expect(shown()).toBe(false);
});
