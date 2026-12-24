// Every answer that carries a ledger state says how it fits with the others
// (shared/state-stamp.ts): a number, taken one at a time as the ledger is read, and the
// process that made it. A route that lost it would leave the screens unable to tell which
// state is the later one.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseStateStamp, STATE_STAMP_HEADER } from '@/shared/state-stamp';
import { _resetRatesForTests, _setLiveRateDepsForTests, rateStatus } from '@/backend/rates/refresh';
import { _resetServerDbForTests, getServerDb, readState, withDb, withWrite } from './server';
import { stateStampOf, stampState } from './state-stamp';

let dir: string;
const env = { dir: process.env.FINCH_DB_DIR, rates: process.env.FINCH_FETCH_RATES };
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-state-stamp-'));
  process.env.FINCH_DB_DIR = dir;
  process.env.FINCH_FETCH_RATES = '1';
  delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  _resetServerDbForTests();
  _resetRatesForTests();
});
afterEach(async () => {
  _resetRatesForTests();
  _setLiveRateDepsForTests(null);
  _resetServerDbForTests();
  if (env.dir === undefined) delete process.env.FINCH_DB_DIR; else process.env.FINCH_DB_DIR = env.dir;
  if (env.rates === undefined) delete process.env.FINCH_FETCH_RATES; else process.env.FINCH_FETCH_RATES = env.rates;
  await fs.rm(dir, { recursive: true, force: true });
});

const askedAt = (res: Response) => {
  const raw = res.headers.get(STATE_STAMP_HEADER);
  const stamp = parseStateStamp(raw);
  expect(stamp).not.toBeNull();
  return stamp!;
};

const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\n' +
  'xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000055 00000 n \n' +
  'trailer<</Size 3/Root 1 0 R>>\nstartxref\n103\n%%EOF',
);

test('every route that answers with a state says its stamp: state, mutate, attachments, rates', async () => {
  const { GET: state } = await import('@/backend/api/state/route');
  const { POST: mutate } = await import('@/backend/api/mutate/route');
  const { POST: attach } = await import('@/backend/api/attachments/route');
  const { POST: rates } = await import('@/backend/api/rates/route');

  const read = await state();
  const s1 = askedAt(read);
  const write = await mutate(new Request('http://localhost/api/mutate', { method: 'POST', body: JSON.stringify({ action: 'createTag', args: { name: 'x' } }) }));
  const s2 = askedAt(write);
  expect([s1.instance, s2.instance]).toEqual([s1.instance, s1.instance]);
  expect(s2.seq).toBeGreaterThan(s1.seq);

  const posting = await withDb(async ({ exec }) => String((await exec('SELECT id FROM postings WHERE account_id IS NOT NULL LIMIT 1'))[0].id));
  const send = () => {
    const form = new FormData();
    form.append('id', 'att-abc-0123456789ab');
    form.append('transactionId', posting);
    form.append('file', new File([PDF], 'r.pdf', { type: 'application/pdf' }));
    return attach(new Request('http://localhost/api/attachments', { method: 'POST', body: form }));
  };
  const upload = await send();
  expect(upload.status).toBe(200);
  const first = askedAt(upload);
  expect([first.instance, first.seq > s2.seq]).toEqual([s1.instance, true]);
  // The same receipt again (its answer got lost): nothing is written, but a state is answered.
  const again = await send();
  expect(again.status).toBe(200);
  const s3 = askedAt(again);
  expect(s3.seq).toBeGreaterThan(first.seq);

  // Rates: as when the services answered with one, the answer carries the step's stamp.
  _setLiveRateDepsForTests({
    now: () => new Date('2027-03-01T12:00:00Z'),
    transport: async (url) => {
      const asked = new URL(url).searchParams.get('quotes')?.split(',') ?? [];
      if (!url.includes('frankfurter')) return null;
      return { status: 200, body: JSON.stringify(asked.filter((c) => c === 'EUR').map((quote) => ({ date: '2027-03-01', base: 'USD', quote, rate: 1.25 }))) };
    },
  });
  const fetched = await rates(new Request('http://localhost/api/rates', { method: 'POST', body: '{}' }));
  const body = await fetched.json() as { rates?: unknown[]; result: { kind: string } };
  expect(body.rates).toBeDefined();
  expect(askedAt(fetched).seq).toBeGreaterThan(s3.seq);
  expect((await rateStatus()).held).toEqual([]);
});

test('a save and a read run side by side get their numbers in the order the ledger was read', async () => {
  await getServerDb();
  // A save holds the one step at a time first; the read starts meanwhile and waits for it.
  const save = withWrite(async () => { await Bun.sleep(10); });
  const read = readState();
  const [saved, readBack] = await Promise.all([save, read]);
  const a = stateStampOf(saved)!;
  const b = stateStampOf(readBack)!;
  expect(a.instance).toBe(b.instance);
  expect(a.seq).toBeLessThan(b.seq);

  // And the other way round: a read first, then a save.
  const first = readState();
  const second = withWrite(async () => {});
  const [before, after] = await Promise.all([first, second]);
  expect(stateStampOf(before)!.seq).toBeLessThan(stateStampOf(after)!.seq);
  expect(stateStampOf(after)!.seq).toBeGreaterThan(b.seq);
});

test('a state stamped once keeps that number; answers without a state carry no stamp', async () => {
  const one = stampState({ transactions: [] });
  expect(stateStampOf(one)).toBeDefined();
  expect(stateStampOf({ transactions: [] })).toBeUndefined();
  const { GET: dbInfo } = await import('@/backend/api/db-info/route');
  expect((await dbInfo()).headers.get(STATE_STAMP_HEADER)).toBeNull();
});
