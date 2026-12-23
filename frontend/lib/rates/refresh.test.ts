// Automatic rates against a real ledger file, with a fake clock and fake services: when
// they are fetched, what is stored, and what is left alone.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _resetServerDbForTests, readState, withDb, withWrite } from '@/lib/db/core/server';
import { readTimeline } from '@/lib/db/core/timeline';
import { applyMutation } from '@/lib/db/mutate';
import type { Transport } from './fetch-rates';
import { _resetRatesForTests, outsideCallsAllowed, rateStatus, refreshRates } from './refresh';
import { writeRateSettings } from './settings-file';

const HOUR = 60 * 60 * 1000;
const DAY = '2027-03-01';
const env = { dir: process.env.FINCH_DB_DIR, fetch: process.env.FINCH_FETCH_RATES };
let dir: string;
let clock: number;
let requests: string[];
/** Units per US dollar that Frankfurter has; null when nothing can be reached. */
let quotes: Record<string, number> | null;

const transport: Transport = async (url) => {
  requests.push(url);
  await new Promise((resolve) => setTimeout(resolve, 5));
  if (!quotes || !url.includes('frankfurter')) return null;
  const asked = new URL(url).searchParams.get('quotes')!.split(',');
  const rows = asked.filter((c) => quotes![c]).map((quote) => ({ date: DAY, base: 'USD', quote, rate: quotes![quote] }));
  return { status: 200, body: JSON.stringify(rows) };
};
const deps = { now: () => new Date(clock), transport };
const open = () => refreshRates({ auto: true }, deps);
const now = () => refreshRates({ auto: false }, deps);

const act = (action: string, args: Record<string, unknown>) =>
  withWrite(async (exec) => { await applyMutation(exec, action, args); });
const stored = async (currency: string) => (await readState()).exchangeRates.find((r) => r.currency === currency && r.date === DAY);
const changes = () => withDb(async ({ exec }) => {
  const t = await readTimeline(exec);
  if (!t || t === 'unreadable') throw new Error('no timeline');
  return t.changeCount;
});

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-rates-'));
  process.env.FINCH_DB_DIR = dir;
  delete process.env.FINCH_FETCH_RATES;
  _resetServerDbForTests();
  _resetRatesForTests();
  clock = Date.parse(`${DAY}T10:00:00Z`);
  requests = [];
  quotes = { EUR: 0.8, JPY: 160 };
  await act('setTrackedCurrencies', { codes: ['EUR', 'JPY'] });
});

