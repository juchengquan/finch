// The version probe: before a ledger is opened for real or imported, a
// read-only look decides whether this build can safely read it
// (plans/2026-12-15-contract-and-versions-design.md §2.1, §2.1.1).
//
// `probe` runs before any pragma write, checksum, migration or seed. It opens
// read-only; when SQLite can't read the file that way because a crash left it
// half-written (a hot journal, a WAL needing recovery), it does ONE recovery
// open — read-write, no pragmas, one read, close — and tries again. `admit`
// then turns what it found into admit or refuse.
//
// FinchCore's `VersionProbe` is the same check; the fixtures in
// ios/FinchCore/Tests/FinchCoreTests/VersionProbe hold both to the same answers.
//
// server.ts runs it first in `open()` and on every import path (design §2.2).

import { statSync } from 'node:fs';
import { openDb, type SqliteDriver } from './driver';
import { FROZEN_VERSION, SCHEMA_VERSION } from './schema';
import type { Row } from './repo';

/** `live`: the app's own ledger file. `import`: a file about to replace it. */
export type ProbePurpose = 'live' | 'import';

export type MalformedReason = 'cannotOpen' | 'unreadableVersion' | 'inconsistent';

export type Probe =
  /** No ledger yet: this build makes a new one. Live files only. */
  | { kind: 'fresh' }
  /** Nothing to import: a missing or empty file would replace the ledger with nothing. */
  | { kind: 'noLedger' }
  /** Another connection held the file past the busy timeout. Not malformed. */
  | { kind: 'busy' }
  /** `categories` has no `system` column: a file from before double-entry. */
  | { kind: 'preDoubleEntry' }
  | { kind: 'malformed'; reason: MalformedReason }
  | {
      kind: 'file';
      /** `db_metadata.schema_version`; `""` when there is no metadata row. */
      schema: string;
      /** `db_metadata.contract_version`; null on every file from before the contract. */
      contract: string | null;
      /** The oldest reader that can read it: `min_reader_version` on a contract
       *  file, otherwise `schema_version` (design §1.4). */
      floor: string;
      /** An older build wrote this file since a newer one did (design §2.6). */
      freshVisit: boolean;
      /** `freshVisit`, or a recovery from one that hasn't finished. Never refuses on its own. */
      lowered: boolean;
    };

export type Admission =
  | { admit: true }
  | { refuse: 'noLedger' | 'busy' | 'predatesDoubleEntry' | 'unreadableVersion' }
  | { refuse: 'needsNewerApp'; floor: string };

/** How long the probe waits on another connection's lock (design §2.1.1). */
export const PROBE_BUSY_TIMEOUT_MS = 5000;

const ISO_VERSION = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;

/** A version field is `YYYY-MM-DDTHH:MM:SSZ`, compared byte-wise (design §1.2). */
export function isIsoVersion(v: unknown): v is string {
  return typeof v === 'string' && ISO_VERSION.test(v);
}

interface SqliteErrorLike {
  code?: unknown;
  errno?: unknown;
}

/** SQLITE_READONLY_ROLLBACK (776), SQLITE_READONLY_RECOVERY (264) and
 *  SQLITE_CANTOPEN (14): a read-only connection can't read the file until
 *  something rolls back or recovers it. better-sqlite3 names the code;
 *  bun:sqlite also gives the extended number. */
export function needsRecoveryOpen(err: unknown): boolean {
  const e = (err ?? {}) as SqliteErrorLike;
  if (e.code === 'SQLITE_READONLY_ROLLBACK' || e.code === 'SQLITE_READONLY_RECOVERY') return true;
  if (typeof e.code === 'string' && /^SQLITE_CANTOPEN(_|$)/.test(e.code)) return true;
  return e.errno === 776 || e.errno === 264 || e.errno === 14;
}

