// Automatic rates against a real ledger file, with a fake clock and fake services: when
// they are fetched, what is stored, and what is left alone.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _resetServerDbForTests, readState, withDb, withWrite } from '@/lib/db/core/server';
import { readTimeline } from '@/lib/db/core/timeline';
import { currenciesInUse, effectiveTrackedCurrencies } from '@/lib/currencies';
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
    const { result, rates } = await open();
    expect(result).toEqual({ kind: 'done', written: 2, same: 0, kept: 0, held: [], missing: [] });
    expect(await stored('EUR')).toEqual({ date: DAY, currency: 'EUR', rate: 1.25, source: 'ECB' });
    expect(rates).toContainEqual({ date: DAY, currency: 'JPY', rate: 1 / 160, source: 'ECB' });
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
    expect(again.rates).toBeUndefined();
  });

  test('a currency nobody has is left alone and named', async () => {
    quotes = { EUR: 0.8 };
    expect((await now()).result).toMatchObject({ written: 1, missing: ['JPY'] });
    expect(await stored('JPY')).toBeUndefined();
  });
});

describe('what is left alone', () => {
  test('a rate without a source, from before sources were kept, counts as typed; one an older finch copied does not', async () => {
    await withDb(({ exec }) => exec("INSERT INTO exchange_rates (date, currency, rate, source) VALUES (?, 'EUR', 1.5, NULL), (?, 'JPY', 1, 'derived')", [DAY, DAY]));
    expect((await now()).result).toMatchObject({ written: 1, kept: 1 });
    expect([(await stored('EUR'))!.rate, (await stored('JPY'))!.rate]).toEqual([1.5, 1 / 160]);
  });

  test('a typed rate of another day holds nothing back, and stays', async () => {
    await act('setExchangeRate', { date: '2027-02-28', currency: 'EUR', rate: 1.5, source: 'manual' });
    expect((await now()).result).toMatchObject({ written: 2, kept: 0 });
    expect((await readState()).exchangeRates.filter((r) => r.currency === 'EUR' && r.date >= '2027-02-28').map((r) => [r.date, r.rate]).sort())
      .toEqual([['2027-02-28', 1.5], [DAY, 1.25]]);
  });

  test('a currency switched off while the services were asked isn’t stored', async () => {
    const running = now();
    await act('setTrackedCurrencies', { codes: ['JPY'] });
    expect((await running).result).toMatchObject({ written: 1 });
    expect(await stored('EUR')).toBeUndefined();
  });
});

describe('a rate that can’t be right', () => {
  const known = (rate: number, date: string, source = 'ECB') => act('setExchangeRate', { date, currency: 'EUR', rate, source });
  /** What becomes of a fetched rate of 1.25 dollars for a euro. */
  const fetched = async () => { const { result } = await now(); return result.kind === 'done' ? result.held : result.kind; };

  test('more than three times the last one, or less than a third, is held back; the others are stored', async () => {
    // 1.5 is exactly three times this one, and still fine.
    quotes = { EUR: 1 / 1.5, JPY: 160 };
    await known(0.5, '2027-02-27');
    expect((await now()).result).toEqual({ kind: 'done', written: 2, same: 0, kept: 0, held: [], missing: [] });
    quotes = { EUR: 1 / 1.6, JPY: 160 };
    await act('deleteExchangeRate', { date: DAY, currency: 'EUR' });
    expect((await now()).result).toEqual({ kind: 'done', written: 0, same: 1, kept: 0, held: ['EUR'], missing: [] });
    expect(await stored('EUR')).toBeUndefined();
    // The other way round: a service that quotes it upside down.
    await known(4, '2027-02-28');
    quotes = { EUR: 0.8, JPY: 160 };
    expect(await fetched()).toEqual(['EUR']);
    expect((await readState()).exchangeRates.filter((r) => r.currency === 'EUR' && r.date >= '2027-02-01').map((r) => r.rate).sort()).toEqual([0.5, 4]);
  });

  test('only the last rate counts, typed or not, and only while it is recent', async () => {
    await known(100, '2027-02-01');
    await known(1.2, '2027-02-20', 'manual');
    expect(await fetched()).toEqual([]);
    await act('deleteExchangeRate', { date: DAY, currency: 'EUR' });
    await act('deleteExchangeRate', { date: '2027-02-20', currency: 'EUR' });
    expect(await fetched()).toEqual(['EUR']);
    await act('deleteExchangeRate', { date: '2027-02-01', currency: 'EUR' });
    // The 1st of December is 90 days before, the 30th of November 91.
    await known(100, '2026-12-01');
    expect(await fetched()).toEqual(['EUR']);
    await act('deleteExchangeRate', { date: '2026-12-01', currency: 'EUR' });
    await known(100, '2026-11-30');
    expect(await fetched()).toEqual([]);
  });

  test('a copy an older finch saved is nothing to go by', async () => {
    await withDb(({ exec }) => exec("INSERT INTO exchange_rates (date, currency, rate, source) VALUES ('2027-02-28', 'EUR', 100, 'derived')"));
    expect(await fetched()).toEqual([]);
  });

  test('one typed by hand is never held back, and the next fetched one is compared with it', async () => {
    await known(1.2, '2027-02-20');
    await act('setExchangeRate', { date: '2027-02-28', currency: 'EUR', rate: 12, source: 'manual' });
    expect((await readState()).exchangeRates).toContainEqual({ date: '2027-02-28', currency: 'EUR', rate: 12, source: 'manual' });
    expect(await fetched()).toEqual(['EUR']);
    await act('setExchangeRate', { date: DAY, currency: 'EUR', rate: 1.3, source: 'manual' });
    expect((await now()).result).toMatchObject({ kept: 1, held: [] });
    expect((await stored('EUR'))!.rate).toBe(1.3);
  });
});

