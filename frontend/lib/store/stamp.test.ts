// The order rule on its own: whatever order the server's answers arrive in, the store never
// goes back, and it ends on the newest.

import { afterEach, expect, test } from 'bun:test';
import { _resetStampsForTests, applyExchangeRates, applyServerState } from './hydrate';
import { useFinanceStore } from './index';

const tag = (name: string) => ({ id: name, ledgerId: 'personal', name, color: null });
const state = (tags: string[]) => ({ tags: tags.map(tag) });
const names = () => useFinanceStore.getState().tags.map((t) => t.name);

afterEach(() => {
  _resetStampsForTests();
  useFinanceStore.setState({ tags: [], exchangeRates: [] });
});

/** A small seeded generator, so a failure can be run again. */
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}
function shuffled<T>(items: T[], next: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  test(`answers in any order, some twice: never back, and the newest in the end (seed ${seed})`, () => {
    const next = random(seed);
    // The server handles one request at a time, each adding a row: its numbers follow.
    const answers: { stamp: string; tags: string[] }[] = [];
    let tags: string[] = [];
    for (let seq = 1; seq <= 30; seq++) {
      tags = next() < 0.15 ? tags.filter((t) => t !== tags.at(-1)).concat(`t${seq}`) : [...tags, `t${seq}`];
      answers.push({ stamp: `srv:${seq}`, tags });
    }
    // Delivered in any order, and some twice.
    const delivered = shuffled([...answers, ...answers.filter(() => next() < 0.3)], next);
    let shown = 0;
    for (const a of delivered) {
      applyServerState(state(a.tags), a.stamp);
      const now = useFinanceStore.getState().tags.length;
      expect(now).toBeGreaterThanOrEqual(shown);
      shown = now;
    }
    expect(shown).toBe(tags.length);
  });
}

test('another server process is always taken, so the live one is never refused', () => {
  applyServerState(state(['a']), 'new:1');
  // A late answer from a process before it: taken, since one process or other is answering.
  applyServerState(state(['a', 'b']), 'old:5');
  expect(names()).toEqual(['a', 'b']);
  // The live one's next answer is taken too, and never shut out.
  applyServerState(state(['a', 'c']), 'new:2');
  expect(names()).toEqual(['a', 'c']);
  // Within one process, the numbers still hold.
  expect(applyServerState(state(['a', 'd']), 'new:2')).toBe(false);
});

test('an older server sends no stamp: its states are always taken', () => {
  applyServerState(state(['a', 'b']), 'srv:5');
  expect(applyServerState(state(['a']))).toBe(true);
  expect(names()).toEqual(['a']);
});

const rate = (r: number) => [{ date: '2026-01-01', currency: 'EUR', rate: r, source: null }];
const shownRate = () => useFinanceStore.getState().exchangeRates[0]?.rate;

test('a newer state brings its rates: an older state keeps the rates on screen', () => {
  applyServerState({ ...state(['a']), exchangeRates: rate(1) }, 'srv:1');
  applyServerState({ ...state(['a']), exchangeRates: rate(2) }, 'srv:2');
  expect(shownRate()).toBe(2);
  // Rates that came alone from a later step stay when an older state arrives after them.
  expect(applyExchangeRates(rate(9), 'srv:6')).toBe(true);
  applyServerState({ ...state(['a', 'b']), exchangeRates: rate(1) }, 'srv:5');
  expect([shownRate(), names()]).toEqual([9, ['a', 'b']]);
  // And a state at least as late as those rates brings its own.
  applyServerState({ ...state(['a', 'b']), exchangeRates: rate(3) }, 'srv:7');
  expect(shownRate()).toBe(3);
});

test('the rates alone: not older than the state or the rates on screen', () => {
  applyServerState(state(['a']), 'srv:5');
  expect(applyExchangeRates(rate(1), 'srv:4')).toBe(false);
  expect(applyExchangeRates(rate(2), 'srv:6')).toBe(true);
  expect(shownRate()).toBe(2);
  expect(applyExchangeRates(rate(1), 'srv:6')).toBe(false);
  expect(shownRate()).toBe(2);
  // A state from before the rates arrived doesn't take them back.
  applyServerState({ ...state(['a', 'b']) }, 'srv:7');
  expect(shownRate()).toBe(2);
});

test('rates from a server process before this one don’t block the new one’s', () => {
  applyServerState({ ...state(['a']), exchangeRates: rate(1) }, 'old:5');
  applyExchangeRates(rate(2), 'old:6');
  // The server restarted: its first state's rates are taken, whatever the old numbers were.
  applyServerState({ ...state(['a']), exchangeRates: rate(7) }, 'new:1');
  expect(shownRate()).toBe(7);
  // And its first rates alone are taken too.
  applyServerState({ ...state(['a']) }, 'new:2');
  applyExchangeRates(rate(8), 'new:3');
  expect(shownRate()).toBe(8);
});

test('a clock that steps back changes nothing: times aren’t compared, only process and number', () => {
  applyServerState(state(['a']), 'a1:50');
  // Another process with a tiny first number is taken; clock or start time never enters in.
  applyServerState(state(['a', 'b']), 'a2:1');
  expect(applyServerState(state(['a', 'c']), 'a2:2')).toBe(true);
  expect(names()).toEqual(['a', 'c']);
  expect(applyServerState(state(['a', 'd']), 'a2:1')).toBe(false);
});
