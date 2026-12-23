// The three rate services: who is asked for what, and what of an answer is believed.

import { describe, expect, test } from 'bun:test';
import { collectRates, httpTransport, type Transport } from './fetch-rates';

const NOW = new Date('2026-12-23T04:00:00Z');
const DAY = '2026-12-23';

type Reply = { status?: number; json?: unknown; body?: string } | null;
/** Answers by host, and what was asked: the host, and the codes in the address. */
function services(reply: { frankfurter?: (codes: string[]) => Reply; erApi?: Reply; cdn?: Reply }) {
  const asked: [string, string[]][] = [];
  const transport: Transport = async (url) => {
    const { hostname, searchParams } = new URL(url);
    const codes = searchParams.get('quotes')?.split(',') ?? [];
    asked.push([hostname, codes]);
    const r = hostname === 'api.frankfurter.dev' ? reply.frankfurter?.(codes) : hostname === 'open.er-api.com' ? reply.erApi : reply.cdn;
    return r ? { status: r.status ?? 200, body: r.body ?? JSON.stringify(r.json) } : null;
  };
  return { asked, collect: (codes: string[]) => collectRates(codes, NOW, transport) };
}
const quotes = (pairs: Record<string, unknown>, date: unknown = DAY): Reply => ({
  json: Object.entries(pairs).map(([quote, rate]) => ({ date, base: 'USD', quote, rate })),
});
const erApi = (rates: Record<string, unknown>): Reply => ({ json: { result: 'success', time_last_update_unix: NOW.getTime() / 1000, rates } });
const cdn = (usd: Record<string, unknown>, date: unknown = DAY): Reply => ({ json: { date, usd } });

describe('the chain', () => {
  test('the first service has everything: one request, figures the other way round and not rounded', async () => {
    const s = services({ frankfurter: () => quotes({ EUR: 0.8, IDR: 16350 }) });
    expect(await s.collect(['EUR', 'IDR'])).toEqual({
      rates: [
        { date: DAY, currency: 'EUR', rate: 1.25, source: 'ECB' },
        { date: DAY, currency: 'IDR', rate: 1 / 16350, source: 'ECB' },
      ],
      missing: [],
    });
    expect(s.asked).toEqual([['api.frankfurter.dev', ['EUR', 'IDR']]]);
  });

  test('what one leaves out the next is asked for, and only that', async () => {
    const s = services({ frankfurter: () => quotes({ EUR: 0.8 }), erApi: erApi({ EUR: 0.5, BGN: 2 }), cdn: cdn({ eur: 0.5, ved: 200 }) });
    const { rates, missing } = await s.collect(['BGN', 'EUR', 'VED', 'ZZZ']);
    expect(rates.map((r) => [r.currency, r.source, r.rate])).toEqual([['EUR', 'ECB', 1.25], ['BGN', 'er-api', 0.5], ['VED', 'currency-api', 1 / 200]]);
    expect(missing).toEqual(['ZZZ']);
  });

  test('a currency Frankfurter refuses costs the others nothing', async () => {
    const s = services({
      frankfurter: (codes) => (codes.includes('VED') ? { status: 422, json: { status: 422, message: 'invalid currency: VED' } } : quotes({ EUR: 0.8 })),
      cdn: cdn({ ved: 200 }),
    });
    const { rates } = await s.collect(['EUR', 'VED']);
    expect(rates.map((r) => [r.currency, r.source])).toEqual([['EUR', 'ECB'], ['VED', 'currency-api']]);
    expect(s.asked.slice(0, 2)).toEqual([['api.frankfurter.dev', ['EUR', 'VED']], ['api.frankfurter.dev', ['EUR']]]);
  });

  test('any other refusal goes on to the next service at once', async () => {
    for (const refusal of [{ status: 502, body: '<html>' }, { status: 422, json: { message: 'invalid currency: XXX' } }, { status: 500, json: { message: 1 } }]) {
      const s = services({ frankfurter: () => refusal, erApi: erApi({ EUR: 0.8 }) });
      expect((await s.collect(['EUR'])).rates.map((r) => r.source)).toEqual(['er-api']);
      expect(s.asked).toHaveLength(2);
    }
  });

  test('nobody answers: nothing found, everything missing', async () => {
    const s = services({});
    expect(await s.collect(['EUR', 'JPY'])).toEqual({ rates: [], missing: ['EUR', 'JPY'] });
    expect(s.asked).toHaveLength(3);
  });

  test('only codes are sent, whatever a ledger file has for a currency', async () => {
    const s = services({ frankfurter: () => quotes({ EUR: 0.8 }) });
    await s.collect(['USD', 'EUR', 'My points', 'eur&x=1', '']);
    expect(s.asked).toEqual([['api.frankfurter.dev', ['EUR']]]);
    expect(await collectRates(['USD', 'points'], NOW, async () => { throw new Error('asked'); })).toEqual({ rates: [], missing: [] });
  });
});