/** SQLITE_READONLY_DIRECTORY (1544): better-sqlite3's answer, on the
 *  read-only open, for a WAL ledger in a folder nothing can write to. bun and
 *  GRDB give SQLITE_CANTOPEN (14) there, and their recovery open then fails
 *  too, so the file is Malformed(cannotOpen). 1544 goes straight to the same
 *  answer, with no recovery open: every runtime agrees, and a folder that
 *  can't be written is never written to. */
export function isReadOnlyFolder(err: unknown): boolean {
  const e = (err ?? {}) as SqliteErrorLike;
  return e.code === 'SQLITE_READONLY_DIRECTORY' || e.errno === 1544;
}

/** SQLITE_BUSY, in any of its extended forms. */
export function isBusyError(err: unknown): boolean {
  return isBusy(err);
}

function isBusy(err: unknown): boolean {
  const e = (err ?? {}) as SqliteErrorLike;
  return (typeof e.code === 'string' && /^SQLITE_BUSY(_|$)/.test(e.code)) || e.errno === 5;
}

/** Look at the ledger at `file` without changing it. Errors other than the
 *  three the recovery open answers, and busy, are not the probe's to
 *  classify: they propagate, as any open failure does today. */
export async function probe(
  file: string,
  purpose: ProbePurpose,
  opts?: { busyTimeoutMs?: number },
): Promise<Probe> {
  const st = statSync(file, { throwIfNoEntry: false });
  if (!st) return purpose === 'live' ? { kind: 'fresh' } : { kind: 'noLedger' };
  // A folder (or anything else that isn't a file) where the ledger should be:
  // nothing to open. Opening it anyway fails differently by driver
  // (better-sqlite3: SQLITE_IOERR_READ, which would propagate; bun and
  // GRDB: SQLITE_CANTOPEN twice), so it is classified before any open.
  if (!st.isFile()) return { kind: 'malformed', reason: 'cannotOpen' };
  const busyTimeoutMs = opts?.busyTimeoutMs ?? PROBE_BUSY_TIMEOUT_MS;

  let first: unknown;
  try {
    return await readOnly(file, purpose, busyTimeoutMs);
  } catch (err) {
    first = err;
  }
  if (isBusy(first)) return { kind: 'busy' };
  if (isReadOnlyFolder(first)) return { kind: 'malformed', reason: 'cannotOpen' };
  if (!needsRecoveryOpen(first)) throw first;

  // At most once per probe; a second failure is the file's, not the crash's.
  try {
    await recoveryOpen(file, busyTimeoutMs);
    return await readOnly(file, purpose, busyTimeoutMs);
  } catch (err) {
    if (isBusy(err)) return { kind: 'busy' };
    return { kind: 'malformed', reason: 'cannotOpen' };
  }
}

/** Design §2.1.1: read-write with no pragmas, `SELECT count(*) FROM
 *  sqlite_master`, close. SQLite itself rolls back a hot journal, recovers a
 *  WAL, and (as the last connection) checkpoints the `-wal` into the main
 *  file. Each leaves only committed content. It runs no finch SQL. */
async function recoveryOpen(file: string, busyTimeoutMs: number): Promise<void> {
  const db = await openDb(file, { readonly: false, busyTimeoutMs });
  try {
    db.prepare('SELECT count(*) FROM sqlite_master').all();
  } finally {
    db.close();
  }
}

async function readOnly(file: string, purpose: ProbePurpose, busyTimeoutMs: number): Promise<Probe> {
  const db = await openDb(file, { readonly: true, busyTimeoutMs });
  try {
    return classify(db, purpose);
  } finally {
    db.close();
  }
}

/** Run `fn` on a read-only connection to `file`, with the same one recovery
 *  open the probe makes when SQLite needs it first (a hot journal, or a WAL
 *  ledger with no sidecars yet). For reading a ledger this build has refused
 *  (an as-is export, or the copy kept before it is replaced, design §2.3):
 *  it runs no pragma and no finch SQL. Every failure propagates. */
