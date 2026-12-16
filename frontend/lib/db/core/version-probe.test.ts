import { test, expect, beforeEach, afterEach, describe } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probe, admit, needsRecoveryOpen, isReadOnlyFolder, isIsoVersion, type Probe } from './version-probe';
import { parsePack, extractPack } from './pack';
import { SCHEMA_VERSION, FROZEN_VERSION } from './schema';

// The version probe (plans/2026-12-15-contract-and-versions-design.md §2.1):
// a read-only look at a ledger before anything opens it for real. The fixtures
// are shared with FinchCore's VersionProbeTests, and `expected.json` beside
// them is what both engines must answer for each one.
const FIXTURES = path.join(
  import.meta.dir, '..', '..', '..', '..',
  'ios/FinchCore/Tests/FinchCoreTests/VersionProbe',
);

interface Expected {
  /** Every answer holds for a reader from `readersFrom` up to, not including, `readersBelow`. */
  readersFrom: string;
  readersBelow: string;
  databases: Record<string, { probe: Probe; admit: unknown }>;
  packs: Record<string, {
    packFormatVersion: string;
    minReaderVersion: string | null;
    probeImport: Probe;
    admitWithManifest: unknown;
  }>;
}
const expected = JSON.parse(
  await fs.readFile(path.join(FIXTURES, 'expected.json'), 'utf8'),
) as Expected;

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-version-probe-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

/** A fixture and its sidecars, copied into this test's own folder: a probe may
 *  recover a file, so the committed copy is never probed in place. */
async function copyFixture(name: string): Promise<string> {
  const to = path.join(dir, name);
  for (const sfx of ['', '-journal', '-wal', '-shm']) {
    const from = path.join(FIXTURES, name + sfx);
    if (existsSync(from)) await fs.copyFile(from, to + sfx);
  }
  return to;
}

test('every fixture has an answer in expected.json, and every answer a fixture', async () => {
  const files = await fs.readdir(FIXTURES);
  expect(Object.keys(expected.databases).sort()).toEqual(files.filter((f) => f.endsWith('.sqlite3')).sort());
  expect(Object.keys(expected.packs).sort()).toEqual(files.filter((f) => f.endsWith('.finch')).sort());
});

test("the fixtures' answers hold for this build: it reads from FROZEN_VERSION and below the too-new version", () => {
  expect(expected.readersFrom).toBe(FROZEN_VERSION);
  expect(SCHEMA_VERSION >= expected.readersFrom).toBe(true);
  expect(SCHEMA_VERSION < expected.readersBelow).toBe(true);
});

describe('each fixture database', () => {
  for (const [name, want] of Object.entries(expected.databases)) {
    test(`${name}: the same probe and admission as FinchCore`, async () => {
      for (const purpose of ['live', 'import'] as const) {
        const file = await copyFixture(name);
        const got = await probe(file, purpose);
        expect(got).toEqual(want.probe);
        expect(admit(got)).toEqual(want.admit as ReturnType<typeof admit>);
        await fs.rm(file, { force: true });
      }
    });
  }
});

describe('each fixture pack', () => {
  for (const [name, want] of Object.entries(expected.packs)) {
    test(`${name}: parses, and its database probes as an import`, async () => {
      const parsed = await parsePack(new Uint8Array(await fs.readFile(path.join(FIXTURES, name))));
      expect(parsed.manifest.pack_format_version).toBe(want.packFormatVersion);
      expect(parsed.manifest.min_reader_version ?? null).toBe(want.minReaderVersion);
      const extracted = await extractPack(parsed, path.join(dir, 'staged'));
      const got = await probe(extracted.dbPath, 'import');
      expect(got).toEqual(want.probeImport);
      expect(admit(got, parsed.manifest)).toEqual(want.admitWithManifest as ReturnType<typeof admit>);
    });
  }
});

