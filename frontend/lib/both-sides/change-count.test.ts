// What counts as a user change (plans/2026-12-15-contract-and-versions-design.md
// §7.2), on the web's real write path: POST /api/mutate → withWrite →
// applyMutation. Only the handler's own rows count, once per action, and only
// when the origin is the user; ambient writes (the page-load
// generateDueScheduled, the budget rollover, seeding) never do. FinchCore's
// ChangeCountTests drive the same rules through Apply and FinchStore.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getServerDb, withDb, _resetServerDbForTests } from '@/backend/db/core/server';
import { applyMutation, AMBIENT_CAPABLE } from '@/backend/db/mutate';

let dir: string;
let originalDir: string | undefined;
beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-count-'));
  process.env.FINCH_DB_DIR = dir;
  _resetServerDbForTests();
});
afterEach(async () => {
  _resetServerDbForTests();
  await new Promise((r) => setTimeout(r, 10));
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  await fs.rm(dir, { recursive: true, force: true });
});

const count = () => withDb(async ({ exec }) => Number((await exec('SELECT change_count AS n FROM db_metadata'))[0].n));
const one = (sql: string) => withDb(async ({ exec }) => (await exec(sql))[0] as Record<string, unknown>);

async function post(body: Record<string, unknown>): Promise<Response> {
  const { POST } = await import('@/backend/api/mutate/route');
  return POST(new Request('http://localhost/api/mutate', { method: 'POST', body: JSON.stringify(body) }));
}

/** A recurring budget whose first period closed long ago: every write's rollover rolls it. */
async function budgetDueToRoll(): Promise<void> {
  const { id: ledgerId } = await one('SELECT id FROM ledgers ORDER BY is_default DESC LIMIT 1');
  const res = await post({ action: 'createBudget', args: { ledgerId, name: 'Rolls', amount: 100, frequency: 'monthly', startDate: '2020-01-01', isRecurring: 1, rollover: true } });
  expect(res.status).toBe(200);
}

/** A template set to add itself, due today. */
async function scheduledDue(): Promise<void> {
  const { id: ledgerId } = await one('SELECT id FROM ledgers ORDER BY is_default DESC LIMIT 1');
  const { id: accountId } = await one(`SELECT id FROM accounts WHERE ledger_id = '${ledgerId}' LIMIT 1`);
  const res = await post({ action: 'createScheduled', args: { ledgerId, name: 'Rent', amount: -10, frequency: 'monthly', dayOfMonth: 1, accountId, autoPost: true, startDate: '2026-01-01' } });
  expect(res.status).toBe(200);
}

describe('a new ledger', () => {
  test('starts at 0: seeding is not a user change', async () => {
    await getServerDb();
    expect(await count()).toBe(0);
  });
});

describe('a user write', () => {
  test('counts once, even with a budget rollover due in the same request', async () => {
    await getServerDb();
    const before = await count();
    // Creating a budget whose periods closed long ago: the same request's
    // rollover rolls it (withWrite, after the handler), and isn't counted.
    await budgetDueToRoll();
    expect((await one(`SELECT last_rolled_period AS p FROM budgets WHERE name = 'Rolls'`)).p).not.toBeNull();
    expect(await count()).toBe(before + 1);
  });

  test('one that changes nothing is not counted for the rollover its request ran', async () => {
    await getServerDb();
    await budgetDueToRoll();
    await withDb(({ exec }) => exec(`UPDATE budgets SET last_rolled_period = NULL WHERE name = 'Rolls'`));
    const before = await count();
    expect((await post({ action: 'bulkRecategorize', args: { ids: [], categoryId: null } })).status).toBe(200);
    expect((await one(`SELECT last_rolled_period AS p FROM budgets WHERE name = 'Rolls'`)).p).not.toBeNull();
    expect(await count()).toBe(before);
  });

  test('every action family counts exactly 1, preference writes included (Q16)', async () => {
    await getServerDb();
    const { id: ledgerId } = await one('SELECT id FROM ledgers ORDER BY is_default DESC LIMIT 1');
    const { id: accountId } = await one(`SELECT id FROM accounts WHERE ledger_id = '${ledgerId}' LIMIT 1`);
    const families: [string, Record<string, unknown>][] = [
      ['createAccount', { ledgerId, name: 'Wallet', type: 'cash', currency: 'USD' }],
      ['addTransaction', { ledgerId, accountId, amount: -5, merchant: 'Shop', date: '2026-06-01' }],
      ['createCategory', { ledgerId, name: 'Hobbies', type: 'expense' }],
      ['createCounterparty', { name: 'Grocer' }],
      ['createTag', { ledgerId, name: 'trip' }],
      ['createBudget', { ledgerId, name: 'Food', amount: 50 }],
      ['createLedger', { name: 'Travel', base: 'EUR' }],
      ['setDisplayCurrency', { ledgerId, currency: 'EUR' }],
      ['setMobileTabIds', { ids: ['home', 'transactions', 'budgets', 'accounts'] }],
      ['setBackupFrequency', { frequencyMs: 3_600_000 }],
    ];
    for (const [action, args] of families) {
      const before = await count();
      const res = await post({ action, args });
      expect({ action, status: res.status }).toEqual({ action, status: 200 });
      expect({ action, delta: (await count()) - before }).toEqual({ action, delta: 1 });
    }
  });

  test('adding a receipt counts once (it bypasses applyMutation)', async () => {
    await getServerDb();
    const { id } = await one(`SELECT p.id FROM postings p JOIN entries e ON e.id = p.entry_id WHERE p.account_id IS NOT NULL LIMIT 1`);
    const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\nxref\n0 3\n0000000000 65535 f\n0000000009 00000 n\n0000000055 00000 n\ntrailer<</Size 3/Root 1 0 R>>\nstartxref\n103\n%%EOF';
    const form = new FormData();
    form.append('transactionId', String(id));
    form.append('file', new File([pdf], 'receipt.pdf', { type: 'application/pdf' }));
    const before = await count();
    const { POST } = await import('@/backend/api/attachments/route');
    const res = await POST(new Request('http://localhost/api/attachments', { method: 'POST', body: form }));
    expect(res.status).toBe(200);
    expect(await count()).toBe(before + 1);
  });

  test('one that changes nothing does not count', async () => {
    await getServerDb();
    expect((await post({ action: 'generateDueScheduled', args: { today: '2026-06-01' } })).status).toBe(200);
    const before = await count();
    // Everything due is posted already: the generator writes no row.
    expect((await post({ action: 'generateDueScheduled', args: { today: '2026-06-01' } })).status).toBe(200);
    expect((await post({ action: 'bulkRecategorize', args: { ids: [], categoryId: null } })).status).toBe(200);
    expect(await count()).toBe(before);
  });

  test('one that fails is rolled back, count and all', async () => {
    await getServerDb();
    const before = await count();
    const res = await post({ action: 'addTransaction', args: { ledgerId: 'no-such-ledger', accountId: 'nope', amount: 1, merchant: 'x', date: '2026-06-01' } });
    expect(res.status).not.toBe(200);
    expect(await count()).toBe(before);
  });
});

