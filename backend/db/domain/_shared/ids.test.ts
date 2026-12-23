import { test, expect, spyOn } from 'bun:test';
import { newId, withIdSource, countingIds } from '@/shared/ids';

// Within one millisecond the timestamp separates nothing, so the random suffix
// is the only defence against a duplicate PRIMARY KEY. Seeding writes many ids
// in the same millisecond; on the old 4-character suffix this collided in CI
// (`UNIQUE constraint failed: categories.id` from ensureSystemCategories).
test('newId: 100_000 ids minted in one millisecond are all distinct', () => {
  const now = spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  try {
    const ids = new Set<string>();
    for (let i = 0; i < 100_000; i++) ids.add(newId('cat'));
    expect(ids.size).toBe(100_000);
  } finally {
    now.mockRestore();
  }
});

// Same shape as FinchCore's Entries.newId: prefix-<ms base36>-<12 hex>.
test('newId: prefix, base-36 timestamp, 12-hex-character random suffix', () => {
  for (let i = 0; i < 1000; i++) {
    expect(newId('cat')).toMatch(/^cat-[0-9a-z]+-[0-9a-f]{12}$/);
  }
});

// The parity-fixture export mints ids from a counter so two exports match.
test('withIdSource: counting ids keep the shape, then random ids come back, even after a throw', async () => {
  const minted = await withIdSource(countingIds(Date.parse('2026-06-14T00:00:00Z')), async () => [newId('p'), newId('e')]);
  expect(minted).toEqual(['p-mqd0phc0-000000000001', 'e-mqd0phc0-000000000002']);
  for (const id of minted) expect(id).toMatch(/^[a-z]+-[0-9a-z]+-[0-9a-f]{12}$/);

  await expect(withIdSource(countingIds(0), async () => { throw new Error('boom'); })).rejects.toThrow('boom');
  const a = newId('p');
  expect(a).not.toMatch(/-0{11}1$/);
  expect(a).not.toBe(newId('p'));
});

test('withIdSource: nesting throws, and leaves the outer source in place', async () => {
  await withIdSource(countingIds(0), async () => {
    await expect(withIdSource(countingIds(0), async () => newId('p'))).rejects.toThrow(/already/);
    expect(newId('p')).toBe('p-0-000000000001');
  });
});