describe('a hot journal', () => {
  test('is the crash case: read-only, the file cannot be read until it is rolled back', async () => {
    const file = await copyFixture('hot-journal.sqlite3');
    expect(existsSync(`${file}-journal`)).toBe(true);
    const ro = new Database(file, { readonly: true });
    try {
      expect(() => ro.prepare('SELECT schema_version FROM db_metadata').all()).toThrow(
        /readonly database/,
      );
    } finally {
      ro.close();
    }
  });

  test('is recovered, then probed: only committed rows remain', async () => {
    const file = await copyFixture('hot-journal.sqlite3');
    const got = await probe(file, 'live');
    expect(got).toEqual(expected.databases['hot-journal.sqlite3'].probe);
    expect(existsSync(`${file}-journal`)).toBe(false);
    const db = new Database(file, { readonly: true });
    try {
      const rows = db.prepare('SELECT v FROM committed_rows ORDER BY id').all() as { v: string }[];
      expect(rows).toHaveLength(2000);
      expect(rows.every((r) => /^committed-\d+-c+$/.test(r.v))).toBe(true);
    } finally {
      db.close();
    }
  });

  test('the recovery open runs no pragma and no migration', async () => {
    const file = await copyFixture('hot-journal.sqlite3');
    await probe(file, 'live');
    const db = new Database(file, { readonly: true });
    try {
      // Still a rollback-journal file: nothing switched it to WAL.
      expect(db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'delete' });
      expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 0 });
      // The same two tables the writer made, and nothing a migration or seed adds.
      const names = db.prepare("SELECT name FROM sqlite_master ORDER BY name").all();
      expect(names).toEqual([{ name: 'committed_rows' }, { name: 'db_metadata' }]);
    } finally {
      db.close();
    }
    expect(existsSync(`${file}-wal`)).toBe(false);
  });
});

describe('files that are not ledgers yet', () => {
  test('a missing file is a fresh ledger when live, and no ledger when imported', async () => {
    const file = path.join(dir, 'missing.sqlite3');
    expect(await probe(file, 'live')).toEqual({ kind: 'fresh' });
    expect(await probe(file, 'import')).toEqual({ kind: 'noLedger' });
    expect(existsSync(file)).toBe(false);
    expect(admit({ kind: 'fresh' })).toEqual({ admit: true });
    expect(admit({ kind: 'noLedger' })).toEqual({ refuse: 'noLedger' });
  });

  test('an empty file is the same: no table outside sqlite_%', async () => {
    const file = path.join(dir, 'empty.sqlite3');
    await fs.writeFile(file, new Uint8Array(0));
    expect(await probe(file, 'live')).toEqual({ kind: 'fresh' });
    expect(await probe(file, 'import')).toEqual({ kind: 'noLedger' });
  });
});

describe('reading without writing', () => {
  test('a probe leaves a ledger byte-for-byte as it was', async () => {
    const file = await copyFixture('frozen.sqlite3');
    const before = await fs.readFile(file);
    await probe(file, 'live');
    expect(Buffer.compare(await fs.readFile(file), before)).toBe(0);
    for (const sfx of ['-journal', '-wal']) expect(existsSync(file + sfx)).toBe(false);
  });
});

describe('busy', () => {
  test('a ledger another connection holds is Busy, not Malformed, and is refused', async () => {
    const file = await copyFixture('frozen.sqlite3');
    const holder = new Database(file);
    holder.exec('BEGIN EXCLUSIVE');
    holder.exec("UPDATE db_metadata SET app_version = 'held'");
    try {
      const got = await probe(file, 'live', { busyTimeoutMs: 50 });
      expect(got).toEqual({ kind: 'busy' });
      expect(admit(got)).toEqual({ refuse: 'busy' });
    } finally {
      holder.exec('ROLLBACK');
      holder.close();
    }
  });

  test('the default wait is five seconds', async () => {
    const { PROBE_BUSY_TIMEOUT_MS } = await import('./version-probe');
    expect(PROBE_BUSY_TIMEOUT_MS).toBe(5000);
  });
});

