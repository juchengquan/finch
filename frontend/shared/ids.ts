// lib/db/domain/_shared/ids.ts — the ID generator for every row the engine
// mints (e.g. when the client doesn't pass one).
//
// `prefix-<ms timestamp, base36>-<12 random hex>`, the same shape as
// FinchCore's Entries.newId. Within one millisecond the timestamp separates
// nothing, so the suffix is the only defence against a duplicate PRIMARY KEY.
// It was 4 base-36 characters (~21 bits): 100_000 ids in one millisecond held
// ~2_900 duplicates, and seeding hit `UNIQUE constraint failed: categories.id`
// in CI. 48 bits from crypto.getRandomValues puts that batch at ~2e-5.
export type IdSource = (prefix: string) => string;

const randomIds: IdSource = (prefix) => {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
};

let source: IdSource = randomIds;

export function newId(prefix: string): string {
  return source(prefix);
}

/** Ids of the same shape from a counter: `prefix-<epochMs, base36>-<n as 12
 *  hex>`, numbered 1, 2, 3… in the order they are minted. */
export function countingIds(epochMs: number): IdSource {
  let n = 0;
  const stamp = epochMs.toString(36);
  return (prefix) => `${prefix}-${stamp}-${(++n).toString(16).padStart(12, '0')}`;
}

/** Mint ids from `ids` while `fn` runs, then go back to random ids — even when
 *  `fn` throws. For the parity-fixture export only (scripts/export-fixtures.ts),
 *  which must write the same ids on every run; the app and server never call it. Nesting
 *  throws: an inner call would restore the outer source out of order. */
export async function withIdSource<T>(ids: IdSource, fn: () => Promise<T>): Promise<T> {
  if (source !== randomIds) throw new Error('withIdSource: an id source is already active; nesting would leave one set');
  const prev = source;
  source = ids;
  try {
    return await fn();
  } finally {
    source = prev;
  }
}
