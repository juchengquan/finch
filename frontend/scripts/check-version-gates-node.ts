// frontend/scripts/check-version-gates-node.ts — the version checks on the web
// server's own runtime: Node with better-sqlite3. `bun test` runs bun:sqlite,
// which differs from better-sqlite3 in ways these paths touch (a WAL ledger in
// a read-only folder fails with SQLITE_READONLY_DIRECTORY, 1544, under
// better-sqlite3 and SQLITE_CANTOPEN under bun; better-sqlite3 deletes a
// closed file's -wal where bun truncates it). So each path is run here too:
// the live probe in open(), the refusals' statuses, every import path, the
// staged copy's seal, the swap's completion marker at each crash point, the
// `.kept.` copy and the as-is export, including copies of a ledger edited
// since its import (a stale checksum) and of one in a read-only folder.
//
// Run from frontend/ (not part of `bun test`; it refuses to run under bun):
//   JITI_ALIAS='{"@":"'"$PWD"'"}' node node_modules/jiti/lib/jiti-cli.mjs scripts/check-version-gates-node.ts
// Exits non-zero when a check fails. Everything it writes is in its own
// temporary folder, removed at the end.

import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openDb, execFor, applyPragmaBootstrap, driverName } from '@/lib/db/core/driver';
import { applySchema, migrate } from '@/lib/db/core/schema';
import { seedDatabase } from '@/lib/db/core/seed';
import { probe } from '@/lib/db/core/version-probe';
import { LedgerRefusedError, LedgerBusyError, ImportRefusedError } from '@/lib/db/core/refusal';
import { ContractStepError } from '@/lib/db/core/contract-runner';
import { sealStagedFile } from '@/lib/db/core/staged-import';
import { buildPack, parsePack, extractPack } from '@/lib/db/core/pack';
import { errorResponse } from '@/lib/api-error';
import * as server from '@/lib/db/core/server';
import { GET as exportRoute } from '@/app/api/export/route';

const FIXTURES = path.resolve('..', 'ios/FinchCore/Tests/FinchCoreTests/VersionProbe');

interface Expected {
  databases: Record<string, { probe: unknown; admit: { admit?: true; refuse?: string } }>;
}