export async function withReadOnly<T>(
  file: string,
  fn: (db: SqliteDriver) => T,
  opts?: { busyTimeoutMs?: number },
): Promise<T> {
  const busyTimeoutMs = opts?.busyTimeoutMs ?? PROBE_BUSY_TIMEOUT_MS;
  const run = async () => {
    const db = await openDb(file, { readonly: true, busyTimeoutMs });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  try {
    return await run();
  } catch (err) {
    if (!needsRecoveryOpen(err)) throw err;
  }
  await recoveryOpen(file, busyTimeoutMs);
  return run();
}

function classify(db: SqliteDriver, purpose: ProbePurpose): Probe {
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'")
      .all()
      .map((r) => String(r.name)),
  );
  // An empty file is not a backup.
  if (tables.size === 0) return purpose === 'live' ? { kind: 'fresh' } : { kind: 'noLedger' };

  if (tables.has('categories')) {
    const cols = db.prepare('PRAGMA table_info(categories)').all();
    if (!cols.some((c) => String(c.name) === 'system')) return { kind: 'preDoubleEntry' };
  }

  const meta: Row = tables.has('db_metadata')
    ? (db.prepare('SELECT * FROM db_metadata WHERE id = 1').all()[0] ?? {})
    : {};
  return fromMetadata(meta);
}

/** Design §2.1, from `SELECT * FROM db_metadata WHERE id = 1`: no table or no
 *  row reads as schema `""` and the rest NULL. Exported for the stamping code,
 *  which needs the same reading of the same row. */
export function fromMetadata(meta: Row): Probe {
  const s = meta.schema_version ?? '';
  const c = meta.contract_version ?? null;
  const m = meta.min_reader_version ?? null;
  const unreadable: Probe = { kind: 'malformed', reason: 'unreadableVersion' };
  if (typeof s !== 'string' || (s !== '' && !isIsoVersion(s))) return unreadable;
  if (c !== null && !isIsoVersion(c)) return unreadable;
  if (m !== null && !isIsoVersion(m)) return unreadable;

  // A new build writes all three in one transaction; only tampering splits them.
  if ((c === null) !== (m === null)) return { kind: 'malformed', reason: 'inconsistent' };
  if (c !== null && m !== null && m > c) return { kind: 'malformed', reason: 'inconsistent' };

  const freshVisit = c !== null && s < c;
  return {
    kind: 'file',
    schema: s,
    contract: c,
    floor: c !== null && m !== null ? m : s,
    freshVisit,
    lowered: freshVisit || meta.lowered_pending === 1,
  };
}

/** The pack format for a database this build exports (design §1.6): `"2"`
 *  when its floor is above FROZEN_VERSION, and for any database the probe
 *  wouldn't admit, so a build that can't check floors refuses it; otherwise
 *  `"1"`, which every build reads. */
export function packFormatFor(p: Probe): '1' | '2' {
  if (p.kind === 'file') return p.floor > FROZEN_VERSION ? '2' : '1';
  return '2';
}

/** Turn a probe into admit or refuse. A manifest's `min_reader_version`
 *  counts only when it is a version; the stricter of it and the database's
 *  floor wins (design §1.1). */
export function admit(
  p: Probe,
  manifest?: { min_reader_version?: unknown } | null,
  readerVersion: string = SCHEMA_VERSION,
): Admission {
  switch (p.kind) {
    case 'fresh':
      return { admit: true };
    case 'noLedger':
      return { refuse: 'noLedger' };
    case 'busy':
      return { refuse: 'busy' };
    case 'preDoubleEntry':
      return { refuse: 'predatesDoubleEntry' };
    case 'malformed':
      return { refuse: 'unreadableVersion' };
    case 'file': {
      const claimed = manifest?.min_reader_version;
      const floor = isIsoVersion(claimed) && claimed > p.floor ? claimed : p.floor;
      return floor > readerVersion ? { refuse: 'needsNewerApp', floor } : { admit: true };
    }
  }
}