afterEach(async () => {
  _resetServerDbForTests();
  for (const [key, value] of [['FINCH_DB_DIR', env.dir], ['FINCH_FETCH_RATES', env.fetch]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await fs.rm(dir, { recursive: true, force: true });
});

describe('what is stored', () => {
  test('one row a currency, as iOS writes it, and not counted as the user’s change', async () => {
    const before = await changes();
    const { result, state } = await open();
    expect(result).toEqual({ kind: 'done', written: 2, same: 0, kept: 0, missing: [] });
    expect(await stored('EUR')).toEqual({ date: DAY, currency: 'EUR', rate: 1.25, source: 'ECB' });
    expect(state!.exchangeRates).toContainEqual({ date: DAY, currency: 'JPY', rate: 1 / 160, source: 'ECB' });
    expect(await changes()).toBe(before);
  });

  test('stored transactions and balances stay as they are', async () => {
    const before = await readState();
    await open();
    const after = await readState();
    expect(after.transactions).toEqual(before.transactions);
    expect(after.accounts).toEqual(before.accounts);
  });

  test('a rate typed by hand for the day is kept, also one typed while the services were asked', async () => {
    await act('setExchangeRate', { date: DAY, currency: 'EUR', rate: 1.5, source: 'manual' });
    const running = now();
    await act('setExchangeRate', { date: DAY, currency: 'JPY', rate: 0.007, source: 'manual' });
    expect((await running).result).toMatchObject({ written: 0, kept: 2 });
    expect([(await stored('EUR'))!.rate, (await stored('JPY'))!.rate]).toEqual([1.5, 0.007]);
  });

  test('an older fetched rate for the day is replaced, and the same one again is nothing new', async () => {
    await act('setExchangeRate', { date: DAY, currency: 'EUR', rate: 1.1, source: 'er-api' });
    expect((await now()).result).toMatchObject({ written: 2 });
    const again = await now();
    expect(again.result).toMatchObject({ written: 0, same: 2 });
    expect(again.state).toBeUndefined();
  });

  test('a currency nobody has is left alone and named', async () => {
    quotes = { EUR: 0.8 };
    expect((await now()).result).toMatchObject({ written: 1, missing: ['JPY'] });
    expect(await stored('JPY')).toBeUndefined();
  });
});

describe('when', () => {
  test('about once a day, and by hand at any time', async () => {
    await open();
    clock += 19 * HOUR;
    expect((await open()).result.kind).toBe('notDue');
    expect(requests).toHaveLength(1);
    expect((await now()).result.kind).toBe('done');
    clock += 21 * HOUR;
    expect((await open()).result.kind).toBe('done');
    expect(requests).toHaveLength(3);
  });

  test('two tabs opening together fetch once and both get the answer', async () => {
    const [a, b] = await Promise.all([open(), open()]);
    expect(b).toBe(a);
    expect(requests).toHaveLength(1);
  });

  test('a request joins a refresh that covers it, and follows one that doesn’t', async () => {
    await Promise.all([open(), now()]);
    expect(requests).toHaveLength(1);
    const first = now();
    while (requests.length < 2) await new Promise((resolve) => setTimeout(resolve, 1));
    await act('setTrackedCurrencies', { codes: ['EUR', 'GBP', 'JPY'] });
    await Promise.all([first, now()]);
    expect(requests.filter((url) => url.includes('GBP')).length).toBeGreaterThan(0);
  });

  test('the ledger can be used while the services are asked', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const running = refreshRates({ auto: true }, { ...deps, transport: async (url) => { await gate; return transport(url); } });
    await act('setExchangeRate', { date: '2027-02-01', currency: 'EUR', rate: 1.2, source: 'manual' });
    release();
    expect((await running).result.kind).toBe('done');
  });

  test('nobody can be reached: nothing changes, the page can say so, and an opening waits before trying again', async () => {
    quotes = null;
    const before = (await readState()).exchangeRates;
    expect((await open()).result.kind).toBe('failed');
    expect((await readState()).exchangeRates).toEqual(before);
    expect(rateStatus()).toMatchObject({ lastUpdated: null, lastFailed: new Date(clock).toISOString() });
    const tries = requests.length;
    clock += 10 * 60 * 1000;
    expect((await open()).result.kind).toBe('notDue');
    expect(requests).toHaveLength(tries);
    quotes = { EUR: 0.8, JPY: 160 };
    clock += HOUR;
    expect((await open()).result.kind).toBe('done');
    expect(rateStatus().lastFailed).toBeNull();
  });
});

describe('turned off', () => {
  test('the switch stops the daily fetch but not a request, and is kept beside the ledger', async () => {
    expect(rateStatus()).toMatchObject({ allowed: true, auto: true });
    expect(existsSync(path.join(dir, 'finch.sqlite3.rates.json'))).toBe(false);
    writeRateSettings({ auto: false });
    expect((await open()).result.kind).toBe('off');
    expect(requests).toEqual([]);
    expect((await now()).result.kind).toBe('done');
    expect(rateStatus().auto).toBe(false);
  });

  test('settings that can’t be read count as off', async () => {
    await fs.writeFile(path.join(dir, 'finch.sqlite3.rates.json'), '{"auto":');
    expect((await open()).result.kind).toBe('off');
    expect(requests).toEqual([]);
  });

  test('FINCH_FETCH_RATES stops everything', async () => {
    for (const v of ['0', 'false', 'off', 'No', ' 0 ', 'nope']) {
      process.env.FINCH_FETCH_RATES = v;
      expect({ v, allowed: outsideCallsAllowed() }).toEqual({ v, allowed: false });
    }
    expect((await now()).result.kind).toBe('off');
    expect((await open()).result.kind).toBe('off');
    expect(requests).toEqual([]);
    for (const v of ['', '1', 'TRUE']) {
      process.env.FINCH_FETCH_RATES = v;
      expect(outsideCallsAllowed()).toBe(true);
    }
  });

  test('with every currency off there is nothing to ask', async () => {
    await act('setTrackedCurrencies', { codes: [] });
    expect((await now()).result.kind).toBe('skipped');
    expect(requests).toEqual([]);
  });
});
