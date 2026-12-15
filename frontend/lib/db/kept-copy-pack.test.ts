import { test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { importPackBytes, readState, _resetServerDbForTests } from './core/server';
import { seededDb } from './core/test-utils';
import { SCHEMA_VERSION, migrate } from './core/schema';
import {
  PACK_DB_FILENAME,
  PACK_FORMAT_VERSION,
  PACK_MANIFEST_FILENAME,
  extractPack,
  parsePack,
  sha256Hex,
  type PackManifest,
} from './core/pack';

// The pack iOS exports of a copy it kept of a database it couldn't open (#875,
// IOS_MACOS_WIRE_FORMAT.md §4.1/§4.2): the database's `-wal`/`-shm` stored beside
// it as `finch.sqlite3-wal`/`-shm`, outside the manifest, and a manifest that
// claims `schema_version: "unknown"` and `row_counts: {}`. The receipts kept with
// the copy (#878) are normal attachment entries, listed from the copy's receipts
// folder rather than its database, so each item's `id` is the file name without
// its extension. The web never writes such a pack; it must still read and import
// one, taking the version from the database itself.

let tmpDir: string;
let originalDir: string | undefined;
let originalInterval: string | undefined;

beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-kept-copy-'));
  process.env.FINCH_DB_DIR = tmpDir;
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  _resetServerDbForTests();
});

afterEach(async () => {
  _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  if (originalInterval === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = originalInterval;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const MARKER = 'From the kept copy';

/** A seeded database whose ledgers are all named `MARKER`, as a self-contained
 *  file's bytes. */
async function seededDbBytes(): Promise<Uint8Array> {
  const file = path.join(tmpDir, `kept-src-${Math.random().toString(36).slice(2)}.sqlite3`);
  const { exec, driver, close } = await seededDb();
  try {
    await exec(`UPDATE ledgers SET name = '${MARKER}'`);
    // The metadata row every ledger has. Without it an import replays every
    // frozen step on today's shape, and the audit of the upgraded copy fails.
    await migrate(exec, { fresh: true });
    driver.prepare('VACUUM INTO ?').run(file);
    return new Uint8Array(await fs.readFile(file));
  } finally {
    close();
    for (const sfx of ['', '-wal', '-shm']) await fs.unlink(file + sfx).catch(() => {});
  }
}

const WAL = new Uint8Array(Buffer.from('not a real wal, and no reader applies it'));
const SHM = new Uint8Array(Buffer.from('shm bytes'));

/** A receipt kept with the copy: its path under `attachments/`, and its bytes. */
type Receipt = { relPath: string; bytes: Uint8Array };

const RECEIPTS: Receipt[] = [
  { relPath: 'attachments/e-1/att-1.jpg', bytes: new Uint8Array(Buffer.from('jpeg bytes \u0001\u0002')) },
  { relPath: 'attachments/e-2/att-2.pdf', bytes: new Uint8Array(Buffer.from('%PDF bytes')) },
];

/** The kept-copy pack, laid out as iOS's `Pack.build` writes it. */
async function keptCopyPack(db: Uint8Array, receipts: Receipt[] = []): Promise<Uint8Array> {
  const items = receipts.map((r) => ({
    id: path.posix.basename(r.relPath).replace(/\.[^.]*$/, ''),
    rel_path: r.relPath,
    byte_size: r.bytes.length,
    sha256: sha256Hex(r.bytes),
  }));
  const manifest: PackManifest = {
    pack_format_version: PACK_FORMAT_VERSION,
    app_name: 'finch',
    app_version: '1.0.0',
    schema_version: 'unknown',
    exported_at: '2026-12-14T00:00:00Z',
    exported_from: { device: 'ios' },
    db: { filename: PACK_DB_FILENAME, byte_size: db.length, sha256: sha256Hex(db), row_counts: {} },
    attachments: {
      count: items.length,
      total_bytes: receipts.reduce((n, r) => n + r.bytes.length, 0),
      items,
    },
  };
  const zip = new JSZip();
  zip.file(PACK_DB_FILENAME, db, { compression: 'DEFLATE' });
  zip.file(`${PACK_DB_FILENAME}-shm`, SHM, { compression: 'DEFLATE' });
  zip.file(`${PACK_DB_FILENAME}-wal`, WAL, { compression: 'DEFLATE' });
  for (const r of receipts) zip.file(r.relPath, r.bytes, { compression: 'STORE' });
  zip.file(PACK_MANIFEST_FILENAME, JSON.stringify(manifest, null, 2), { compression: 'DEFLATE' });
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

test('a kept-copy pack parses, and extracting it writes the database and ignores the sidecars', async () => {
  const db = await seededDbBytes();
  const parsed = await parsePack(await keptCopyPack(db));
  expect(parsed.manifest.schema_version).toBe('unknown');
  expect(parsed.manifest.db.row_counts).toEqual({});

  const dest = path.join(tmpDir, 'extracted');
  const extracted = await extractPack(parsed, dest);

  expect(Buffer.compare(await fs.readFile(extracted.dbPath), Buffer.from(db))).toBe(0);
  expect((await fs.readdir(dest)).sort()).toEqual(['attachments', PACK_DB_FILENAME]);
});

test('a kept-copy pack imports, taking its version from the database itself', async () => {
  const db = await seededDbBytes();

  const result = await importPackBytes(await keptCopyPack(db));

  expect(result.ok).toBe(true);
  expect(result.metadata.schemaVersion).toBe(SCHEMA_VERSION);
  const state = await readState();
  expect(state.ledgers.length).toBeGreaterThan(0);
  expect(state.ledgers.every((l) => l.name === MARKER)).toBe(true);
});

test('a kept-copy pack with its receipts imports them, each where its path says', async () => {
  const db = await seededDbBytes();

  const result = await importPackBytes(await keptCopyPack(db, RECEIPTS));

  expect(result.ok).toBe(true);
  for (const r of RECEIPTS) {
    const onDisk = await fs.readFile(path.join(tmpDir, ...r.relPath.split('/')));
    expect(Buffer.compare(onDisk, Buffer.from(r.bytes))).toBe(0);
  }
});
