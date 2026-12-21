import { expect, test } from 'bun:test';
import { applyMutation } from '@/lib/db/mutate';
import { auditLedger } from './core/entries';
import { seededDb } from './core/test-utils';
import type { Exec } from './core/repo';

const count = async (exec: Exec, table: string) =>
  Number((await exec(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);

test('reset wipes every ledger and re-seeds the demo data', async () => {
  const { exec, close } = await seededDb();
  try {
    const before = {
      ledgers: await count(exec, 'ledgers'),
      accounts: await count(exec, 'accounts'),
      entries: await count(exec, 'entries'),
      tags: await count(exec, 'tags'),
    };

    // User data beyond the demo seed, across more than one ledger.
    await applyMutation(exec, 'createTag', { name: 'pre-reset tag' });
    await applyMutation(exec, 'createLedger', { id: 'temp-ledger', name: 'Temporary', base: 'USD' });
    expect(await count(exec, 'ledgers')).toBe(before.ledgers + 1);

    await applyMutation(exec, 'reset', {});

    expect(await count(exec, 'ledgers')).toBe(before.ledgers);
    expect(await count(exec, 'accounts')).toBe(before.accounts);
    expect(await count(exec, 'entries')).toBe(before.entries);
    expect(await count(exec, 'tags')).toBe(before.tags);
    expect(await exec("SELECT id FROM ledgers WHERE id = 'temp-ledger'")).toHaveLength(0);
    expect(await exec("SELECT id FROM tags WHERE name = 'pre-reset tag'")).toHaveLength(0);
    // The demo seed is back, and the books are sound.
    expect(await exec("SELECT id FROM tags WHERE id = 'tag-business'")).toHaveLength(1);
    expect(await auditLedger(exec)).toEqual([]);
  } finally {
    close();
  }
});