const failures: string[] = [];
let passed = 0;
async function check(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL  ${name}\n      ${(err as Error).stack ?? err}`);
  }
}
function assert(cond: unknown, what: string): asserts cond {
  if (!cond) throw new Error(what);
}

let root: string;
let dir: string;
const live = () => path.join(dir, 'finch.sqlite3');

/** A fresh, empty data folder, and no cached connection or refusal. */
async function freshDir(): Promise<void> {
  server._resetServerDbForTests();
  dir = await fs.mkdtemp(path.join(root, 'data-'));
  process.env.FINCH_DB_DIR = dir;
}

async function fixtureAsLive(name: string): Promise<void> {
  for (const sfx of ['', '-journal', '-wal', '-shm']) {
    const from = path.join(FIXTURES, name + sfx);
    if (existsSync(from)) await fs.copyFile(from, live() + sfx);
  }
}

const fixtureBytes = async (name: string) => new Uint8Array(await fs.readFile(path.join(FIXTURES, name)));

async function rejection(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  );
}

/** A seeded ledger with its metadata row, as one self-contained file's bytes. */
async function ledgerBytes(marker: string): Promise<Uint8Array> {
  const db = await openDb(':memory:');
  const file = path.join(root, `src-${Math.random().toString(36).slice(2)}.sqlite3`);
  try {
    applyPragmaBootstrap(db);
    const exec = execFor(db);
    await applySchema(exec);
    await seedDatabase(exec);
    await migrate(exec, { fresh: true });
    await exec('UPDATE ledgers SET name = ?', [marker]);
    db.prepare('VACUUM INTO ?').run(file);
    return new Uint8Array(await fs.readFile(file));
  } finally {
    db.close();
    await fs.rm(file, { force: true });
  }
}

async function packOf(dbBytes: Uint8Array): Promise<Uint8Array> {
  return (
    await buildPack({
      dbBytes,
      attachmentFiles: [],
      meta: { appVersion: 'node-check', schemaVersion: 'unknown', exportedAt: '2026-12-15T00:00:00Z', rowCounts: {} },
    })
  ).bytes;
}

/** A too-new ledger in WAL mode whose newest row is only in its -wal, as the
 *  live file: copied while its writer still holds the row. */
async function tooNewWalLedgerAsLive(): Promise<void> {
  const src = path.join(root, `wal-src-${Math.random().toString(36).slice(2)}.sqlite3`);
  await fs.copyFile(path.join(FIXTURES, 'too-new.sqlite3'), src);
  const writer = await openDb(src);
  writer.exec('PRAGMA journal_mode = WAL');
  writer.exec('PRAGMA wal_autocheckpoint = 0');
  writer.exec("CREATE TABLE only_in_wal (v TEXT); INSERT INTO only_in_wal VALUES ('newest')");
  for (const sfx of ['', '-wal', '-shm']) await fs.copyFile(src + sfx, live() + sfx);
  writer.close();
}

/** A seeded ledger named `name` with one receipt row, packed with the
 *  receipt file, whose contents are `contents`. */
async function packWithReceipt(name: string, contents: string): Promise<Uint8Array> {
  const db = await openDb(':memory:');
  const file = path.join(root, `rsrc-${Math.random().toString(36).slice(2)}.sqlite3`);
  const receipt = path.join(root, `r-${Math.random().toString(36).slice(2)}.jpg`);
  try {
    applyPragmaBootstrap(db);
    const exec = execFor(db);
    await applySchema(exec);
    await seedDatabase(exec);
    await migrate(exec, { fresh: true });
    await exec('UPDATE ledgers SET name = ?', [name]);
    const [entry] = await exec('SELECT id, ledger_id FROM entries ORDER BY id LIMIT 1');
    const id = `att-${name.toLowerCase()}`;
    const rel = `attachments/${String(entry.id)}/${id}.jpg`;
    await fs.writeFile(receipt, contents);
    await exec(
      `INSERT INTO entry_attachments
         (id, ledger_id, entry_id, kind, rel_path, mime_type, byte_size, sha256, original_filename, created_at, updated_at)
       VALUES (?, ?, ?, 'image', ?, 'image/jpeg', ?, ?, NULL, datetime('now'), datetime('now'))`,
      [id, String(entry.ledger_id), String(entry.id), rel, contents.length, createHash('sha256').update(contents).digest('hex')],
    );
    db.prepare('VACUUM INTO ?').run(file);
    return (
      await buildPack({
        dbBytes: new Uint8Array(await fs.readFile(file)),
        attachmentFiles: [{ id, relPath: rel, absPath: receipt }],
        meta: { appVersion: 'node-check', schemaVersion: 'unknown', exportedAt: '2026-12-15T00:00:00Z', rowCounts: {} },
      })
    ).bytes;
  } finally {
    db.close();
    await fs.rm(file, { force: true });
    await fs.rm(receipt, { force: true });
  }
}

/** Every file under a folder, as `relative path → contents`, sorted. */
async function filesUnder(at: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (d: string): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else out[path.relative(at, p)] = await fs.readFile(p, 'utf8');
    }
  };
  await walk(at);
  return out;
}

async function onlyInWalRows(dbFile: string): Promise<unknown[]> {
  const db = await openDb(dbFile);
  try {
    return db.prepare('SELECT v FROM only_in_wal').all();
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  assert(driverName() === 'better-sqlite3', `this check is for better-sqlite3; it is running ${driverName()}`);
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-node-check-'));
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  const expected = JSON.parse(await fs.readFile(path.join(FIXTURES, 'expected.json'), 'utf8')) as Expected;
  const refused = Object.entries(expected.databases).filter(([, w]) => w.admit.refuse);
  const admitted = Object.entries(expected.databases).filter(([, w]) => w.admit.admit);

  try {
    for (const [name, want] of Object.entries(expected.databases)) {
      await check(`probe ${name} as on bun and GRDB`, async () => {
        const f = path.join(root, `probe-${name}`);
        for (const sfx of ['', '-journal']) {
          if (existsSync(path.join(FIXTURES, name + sfx))) await fs.copyFile(path.join(FIXTURES, name + sfx), f + sfx);
        }
        assert(JSON.stringify(await probe(f, 'live')) === JSON.stringify(want.probe), `probe of ${name}`);
      });
    }

    await check('a WAL ledger in a read-only folder: 1544 is Malformed(cannotOpen), nothing written', async () => {
      const ro = path.join(root, 'read-only');
      await fs.mkdir(ro);
      const f = path.join(ro, 'wal.sqlite3');
      await fs.copyFile(path.join(FIXTURES, 'wal-no-sidecars.sqlite3'), f);
      const before = await fs.readFile(f);
      await fs.chmod(ro, 0o555);
      try {
        const got = await probe(f, 'live');
        assert(JSON.stringify(got) === JSON.stringify({ kind: 'malformed', reason: 'cannotOpen' }), JSON.stringify(got));
      } finally {
        await fs.chmod(ro, 0o755);
      }
      assert((await fs.readFile(f)).equals(before), 'main file changed');
      assert(JSON.stringify(await fs.readdir(ro)) === JSON.stringify(['wal.sqlite3']), 'a sidecar was made');
    });

    await check('the same ledger as the live file: refused as unreadable, 409', async () => {
      await freshDir();
      await fs.copyFile(path.join(FIXTURES, 'wal-no-sidecars.sqlite3'), live());
      await fs.chmod(dir, 0o555);
      try {
        const err = await rejection(server.getServerDb());
        assert(err instanceof LedgerRefusedError, `got ${String(err)}`);
        assert(err.code === 'error.ledgerRefused.unreadable', err.code);
        assert(errorResponse(err, 500).status === 409, 'status');
      } finally {
        await fs.chmod(dir, 0o755);
      }
    });

    for (const [name, want] of refused) {
      // These fixtures are rollback-journal files: nothing makes a sidecar. (A
      // WAL ledger with no sidecars can get an empty -wal and a -shm; below.)
      await check(`open ${name}: refused (${want.admit.refuse}), bytes unchanged, no file made beside it`, async () => {
        await freshDir();
        await fixtureAsLive(name);
        const before = await fs.readFile(live());
        const err = await rejection(server.getServerDb());
        assert(err instanceof LedgerRefusedError, `got ${String(err)}`);
        assert((await fs.readFile(live())).equals(before), 'live file changed');
        assert((await fs.readdir(dir)).join() === 'finch.sqlite3', `beside it: ${(await fs.readdir(dir)).join()}`);
        assert((await rejection(server.readState())) instanceof LedgerRefusedError, 'readState');
        assert((await rejection(server.autoBackup({ force: true }))) instanceof LedgerRefusedError, 'autoBackup');
      });
    }

    await check('a too-new WAL ledger with rows only in its -wal: refused; main file and -wal unchanged', async () => {
      await freshDir();
      await tooNewWalLedgerAsLive();
      const main = await fs.readFile(live());
      const wal = await fs.readFile(`${live()}-wal`);
      assert(wal.length > 0, 'the fixture has rows in its -wal');
      assert((await rejection(server.getServerDb())) instanceof LedgerRefusedError, 'not refused');
      assert((await rejection(server.readState())) instanceof LedgerRefusedError, 'readState');
      await server.exportPackBytes();
      await server.exportDbBytes();
      assert((await fs.readFile(live())).equals(main), 'main file changed');
      assert((await fs.readFile(`${live()}-wal`)).equals(wal), '-wal changed');
    });

    await check('a too-new WAL ledger with no sidecars: refused; main file unchanged, any -wal empty', async () => {
      await freshDir();
      const src = path.join(root, `walns-${Math.random().toString(36).slice(2)}.sqlite3`);
      await fs.copyFile(path.join(FIXTURES, 'too-new.sqlite3'), src);
      const w = await openDb(src);
      w.exec('PRAGMA journal_mode = WAL');
      w.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      w.close();
      await fs.copyFile(src, live());
      const main = await fs.readFile(live());
      assert((await rejection(server.getServerDb())) instanceof LedgerRefusedError, 'not refused');
      assert((await fs.readFile(live())).equals(main), 'main file changed');
      const wal = await fs.stat(`${live()}-wal`).catch(() => null);
      assert((wal?.size ?? 0) === 0, `-wal has ${wal?.size} bytes`);
    });

    // The hot journal's file is a toy, not a ledger: admitted (its journal
    // rolled back), then the baseline upgrade refuses its unknown table.
    for (const [name] of admitted.filter(([n]) => n !== 'hot-journal.sqlite3')) {
      await check(`open ${name}: admitted, and opens`, async () => {
        await freshDir();
        await fixtureAsLive(name);
        const db = await server.getServerDb();
        const [row] = await db.exec('SELECT app_name FROM db_metadata WHERE id = 1');
        assert(row?.app_name === 'finch', 'metadata row');
      });
    }

    await check('open hot-journal.sqlite3: admitted, then the upgrade refuses its unknown table', async () => {
      await freshDir();
      await fixtureAsLive('hot-journal.sqlite3');
      const err = await rejection(server.getServerDb());
      assert(err instanceof ContractStepError, `not a step failure: ${String(err)}`);
      assert(String((err as Error).message).includes('unknown table committed_rows'), String((err as Error).message));
    });

    await check('a busy live file: 503, and not remembered', async () => {
      await freshDir();
      await fixtureAsLive('frozen.sqlite3');
      const holder = await openDb(live());
      holder.exec('BEGIN EXCLUSIVE');
      holder.exec("UPDATE db_metadata SET app_version = 'held'");
      const restore = server._setProbeBusyTimeoutForTests(50);
      try {
        const err = await rejection(server.getServerDb());
        assert(err instanceof LedgerBusyError, `got ${String(err)}`);
        assert(errorResponse(err, 500).status === 503, 'status');
      } finally {
        restore();
        holder.exec('ROLLBACK');
        holder.close();
      }
      await server.getServerDb();
    });

    for (const [name, want] of refused) {
      await check(`import ${name} (database and pack): refused, live unchanged, no backup`, async () => {
        await freshDir();
        await server.getServerDb();
        const before = await fs.readFile(live());
        const bytes = await fixtureBytes(name);
        for (const run of [() => server.importDbBytes(bytes), async () => server.importPackBytes(await packOf(bytes))]) {
          const err = await rejection(run());
          assert(err instanceof ImportRefusedError, `got ${String(err)}`);
          assert(err.reason === want.admit.refuse, `${err.reason} != ${want.admit.refuse}`);
        }
        assert((await fs.readFile(live())).equals(before), 'live file changed');
        assert((await server.listBackups()).length === 0, 'a backup was written');
      });
    }

    for (const pack of ['empty.finch', 'format-2.finch']) {
      await check(`import ${pack}: refused`, async () => {
        await freshDir();
        await server.getServerDb();
        const err = await rejection(server.importPackBytes(await fixtureBytes(pack)));
        assert(err instanceof ImportRefusedError, `got ${String(err)}`);
      });
    }

    await check('restore of a too-new backup: refused, live unchanged', async () => {
      await freshDir();
      await server.getServerDb();
      const name = 'finch-2026-12-01T00-00-00Z.sqlite3.bak';
      await fs.copyFile(path.join(FIXTURES, 'too-new.sqlite3'), path.join(dir, name));
      const before = await fs.readFile(live());
      const err = await rejection(server.restoreBackup(name));
      assert(err instanceof ImportRefusedError && err.reason === 'needsNewerApp', `got ${String(err)}`);
      assert((await fs.readFile(live())).equals(before), 'live file changed');
    });

    await check('import whose rows are only in the staged -wal: the main file alone has them', async () => {
      await freshDir();
      await server.getServerDb();
      await server.importDbBytes(await fixtureBytes('no-metadata.sqlite3'));
      const alone = path.join(dir, 'alone.sqlite3');
      await fs.copyFile(live(), alone);
      const db = await openDb(alone);
      try {
        const rows = db.prepare('SELECT app_name FROM db_metadata WHERE id = 1').all();
        assert(rows[0]?.app_name === 'finch', 'no metadata row in the main file');
      } finally {
        db.close();
      }
    });

    await check('an export, then its import, round-trips (checksum before the upgrade)', async () => {
      await freshDir();
      await server.getServerDb();
      const { bytes } = await server.exportPackBytes();
      const r = await server.importPackBytes(bytes);
      assert(r.ok, 'import');
      const names = (await fs.readdir(dir)).filter((n) => !n.endsWith('.bak')).sort();
      assert(names.join() === 'attachments,finch.sqlite3', `left beside the ledger: ${names.join()}`);
    });

    await check('sealing refuses while another connection holds rows in the -wal', async () => {
      const f = path.join(root, 'seal.sqlite3');
      const db = await openDb(f);
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA wal_autocheckpoint = 0');
      db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('x')");
      const reader = await openDb(f);
      reader.exec('BEGIN');
      reader.prepare('SELECT * FROM t').all();
      try {
        const err = await rejection(sealStagedFile(f, [db]));
        assert(err instanceof Error && /-wal/.test(err.message), `got ${String(err)}`);
      } finally {
        reader.exec('COMMIT');
        reader.close();
      }
    });

    await check('a refused WAL ledger: the as-is export has its -wal rows, format 2, main file untouched', async () => {
      await freshDir();
      await tooNewWalLedgerAsLive();
      assert((await rejection(server.getServerDb())) instanceof LedgerRefusedError, 'not refused');
      const before = await fs.readFile(live());
      const { bytes } = await server.exportPackBytes();
      assert((await fs.readFile(live())).equals(before), 'live main file changed');
      const parsed = await parsePack(bytes);
      assert(parsed.manifest.pack_format_version === '2', 'format');
      assert(parsed.manifest.schema_version === 'unknown', 'schema_version');
      assert(parsed.manifest.min_reader_version === undefined, 'min_reader_version');
      const x = await extractPack(parsed, path.join(root, `x-${Math.random().toString(36).slice(2)}`));
      assert(JSON.stringify(await onlyInWalRows(x.dbPath)) === JSON.stringify([{ v: 'newest' }]), 'wal rows');
    });

    await check('copies of a ledger edited since its import restore once readable (no stale checksum)', async () => {
      await freshDir();
      await server.getServerDb();
      await server.importDbBytes((await server.exportDbBytes()).bytes);
      const [{ checksum }] = await (await server.getServerDb()).exec('SELECT checksum FROM db_metadata WHERE id = 1');
      assert(checksum === null, `live checksum after import: ${String(checksum)}`);
      await server.withWrite(async (exec) => {
        await exec("UPDATE ledgers SET name = 'Edited after import'");
      });
      server._resetServerDbForTests();
      const w = await openDb(live());
      w.prepare('UPDATE db_metadata SET checksum = ?, schema_version = ?, contract_version = ?, min_reader_version = ? WHERE id = 1')
        .run('0'.repeat(64), '2099-01-01T00:00:00Z', '2099-01-01T00:00:00Z', '2099-01-01T00:00:00Z');
      w.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      w.close();
      assert((await rejection(server.getServerDb())) instanceof LedgerRefusedError, 'not refused');
      const asIs = await server.exportPackBytes();
      await server.importDbBytes(await ledgerBytes('Replacement'));
      const kept = (await server.listBackups()).find((b) => b.kept);
      assert(kept, 'no kept copy');
      for (const [i, bytes] of [asIs.bytes, new Uint8Array(await fs.readFile(kept.path))].entries()) {
        const x = await extractPack(await parsePack(bytes), path.join(root, `copy-${i}-${Math.random().toString(36).slice(2)}`));
        const d = await openDb(x.dbPath);
        try {
          const [row] = d.prepare('SELECT checksum FROM db_metadata').all();
          assert(row.checksum === null, `copy ${i} checksum ${String(row.checksum)}`);
          d.prepare('UPDATE db_metadata SET schema_version = ?, contract_version = NULL, min_reader_version = NULL')
            .run('2026-10-19T00:00:00Z');
          d.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } finally {
          d.close();
        }
        await server.importDbBytes(new Uint8Array(await fs.readFile(x.dbPath)));
        const state = await server.readState();
        assert(state.ledgers.every((l) => l.name === 'Edited after import'), `copy ${i}: not the edited ledger`);
      }
    });

    await check('/api/export on a busy ledger: 503', async () => {
      await freshDir();
      await fixtureAsLive('frozen.sqlite3');
      const holder = await openDb(live());
      holder.exec('BEGIN EXCLUSIVE');
      holder.exec("UPDATE db_metadata SET app_version = 'held'");
      const restore = server._setProbeBusyTimeoutForTests(50);
      try {
        for (const q of ['', '?withAttachments=1']) {
          const res = await exportRoute(new Request(`http://localhost/api/export${q}`));
          assert(res.status === 503, `export${q}: ${res.status}`);
        }
      } finally {
        restore();
        holder.exec('ROLLBACK');
        holder.close();
      }
    });

    await check('a refused ledger another connection is writing: the as-is export is busy', async () => {
      await freshDir();
      await fixtureAsLive('too-new.sqlite3');
      assert((await rejection(server.getServerDb())) instanceof LedgerRefusedError, 'not refused');
      const holder = await openDb(live());
      holder.exec('BEGIN EXCLUSIVE');
      holder.exec("UPDATE db_metadata SET app_version = 'held'");
      const restore = server._setProbeBusyTimeoutForTests(50);
      try {
        assert((await rejection(server.exportPackBytes())) instanceof LedgerBusyError, 'pack export not busy');
        const res = await exportRoute(new Request('http://localhost/api/export?withAttachments=1'));
        assert(res.status === 503, `route: ${res.status}`);
      } finally {
        restore();
        holder.exec('ROLLBACK');
        holder.close();
      }
    });

    await check('a refused WAL ledger in a read-only folder (-wal, no -shm: 14) is still exported as it is', async () => {
      await freshDir();
      await tooNewWalLedgerAsLive();
      await fs.rm(`${live()}-shm`);
      const main = await fs.readFile(live());
      const wal = await fs.readFile(`${live()}-wal`);
      await fs.chmod(dir, 0o555);
      let bytes: Uint8Array;
      try {
        assert((await rejection(server.getServerDb())) instanceof LedgerRefusedError, 'not refused');
        bytes = (await server.exportPackBytes()).bytes;
      } finally {
        await fs.chmod(dir, 0o755);
      }
      assert((await fs.readFile(live())).equals(main), 'main file changed');
      assert((await fs.readFile(`${live()}-wal`)).equals(wal), '-wal changed');
      const x = await extractPack(await parsePack(bytes), path.join(root, `ro-${Math.random().toString(36).slice(2)}`));
      assert(JSON.stringify(await onlyInWalRows(x.dbPath)) === JSON.stringify([{ v: 'newest' }]), 'wal rows');
    });

    for (const point of server.SWAP_CRASH_POINTS) {
      await check(`a crash at ${point}, then the next open: one ledger live with exactly its receipts`, async () => {
        await freshDir();
        await server.getServerDb();
        await server.importPackBytes(await packWithReceipt('Old', 'old-receipt'));
        server._resetServerDbForTests();
        server._setSwapCrashPointForTests(point);
        let crashed: unknown;
        try {
          crashed = await rejection(server.importPackBytes(await packWithReceipt('New', 'new-receipt')));
        } finally {
          server._setSwapCrashPointForTests(null);
        }
        assert(crashed instanceof Error && /simulated crash/.test(crashed.message), `no crash: ${String(crashed)}`);
        server._resetServerDbForTests();
        const names = [...new Set((await server.readState()).ledgers.map((l) => l.name))];
        const want = ['copiedBeforeMarker', 'markerWritten', 'sidecarsRemoved'].includes(point) ? 'Old' : 'New';
        assert(names.join() === want, `live ${names.join()}, want ${want}`);
        const receipts = Object.values(await filesUnder(path.join(dir, 'attachments')));
        assert(receipts.join() === `${want.toLowerCase()}-receipt`, `receipts ${receipts.join()}`);
        for (const n of ['finch.swap', 'attachments.old']) assert(!existsSync(path.join(dir, n)), `${n} left`);
      });
    }

    for (const [point, fail] of [
      ['sidecarsRemoved', false],
      ['markerWritten', false],
      ['sidecarsRemoved', true],
    ] as const) {
      await check(`a refused WAL ledger, ${fail ? 'a failed rename' : `a crash at ${point}`}: the rollback keeps its -wal rows`, async () => {
        await freshDir();
        await tooNewWalLedgerAsLive();
        assert((await rejection(server.getServerDb())) instanceof LedgerRefusedError, 'not refused');
        server._setSwapCrashPointForTests(point, { fail });
        let err: unknown;
        try {
          err = await rejection(server.importPackBytes(await packWithReceipt('New', 'new-receipt')));
        } finally {
          server._setSwapCrashPointForTests(null);
        }
        assert(err instanceof Error && /simulated/.test(err.message), `no crash: ${String(err)}`);
        server._resetServerDbForTests();
        assert((await rejection(server.getServerDb())) instanceof LedgerRefusedError, 'not refused after restart');
        assert(JSON.stringify(await onlyInWalRows(live())) === JSON.stringify([{ v: 'newest' }]), '-wal rows lost');
        for (const n of ['finch.swap', 'finch.sqlite3-wal.swap', 'finch.sqlite3-journal.swap']) {
          assert(!existsSync(path.join(dir, n)), `${n} left`);
        }
      });
    }

    await check('live, .old and incoming receipts all present after the rename: 409, exportable, replaceable', async () => {
      await freshDir();
      await server.getServerDb();
      await server.importPackBytes(await packWithReceipt('Old', 'old-receipt'));
      server._setSwapCrashPointForTests('liveReceiptsMoved');
      try {
        await rejection(server.importPackBytes(await packWithReceipt('New', 'new-receipt')));
      } finally {
        server._setSwapCrashPointForTests(null);
      }
      await fs.mkdir(path.join(dir, 'attachments', 'e-x'), { recursive: true });
      await fs.writeFile(path.join(dir, 'attachments', 'e-x', 'x.jpg'), 'third-receipt');
      server._resetServerDbForTests();
      const err = await rejection(server.getServerDb());
      assert(err instanceof LedgerRefusedError && err.code === 'error.ledgerRefused.interruptedImport', `got ${String(err)}`);
      assert(errorResponse(err, 500).status === 409, 'status');
      const want = 'new-receipt,old-receipt,third-receipt';
      const ex = path.join(root, `three-${Math.random().toString(36).slice(2)}`);
      await extractPack(await parsePack((await server.exportPackBytes()).bytes), ex);
      assert(Object.values(await filesUnder(path.join(ex, 'attachments'))).sort().join() === want, 'export receipts');
      const r = await server.importPackBytes(await packWithReceipt('Third', 'fourth-receipt'));
      const kx = path.join(root, `three-kept-${Math.random().toString(36).slice(2)}`);
      await extractPack(await parsePack(new Uint8Array(await fs.readFile(r.backupPath))), kx);
      assert(Object.values(await filesUnder(path.join(kx, 'attachments'))).sort().join() === want, 'kept receipts');
      const names = [...new Set((await server.readState()).ledgers.map((l) => l.name))];
      assert(names.join() === 'Third', `live ${names.join()}`);
      for (const n of ['finch.swap', 'attachments.old', 'attachments.incoming']) assert(!existsSync(path.join(dir, n)), `${n} left`);
    });

    await check('a too-new WAL ledger with no sidecars in a read-only folder (1544) is still exported', async () => {
      await freshDir();
      const src = path.join(root, `ro1544-${Math.random().toString(36).slice(2)}.sqlite3`);
      await fs.copyFile(path.join(FIXTURES, 'too-new.sqlite3'), src);
      const w = await openDb(src);
      w.exec('PRAGMA journal_mode = WAL');
      w.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      w.close();
      await fs.copyFile(src, live());
      const main = await fs.readFile(live());
      await fs.chmod(dir, 0o555);
      let bytes: Uint8Array;
      try {
        assert((await rejection(server.getServerDb())) instanceof LedgerRefusedError, 'not refused');
        bytes = (await server.exportPackBytes()).bytes;
      } finally {
        await fs.chmod(dir, 0o755);
      }
      assert((await fs.readFile(live())).equals(main), 'main file changed');
      const x = await extractPack(await parsePack(bytes), path.join(root, `x1544-${Math.random().toString(36).slice(2)}`));
      assert(JSON.stringify(await probe(x.dbPath, 'import')) === JSON.stringify(
        { kind: 'file', schema: '2999-01-01T00:00:00Z', contract: '2999-01-01T00:00:00Z', floor: '2999-01-01T00:00:00Z', freshVisit: false, lowered: false },
      ), 'the copy is the ledger');
    });

    await check('a refused WAL ledger with an unopenable -shm in a writable folder: the export fails, no lock-free copy', async () => {
      await freshDir();
      await tooNewWalLedgerAsLive();
      await fs.chmod(`${live()}-shm`, 0o000);
      let err: unknown;
      try {
        assert((await rejection(server.getServerDb())) instanceof LedgerRefusedError, 'not refused');
        err = await rejection(server.exportPackBytes());
      } finally {
        await fs.chmod(`${live()}-shm`, 0o644);
      }
      assert((err as { code?: string })?.code === 'SQLITE_CANTOPEN', `got ${String(err)}`);
    });

    await check('read-only folder with a torn main file: the export fails with the original error, no copy', async () => {
      await freshDir();
      await tooNewWalLedgerAsLive();
      await fs.rm(`${live()}-shm`);
      const fh = await fs.open(live(), 'r+');
      try {
        await fh.write(Buffer.alloc(8 * 1024, 0x5a), 0, 8 * 1024, 4 * 1024);
      } finally {
        await fh.close();
      }
      await fs.chmod(dir, 0o555);
      let err: unknown;
      try {
        await rejection(server.getServerDb());
        err = await rejection(server.exportPackBytes());
      } finally {
        await fs.chmod(dir, 0o755);
      }
      // With a -wal and no -shm, better-sqlite3's answer is SQLITE_CANTOPEN.
      assert((err as { code?: string })?.code === 'SQLITE_CANTOPEN', `got ${String(err)}`);
    });

    await check('a crash between the two receipt renames, then another import: no receipt lost', async () => {
      await freshDir();
      await server.getServerDb();
      await server.importPackBytes(await packWithReceipt('Old', 'old-receipt'));
      server._setSwapCrashPointForTests('liveReceiptsMoved');
      try {
        await rejection(server.importPackBytes(await packWithReceipt('New', 'new-receipt')));
      } finally {
        server._setSwapCrashPointForTests(null);
      }
      const r = await server.importPackBytes(await packWithReceipt('Third', 'third-receipt'));
      const out = path.join(root, `s4-${Math.random().toString(36).slice(2)}`);
      await extractPack(await parsePack(new Uint8Array(await fs.readFile(r.backupPath))), out);
      const inBackup = Object.values(await filesUnder(path.join(out, 'attachments')));
      assert(inBackup.join() === 'new-receipt', `backup before the third import holds ${inBackup.join()}`);
      const live = Object.values(await filesUnder(path.join(dir, 'attachments')));
      assert(live.join() === 'third-receipt', `live receipts ${live.join()}`);
    });

    await check('a refused WAL ledger replaced by a pack import: the .kept. copy has it all', async () => {
      await freshDir();
      await tooNewWalLedgerAsLive();
      const receipt = path.join(dir, 'attachments', 'e-1', 'att-1.jpg');
      await fs.mkdir(path.dirname(receipt), { recursive: true });
      await fs.writeFile(receipt, 'receipt');
      assert((await rejection(server.getServerDb())) instanceof LedgerRefusedError, 'not refused');
      const r = await server.importPackBytes(await packOf(await ledgerBytes('Imported')));
      assert(/\.kept\.finch\.bak$/.test(r.backupPath), r.backupPath);
      const backups = await server.listBackups();
      assert(backups.length === 1 && backups[0].kept, JSON.stringify(backups));
      const parsed = await parsePack(new Uint8Array(await fs.readFile(backups[0].path)));
      assert(parsed.manifest.pack_format_version === '2', 'format');
      const out = path.join(root, `kept-${Math.random().toString(36).slice(2)}`);
      const x = await extractPack(parsed, out);
      assert(JSON.stringify(await onlyInWalRows(x.dbPath)) === JSON.stringify([{ v: 'newest' }]), 'wal rows');
      assert((await fs.readFile(path.join(out, 'attachments', 'e-1', 'att-1.jpg'), 'utf8')) === 'receipt', 'receipt');
      const state = await server.readState();
      assert(state.ledgers.every((l) => l.name === 'Imported'), 'the import is live');
    });
  } finally {
    server._resetServerDbForTests();
    await fs.rm(root, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) process.exit(1);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