describe('the recovery open', () => {
  test('runs on SQLITE_READONLY_ROLLBACK, SQLITE_READONLY_RECOVERY and SQLITE_CANTOPEN only', () => {
    // better-sqlite3 names the code; bun:sqlite names it and gives the number.
    for (const code of ['SQLITE_READONLY_ROLLBACK', 'SQLITE_READONLY_RECOVERY', 'SQLITE_CANTOPEN']) {
      expect(needsRecoveryOpen({ code })).toBe(true);
    }
    for (const errno of [776, 264, 14]) expect(needsRecoveryOpen({ code: 'X', errno })).toBe(true);
    for (const code of ['SQLITE_BUSY', 'SQLITE_NOTADB', 'SQLITE_CORRUPT', 'SQLITE_READONLY']) {
      expect(needsRecoveryOpen({ code })).toBe(false);
    }
    expect(needsRecoveryOpen(new Error('plain'))).toBe(false);
  });

  test('a second failure is Malformed(cannotOpen)', async () => {
    // A hot journal in a folder nothing can write to: read-only it fails with
    // 776, and the recovery open can't remove the journal (SQLITE_IOERR_DELETE).
    // The same on bun:sqlite, better-sqlite3 and GRDB.
    const ro = path.join(dir, 'read-only');
    await fs.mkdir(ro);
    for (const sfx of ['', '-journal']) {
      await fs.copyFile(path.join(FIXTURES, `hot-journal.sqlite3${sfx}`), path.join(ro, `hot.sqlite3${sfx}`));
    }
    await fs.chmod(ro, 0o555);
    try {
      const got = await probe(path.join(ro, 'hot.sqlite3'), 'live');
      expect(got).toEqual({ kind: 'malformed', reason: 'cannotOpen' });
      expect(admit(got)).toEqual({ refuse: 'unreadableVersion' });
    } finally {
      await fs.chmod(ro, 0o755);
    }
  });

  test('a folder nothing can write to is Malformed(cannotOpen) on every driver, and is never written', () => {
    // better-sqlite3 (the web server's driver) fails a WAL ledger's open there
    // with SQLITE_READONLY_DIRECTORY (1544) where bun and GRDB give
    // SQLITE_CANTOPEN (14) and then fail the recovery open. 1544 goes straight
    // to cannotOpen, with no recovery open, so every runtime agrees. The real
    // open is run under Node by scripts/check-version-gates-node.ts.
    for (const e of [{ code: 'SQLITE_READONLY_DIRECTORY' }, { code: 'X', errno: 1544 }]) {
      expect(isReadOnlyFolder(e)).toBe(true);
      expect(needsRecoveryOpen(e)).toBe(false);
    }
    for (const e of [{ code: 'SQLITE_READONLY' }, { code: 'SQLITE_CANTOPEN' }, { errno: 8 }, new Error('x')]) {
      expect(isReadOnlyFolder(e)).toBe(false);
    }
  });

  test('a WAL ledger in a folder nothing can write to is Malformed(cannotOpen), and unchanged', async () => {
    const ro = path.join(dir, 'read-only-wal');
    await fs.mkdir(ro);
    await fs.copyFile(path.join(FIXTURES, 'wal-no-sidecars.sqlite3'), path.join(ro, 'wal.sqlite3'));
    const before = await fs.readFile(path.join(ro, 'wal.sqlite3'));
    await fs.chmod(ro, 0o555);
    try {
      expect(await probe(path.join(ro, 'wal.sqlite3'), 'live')).toEqual({ kind: 'malformed', reason: 'cannotOpen' });
    } finally {
      await fs.chmod(ro, 0o755);
    }
    expect((await fs.readFile(path.join(ro, 'wal.sqlite3'))).equals(before)).toBe(true);
    expect(await fs.readdir(ro)).toEqual(['wal.sqlite3']);
  });

  test('a path that is not a file is Malformed(cannotOpen), before anything opens it', async () => {
    // Opened anyway, a folder fails differently by driver: better-sqlite3 (the
    // server's) throws SQLITE_IOERR_READ, bun:sqlite gives SQLITE_CANTOPEN twice.
    const file = path.join(dir, 'a-folder.sqlite3');
    await fs.mkdir(file);
    for (const purpose of ['live', 'import'] as const) {
      expect(await probe(file, purpose)).toEqual({ kind: 'malformed', reason: 'cannotOpen' });
    }
  });

  test('any other failure is not the probe\'s to classify: it propagates', async () => {
    const file = path.join(dir, 'not-sqlite.sqlite3');
    await fs.writeFile(file, 'this is not a database, just text long enough to have a header');
    await expect(probe(file, 'import')).rejects.toThrow();
  });
});