describe('what is believed', () => {
  test('a figure has to be a finite number above zero', async () => {
    for (const bad of ['0', '-1', '"0.8"', 'null', '1e999', '1e-320', '{}']) {
      const s = services({
        frankfurter: () => ({ body: `[{"date":"${DAY}","base":"USD","quote":"EUR","rate":${bad}}]` }),
        erApi: { body: `{"time_last_update_unix":${NOW.getTime() / 1000},"rates":{"EUR":${bad}}}` },
        cdn: { body: `{"date":"${DAY}","usd":{"eur":${bad}}}` },
      });
      expect({ bad, ...(await s.collect(['EUR'])) }).toEqual({ bad, rates: [], missing: ['EUR'] });
    }
  });

  test('a date has to be a real day, not in the future and not absurdly old', async () => {
    const dateOf = async (date: unknown) => (await services({ cdn: cdn({ eur: 0.8 }, date) }).collect(['EUR'])).rates[0]?.date ?? null;
    for (const good of [DAY, '2026-12-24', '2026-12-18']) expect(await dateOf(good)).toBe(good);
    for (const bad of ['2026-12-25', '2099-01-01', '1970-01-01', '2026-02-30', '23/12/2026', '', null, 20261223]) {
      expect({ bad, date: await dateOf(bad) }).toEqual({ bad, date: null });
    }
  });

  test('a currency nobody asked for is dropped, and an answer of another shape is no answer', async () => {
    expect((await services({ frankfurter: () => quotes({ EUR: 0.8, CHF: 0.9 }) }).collect(['EUR'])).rates).toHaveLength(1);
    for (const json of [null, 1, 'x', [], [null, 1], {}, { rates: [] }, { usd: null, date: DAY }]) {
      const s = services({ frankfurter: () => ({ json }), erApi: { json }, cdn: { json } });
      expect((await s.collect(['EUR'])).rates).toEqual([]);
    }
  });
});

describe('the request', () => {
  const answer = (body: BodyInit, type = 'application/json') => new Response(body, { headers: { 'content-type': type } });

  test('sends no cookies and nothing about finch, and follows no redirect', async () => {
    let init: RequestInit = {};
    const res = await httpTransport(async (_url, i) => { init = i; return answer('[]'); })('https://x.test/');
    expect(res).toEqual({ status: 200, body: '[]' });
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store' });
    expect(Object.keys(init.headers!).sort()).toEqual(['Accept', 'User-Agent']);
    expect(JSON.stringify(init.headers)).not.toMatch(/finch/i);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  test('anything but JSON, anything too long and any failure is no answer', async () => {
    const ask = (reply: () => Response) => httpTransport(async () => reply())('https://x.test/');
    expect(await ask(() => answer('<html>', 'text/html'))).toBeNull();
    expect(await ask(() => answer('x'.repeat(300_000)))).toBeNull();
    expect(await ask(() => { throw new TypeError('offline'); })).toBeNull();
  });
});
