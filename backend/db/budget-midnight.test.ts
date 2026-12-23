// A budget's period is over at midnight where finch runs, not at midnight UTC.
import { test, expect } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Opens a new ledger, in a process of its own: a running one can't change its time zone
// reliably. A daily budget that starts today by its clock has a new limit from tomorrow.
const SCRIPT = `
  const { getServerDb, readState } = await import('./lib/db/core/server');
  const { exec } = await getServerDb();
  const [ledger] = await exec('SELECT id FROM ledgers LIMIT 1');
  await exec(
    "INSERT INTO budgets (id, ledger_id, name, kind, amount, pending_amount, frequency, start_date, created_at, updated_at) VALUES ('b', ?, 'Food', 'expense', 100, 250, 'daily', ?, datetime('now'), datetime('now'))",
    [ledger.id, process.env.START],
  );
  const day = new Date().toLocaleDateString('sv');
  const limit = (await readState()).budgets.find((b) => b.id === 'b').amount;
  console.log(JSON.stringify({ day, limit }));
`;

async function openIn(zone: string, start: string): Promise<{ day: string; limit: number }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-midnight-'));
  try {
    const run = Bun.spawnSync([process.execPath, '-e', SCRIPT], {
      cwd: path.join(import.meta.dir, '../..'),
      env: { ...process.env, TZ: zone, START: start, FINCH_DB_DIR: dir },
    });
    const out = run.stdout.toString().trim().split('\n').at(-1) ?? '';
    if (!out.startsWith('{')) throw new Error(run.stderr.toString());
    return JSON.parse(out);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const dayIn = (zone: string) => new Date().toLocaleDateString('sv', { timeZone: zone });

test('a day is over where it is already tomorrow, and not yet where it isn’t', async () => {
  // 25 hours apart, so it is never the same day in both, whatever the time.
  const [east, west] = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'];
  const start = dayIn(west);
  expect(await openIn(west, start)).toEqual({ day: start, limit: 100 });
  expect(await openIn(east, start)).toEqual({ day: dayIn(east), limit: 250 });
});