describe('which currencies', () => {
  const asked = () => requests.flatMap((url) => new URL(url).searchParams.get('quotes')?.split(',') ?? []);

  test('while nobody has chosen, those in use: what the page shows as on', async () => {
    await withDb(({ exec }) => exec("DELETE FROM app_state WHERE key = 'fxTrackedCurrencies'"));
    await act('createAccount', { id: 'won', ledgerId: 'family', name: 'Won', type: 'cash', currency: 'KRW' });
    await act('archiveAccount', { id: 'won' });
    const s = await readState();
    expect(s.trackedCurrencies).toBeNull();
    await now();
    const shown = effectiveTrackedCurrencies(s.trackedCurrencies, currenciesInUse(s.accounts, s.ledgers, s.exchangeRates));
    expect([...new Set(asked())].sort()).toEqual(shown);
    expect(shown).toContain('KRW');
    expect(shown).not.toContain('USD');
  });

  test('something in the ledger that is no currency code never leaves the machine', async () => {
    await act('setTrackedCurrencies', { codes: ['EUR', 'my points', 'jpy', 'A&B', 'USD'] });
    await now();
    expect(requests.join(' ')).not.toMatch(/points|A&B|A%26B/i);
    expect(new Set(asked())).toEqual(new Set(['EUR', 'JPY']));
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

  test('pressed twice at once it is one refresh, and it writes once', async () => {
    const [a, b] = await Promise.all([now(), now()]);
    expect(b).toBe(a);
    expect(requests).toHaveLength(1);
  });

  test('from 20 hours on it is another day, and a clock that was wrong doesn’t hold it back', async () => {
    await open();
    clock += 20 * HOUR - 1;
    expect((await open()).result.kind).toBe('notDue');
    clock += 1;
    expect((await open()).result.kind).toBe('done');
    // It was ahead by a year; now it is right again.
    clock -= 24 * HOUR;
    expect((await open()).result.kind).toBe('done');
  });

  test('a restart remembers when it last asked', async () => {
    await open();
    _resetRatesForTests();
    _resetServerDbForTests();
    clock += HOUR;
    expect((await open()).result.kind).toBe('notDue');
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

describe('the route', () => {
  const put = async (body: unknown) => (await import('@/app/api/rates/route')).PUT(new Request('http://localhost/api/rates', { method: 'PUT', body: JSON.stringify(body) }));

  test('reading the status asks nobody; the switch takes only yes or no', async () => {
    const { GET, POST } = await import('@/app/api/rates/route');
    expect(await (await GET()).json()).toEqual({ allowed: true, auto: true, lastUpdated: null, lastFailed: null });
    for (const body of [{}, null, { auto: 'false' }, { auto: 0 }]) expect((await put(body)).status).toBe(400);
    expect(rateStatus().auto).toBe(true);
    expect(await (await put({ auto: false })).json()).toMatchObject({ auto: false });
    const opened = await POST(new Request('http://localhost/api/rates', { method: 'POST' }));
    expect(await opened.json()).toMatchObject({ result: { kind: 'off' }, status: { auto: false } });
    expect(requests).toEqual([]);
  });
});
