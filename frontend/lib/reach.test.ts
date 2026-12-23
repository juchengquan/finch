// The reach bar's state, and the try-again it starts.

import { afterEach, expect, test } from 'bun:test';
import { _setWaitsForTests, noAnswer, useReach, whenReachableAgain } from './reach';

afterEach(() => _setWaitsForTests(null));

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('no answer: the connection failed, or a gateway could not reach it', () => {
  expect(noAnswer(new TypeError('Failed to fetch'))).toBe(true);
  expect(noAnswer(new Error('something else'))).toBe(false);
  expect(noAnswer(undefined, 502)).toBe(true);
  expect(noAnswer(undefined, 504)).toBe(true);
  // 503 is the server's own answer (a busy ledger, a stop): shown, not retried.
  expect(noAnswer(undefined, 503)).toBe(false);
  expect(noAnswer(undefined, 500)).toBe(false);
  expect(noAnswer(undefined, 200)).toBe(false);
});

test('lost says it, and back takes it back', () => {
  const { lost, back } = useReach.getState();
  lost();
  expect(useReach.getState().away).toBe(true);
  back();
  expect(useReach.getState().away).toBe(false);
});

test('while it can’t be reached, it is tried again every while, and stops when it can', async () => {
  _setWaitsForTests({ askAgainMs: 20 });
  const { lost, back } = useReach.getState();
  let tried = 0;
  const stop = whenReachableAgain(() => tried++);
  lost();
  await pause(70);
  expect(tried).toBeGreaterThanOrEqual(2);
  back();
  const after = tried;
  await pause(50);
  expect(tried).toBe(after);
  stop();
});
