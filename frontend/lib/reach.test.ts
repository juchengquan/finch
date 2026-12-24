// The reach bar's state, and the try-again it starts.

import { afterEach, expect, spyOn, test } from 'bun:test';
import { _setWaitsForTests, isGatewayError, useReach, whenReachableAgain } from './reach';

afterEach(() => _setWaitsForTests(null));

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a gateway that could not reach the server; a 503 is the server’s own answer', () => {
  expect([502, 504].map(isGatewayError)).toEqual([true, true]);
  expect([200, 409, 500, 503].map(isGatewayError)).toEqual([false, false, false, false]);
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

test('it asks only while someone listens, also one that comes later', async () => {
  _setWaitsForTests({ askAgainMs: 20 });
  const set = spyOn(globalThis, 'setInterval');
  const clear = spyOn(globalThis, 'clearInterval');
  try {
    useReach.getState().lost();
    expect(set).toHaveBeenCalledTimes(0);
    let tried = 0;
    const stop = whenReachableAgain(() => tried++);
    await pause(50);
    expect(tried).toBeGreaterThanOrEqual(1);
    stop();
    expect([set.mock.calls.length, clear.mock.calls.length]).toEqual([1, 1]);
  } finally {
    set.mockRestore();
    clear.mockRestore();
  }
});
