import { test, expect } from 'bun:test';
import { nowIso, withFixedClock } from './clock';

test('nowIso: the wall clock, as ISO-8601 UTC', () => {
  const before = Date.now();
  const t = Date.parse(nowIso());
  expect(nowIso()).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  expect(t).toBeGreaterThanOrEqual(before);
  expect(t).toBeLessThanOrEqual(Date.now());
});

// The parity-fixture export stamps a fixed time so two exports match.
test('withFixedClock: stamps the fixed time, then the wall clock comes back, even after a throw', async () => {
  expect(await withFixedClock('2026-06-14T00:00:00Z', async () => [nowIso(), nowIso()]))
    .toEqual(['2026-06-14T00:00:00.000Z', '2026-06-14T00:00:00.000Z']);
  await expect(withFixedClock('2026-06-14T00:00:00Z', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
  expect(nowIso()).not.toBe('2026-06-14T00:00:00.000Z');
  expect(Math.abs(Date.parse(nowIso()) - Date.now())).toBeLessThan(1000);
});

test('withFixedClock: nesting throws, and leaves the outer time in place', async () => {
  await withFixedClock('2026-06-14T00:00:00Z', async () => {
    await expect(withFixedClock('2030-01-01T00:00:00Z', async () => nowIso())).rejects.toThrow(/already/);
    expect(nowIso()).toBe('2026-06-14T00:00:00.000Z');
  });
});
