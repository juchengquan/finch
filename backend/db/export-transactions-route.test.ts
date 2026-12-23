import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _resetServerDbForTests, getServerDb } from './core/server';

let dir: string;
let originalDir: string | undefined;

beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-csv-route-'));
  process.env.FINCH_DB_DIR = dir;
  _resetServerDbForTests();
});

afterEach(async () => {
  _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  await fs.rm(dir, { recursive: true, force: true });
});

async function get(query: string): Promise<Response> {
  const { GET } = await import('@/backend/api/export/transactions/route');
  return GET(new Request(`http://localhost/api/export/transactions${query}`));
}

test('rejects a month that does not match YYYY-MM with 400', async () => {
  await getServerDb();
  for (const month of ['2025-13-01', '2025-1', 'abc', "2025-05'; DROP TABLE entries", '2025/05', '']) {
    const res = await get(`?month=${encodeURIComponent(month)}`);
    expect({ month, status: res.status }).toEqual({ month, status: 400 });
    await res.arrayBuffer();
  }
});

test('a valid ledger and month return CSV with a safe attachment header', async () => {
  await getServerDb();
  const res = await get('?ledger=personal&month=2026-05');
  expect(res.status).toBe(200);
  expect(res.headers.get('Content-Type')).toContain('text/csv');
  expect(res.headers.get('Content-Disposition')).toContain(
    'attachment; filename="finch-transactions-personal-2026-05.csv"',
  );
  const body = await res.text();
  expect(body.split('\r\n')[0]).toBe(
    'Date,Time,Ledger,Account,Merchant,Category,Amount,Currency,Amount (base),Status,Type,Note,Tags',
  );
});

test('CR/LF and non-ASCII params cannot break or inject Content-Disposition', async () => {
  await getServerDb();
  for (const ledger of ['a\r\nX-Injected: 1', '家庭', 'quote"here']) {
    const qs = new URLSearchParams({ ledger, month: '2026-05' });
    const res = await get(`?${qs.toString()}`);
    expect({ ledger, status: res.status }).toEqual({ ledger, status: 200 });
    const cd = res.headers.get('Content-Disposition') ?? '';
    expect(cd).toMatch(/^attachment;/);
    expect(/^[\x20-\x7e]+$/.test(cd)).toBe(true);
    expect(cd).not.toContain('\r');
    expect(cd).not.toContain('\n');
    expect(res.headers.get('X-Injected')).toBeNull();
    if (ledger === '家庭') expect(cd).toContain("filename*=UTF-8''");
    await res.arrayBuffer();
  }
});
