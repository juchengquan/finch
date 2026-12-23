// Daily reference rates from three free services: the web half of the native app's
// RateAutoUpdater.swift. The same services in the same order, the same source labels
// and the same figures, so either app can carry on from the other's rates.
//
// Each service is asked only for the currencies still missing, so one that is down or
// doesn't carry a currency leaves it to the next. No service has all of them; together
// they do. "Missing" means absent, never merely older: a central bank's rate from the
// last working day beats another service's estimate for today.
//
// Nothing leaves the machine but currency codes, and only the first service gets even
// those: the other two send everything they have. The answers are not trusted: they are
// capped in size, have to be JSON, and every figure and date is checked.
//
// No database and no clock of its own, so all of it can be tested with a fake `fetch`.

const TIMEOUT_MS = 10_000;
/** The largest real answer is about 15 KB. */
const MAX_BYTES = 256 * 1024;
/** The first request and the retries `recover` asks for. */
const MAX_ATTEMPTS = 4;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A date further back than this is a mistake: one from 1970 would become the rate of
 *  every old transaction without an earlier one. */
const MAX_AGE_MS = 366 * DAY_MS;

/** A row for `exchange_rates`. */
export interface FetchedRate {
  date: string;
  currency: string;
  /** US dollars per unit. Not rounded: at six decimals the rupiah keeps two digits. */
  rate: number;
  source: string;
}

/** One request: its answer, or null when there was none worth reading. */
export type Transport = (url: string) => Promise<{ status: number; body: string } | null>;

interface Service {
  source: string;
  url: (codes: readonly string[]) => string;
  parse: (json: unknown, codes: readonly string[]) => { date: unknown; currency: string; perUsd: unknown }[];
  /** After a refusal: a shorter list worth asking for, or null. */
  recover?: (json: unknown, codes: readonly string[]) => string[] | null;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The asked-for currencies out of a map of units per US dollar. */
const pick = (rates: unknown, codes: readonly string[], date: unknown, key: (code: string) => string) =>
  isObject(rates)
    ? codes.filter((code) => Object.hasOwn(rates, key(code))).map((currency) => ({ date, currency, perUsd: rates[key(currency)] }))
    : [];

/** A moment as this machine's calendar day, as iOS reads it. */
function localDay(unixSeconds: unknown): string | null {
  if (typeof unixSeconds !== 'number') return null;
  const d = new Date(unixSeconds * 1000);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const SERVICES: readonly Service[] = [
  {
    // Frankfurter: central banks' reference rates. [{ date, base, quote, rate }]
    source: 'ECB',
    url: (codes) => `https://api.frankfurter.dev/v2/rates?base=USD&quotes=${codes.join(',')}`,
    parse: (json) =>
      Array.isArray(json)
        ? json.filter(isObject).map((r) => ({ date: r.date, currency: String(r.quote).toUpperCase(), perUsd: r.rate }))
        : [],
    // One currency it doesn't know makes it refuse them all, with 422 and "invalid
    // currency: VED". Without that one the others still get their rates here.
    recover: (json, codes) => {
      const bad = isObject(json) && typeof json.message === 'string' && /invalid currency:\s*([a-z]{3})\b/i.exec(json.message)?.[1].toUpperCase();
      return bad && codes.includes(bad) ? codes.filter((c) => c !== bad) : null;
    },
  },
  {
    // open.er-api.com: { time_last_update_unix, rates: { EUR: 0.93, … } }
    source: 'er-api',
    url: () => 'https://open.er-api.com/v6/latest/USD',
    parse: (json, codes) =>
      isObject(json) ? pick(json.rates, codes, localDay(json.time_last_update_unix), (code) => code) : [],
  },
  {
    // fawazahmed0/currency-api, a file on a CDN: { date, usd: { eur: 0.93, … } }
    source: 'currency-api',
    url: () => 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json',
    parse: (json, codes) => (isObject(json) ? pick(json.usd, codes, json.date, (code) => code.toLowerCase()) : []),
  },
];

/** A real calendar day, not after tomorrow (it may be tomorrow already further east) and
 *  not absurdly old. A date in the future would stay "the latest rate" until it came. */
function isPlausibleDay(v: unknown, now: Date): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const at = Date.parse(`${v}T00:00:00Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== v) return false;
  return at <= now.getTime() + DAY_MS && at >= now.getTime() - MAX_AGE_MS;
}

/** US dollars per unit, from units per US dollar; null unless both are figures above zero. */
function usdPerUnit(perUsd: unknown): number | null {
  if (typeof perUsd !== 'number' || !Number.isFinite(perUsd) || perUsd <= 0) return null;
  const rate = 1 / perUsd;
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function askService(service: Service, codes: readonly string[], now: Date, transport: Transport): Promise<FetchedRate[]> {
  let ask = [...codes];
  for (let attempt = 0; attempt < MAX_ATTEMPTS && ask.length > 0; attempt++) {
    const answer = await transport(service.url(ask));
    if (!answer) return [];
    const json = parseJson(answer.body);
    if (answer.status === 200) {
      const found = new Map<string, FetchedRate>();
      for (const { date, currency, perUsd } of service.parse(json, ask)) {
        const rate = usdPerUnit(perUsd);
        if (rate !== null && ask.includes(currency) && isPlausibleDay(date, now)) {
          found.set(currency, { date, currency, rate, source: service.source });
        }
      }
      return [...found.values()];
    }
    const fewer = service.recover?.(json, ask);
    if (!fewer) return [];
    ask = fewer;
  }
  return [];
}

/** The codes that may be sent. A ledger file can hold anything as a currency, and
 *  whatever isn't a code stays here. */
export const askableCodes = (codes: readonly string[]): string[] => codes.filter((c) => /^[A-Z]{3}$/.test(c) && c !== 'USD');

/** Ask the services in turn, each for what is still missing. */
export async function collectRates(
  codes: readonly string[],
  now: Date,
  transport: Transport,
): Promise<{ rates: FetchedRate[]; missing: string[] }> {
  let missing = askableCodes(codes);
  const rates: FetchedRate[] = [];
  for (const service of SERVICES) {
    if (missing.length === 0) break;
    const got = await askService(service, missing, now, transport);
    rates.push(...got);
    const have = new Set(got.map((r) => r.currency));
    missing = missing.filter((c) => !have.has(c));
  }
  return { rates, missing };
}

/** The body as text, or null once it is longer than anything the services send. Counted
 *  while it arrives, unpacked: a header can lie and a small zip can be a large text. */
async function readCapped(res: Response): Promise<string | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** Requests over `fetchFn`. No cookies, nothing about finch in the headers, and no
 *  redirects: only the three services named above are ever contacted. */
export const httpTransport = (fetchFn: (url: string, init: RequestInit) => Promise<Response>): Transport => async (url) => {
  try {
    const res = await fetchFn(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'node' },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!/\bjson\b/i.test(res.headers.get('content-type') ?? '')) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const body = await readCapped(res);
    return body === null ? null : { status: res.status, body };
  } catch {
    return null; // offline, refused, redirected or too slow
  }
};