describe('an ambient write', () => {
  test('the page-load generateDueScheduled posts what is due and counts nothing', async () => {
    await getServerDb();
    await scheduledDue();
    const before = await count();
    const entries = Number((await one('SELECT COUNT(*) AS n FROM entries')).n);
    const res = await post({ action: 'generateDueScheduled', args: { today: '2026-03-15' }, origin: 'ambient' });
    expect(res.status).toBe(200);
    expect(Number((await one('SELECT COUNT(*) AS n FROM entries')).n)).toBeGreaterThan(entries);
    expect(await count()).toBe(before);
  });

  test('the same posting as a user action counts once', async () => {
    await getServerDb();
    await scheduledDue();
    const before = await count();
    expect((await post({ action: 'generateDueScheduled', args: { today: '2026-03-15' } })).status).toBe(200);
    expect(await count()).toBe(before + 1);
  });

  test('the page load asks for it as ambient, and the client sends that', async () => {
    const src = await fs.readFile(path.join(import.meta.dir, '../../components/store-hydration.tsx'), 'utf8');
    expect(src).toMatch(/mutateWithOutcome\('generateDueScheduled', \{[^}]*\}, \{ origin: 'ambient' \}\)/);
    const { mutateBody } = await import('@/lib/mutate-body');
    expect(mutateBody('generateDueScheduled', { today: '2026-01-01' }, { origin: 'ambient' })).toEqual({
      action: 'generateDueScheduled', args: { today: '2026-01-01' }, origin: 'ambient',
    });
    expect(mutateBody('createTag', { name: 'x' })).toEqual({ action: 'createTag', args: { name: 'x' } });
    // mutate() sends that body.
    const client = await fs.readFile(path.join(import.meta.dir, '../api-client.ts'), 'utf8');
    expect(client).toContain('body: mutateBody(action, ...sending)');
  });

  test('only generateDueScheduled may be ambient', () => {
    expect([...AMBIENT_CAPABLE]).toEqual(['generateDueScheduled']);
  });
});

describe('a client cannot mark a user action ambient', () => {
  test('/api/mutate answers 400 and changes nothing', async () => {
    await getServerDb();
    const before = await count();
    const tags = Number((await one('SELECT COUNT(*) AS n FROM tags')).n);
    const res = await post({ action: 'createTag', args: { name: 'sneaky' }, origin: 'ambient' });
    expect(res.status).toBe(400);
    expect(Number((await one('SELECT COUNT(*) AS n FROM tags')).n)).toBe(tags);
    expect(await count()).toBe(before);
  });

  test('an origin other than "ambient" is a 400 too', async () => {
    await getServerDb();
    for (const origin of ['user', 'AMBIENT', 1, null]) {
      const res = await post({ action: 'generateDueScheduled', args: {}, origin });
      expect({ origin, status: res.status }).toEqual({ origin, status: 400 });
    }
  });

  test('applyMutation itself refuses it, whoever calls it', async () => {
    await getServerDb();
    await expect(withDb(({ exec }) => applyMutation(exec, 'createTag', { name: 'x' }, { origin: 'ambient' }))).rejects.toThrow();
  });
});