describe('admit', () => {
  const file = (floor: string): Extract<Probe, { kind: 'file' }> => ({
    kind: 'file', schema: floor, contract: null, floor, freshVisit: false, lowered: false,
  });

  test('admits a floor at or below the reader version, refuses one above', () => {
    expect(admit(file(FROZEN_VERSION))).toEqual({ admit: true });
    expect(admit(file(SCHEMA_VERSION))).toEqual({ admit: true });
    expect(admit(file('2026-10-19T00:00:01Z'), null, FROZEN_VERSION)).toEqual({
      refuse: 'needsNewerApp', floor: '2026-10-19T00:00:01Z',
    });
    expect(admit(file('2026-10-19T00:00:01Z'), null, '2026-10-19T00:00:01Z')).toEqual({ admit: true });
    expect(admit(file('2999-01-01T00:00:00Z'))).toEqual({ refuse: 'needsNewerApp', floor: '2999-01-01T00:00:00Z' });
  });

  test('the stricter of the database and the manifest wins', () => {
    expect(admit(file(FROZEN_VERSION), { min_reader_version: '2999-01-01T00:00:00Z' })).toEqual({
      refuse: 'needsNewerApp', floor: '2999-01-01T00:00:00Z',
    });
    expect(admit(file('2999-01-01T00:00:00Z'), { min_reader_version: FROZEN_VERSION })).toEqual({
      refuse: 'needsNewerApp', floor: '2999-01-01T00:00:00Z',
    });
  });

  test('a manifest field that is absent, "unknown" or not a version makes no claim', () => {
    for (const m of [{}, { min_reader_version: 'unknown' }, { min_reader_version: '7' }, { min_reader_version: 7 }]) {
      expect(admit(file(FROZEN_VERSION), m)).toEqual({ admit: true });
    }
  });

  test('lowered never refuses on its own', () => {
    expect(admit({ ...file(FROZEN_VERSION), contract: '2026-10-19T00:00:01Z', freshVisit: true, lowered: true }))
      .toEqual({ admit: true });
  });

  test('the other kinds', () => {
    expect(admit({ kind: 'preDoubleEntry' })).toEqual({ refuse: 'predatesDoubleEntry' });
    for (const reason of ['cannotOpen', 'unreadableVersion', 'inconsistent'] as const) {
      expect(admit({ kind: 'malformed', reason })).toEqual({ refuse: 'unreadableVersion' });
    }
  });
});

test('a version is exactly the timestamp shape, in ASCII digits', () => {
  expect(isIsoVersion('2026-10-19T00:00:00Z')).toBe(true);
  for (const bad of ['', '7', '2026-10-19', '2026-10-19T00:00:00', '2026-10-19T00:00:00.000Z',
    '2026-10-19 00:00:00Z', '٢٠٢٦-10-19T00:00:00Z', ' 2026-10-19T00:00:00Z', 7, null]) {
    expect(isIsoVersion(bad)).toBe(false);
  }
});
