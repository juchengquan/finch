import { test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _resetServerDbForTests } from './core/server';

// The PDF export route against a real file-backed ledger: a fresh temp
// FINCH_DB_DIR is created and seeded by the server on first open.

let dir: string;
let originalDir: string | undefined;

beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-report-route-'));
  process.env.FINCH_DB_DIR = dir;
  _resetServerDbForTests();
});

afterEach(async () => {
  _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  await fs.rm(dir, { recursive: true, force: true });
});

const get = async (query: string) => {
  const { GET } = await import('@/app/api/export/report/route');
  return GET(new Request(`http://localhost/api/export/report${query}`));
};

const pdfText = async (res: Response): Promise<string> =>
  Buffer.from(new Uint8Array(await res.arrayBuffer())).toString('latin1');

test('a seeded ledger returns a valid PDF', async () => {
  const res = await get('?ledger=personal&from=2025-06-01&to=2025-06-30');
  expect(res.status).toBe(200);
  expect(res.headers.get('Content-Type')).toBe('application/pdf');
  expect(res.headers.get('Content-Disposition')).toContain('finch-report-personal-2025-06-01-2025-06-30.pdf');
  const text = await pdfText(res);
  expect(text.startsWith('%PDF-1.4')).toBe(true);
  expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  expect(text).toContain('Transactions report');
  expect(text).toContain('Personal');
});

test('an empty range still returns a valid PDF', async () => {
  const res = await get('?ledger=personal&from=1999-01-01&to=1999-12-31');
  expect(res.status).toBe(200);
  const text = await pdfText(res);
  expect(text.startsWith('%PDF-1.4')).toBe(true);
  expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  expect(text).toContain('None.');
});

test('bad input is refused before touching the ledger', async () => {
  for (const q of ['?from=06-01-2025', '?to=yesterday', '?from=2025-06-30&to=2025-06-01']) {
    const res = await get(q);
    expect(res.status).toBe(400);
  }
  const missing = await get('?ledger=nope');
  expect(missing.status).toBe(404);
});
