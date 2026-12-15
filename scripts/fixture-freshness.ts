// frontend/scripts/fixture-freshness.ts — does a fresh export match the
// committed parity fixtures?
//
// `export-fixtures.ts` writes the files the iOS tests read. Nothing used to
// notice when the committed copies fell behind the web engine, so the iOS
// tests could pass against old answers. `check-fixtures.ts` exports into a
// temp dir and asks `staleFixtures` which committed files differ.
//
// Files compare by CONTENT, not bytes, because the same rows give different
// bytes on different SQLite builds (macOS bun:sqlite loads the system SQLite,
// Linux bundles its own):
//   - `.json`    — the text, exactly (the exporter writes it deterministically).
//   - `.sqlite3` — a canonical dump: user_version, every schema object, and
//                  each table's rows, sorted. FTS5's index tables are left out
//                  (the index is derived from `<fts>_content`, which IS
//                  compared, and its encoding belongs to the SQLite build).
//   - `.finch`   — the zip's entry list, the manifest minus the inner DB's
//                  sha256/byte_size (both are functions of the DB bytes), the
//                  inner DB's dump, and each other entry's sha256.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { openDb } from '@/lib/db/core/driver';
import { PACK_DB_FILENAME, PACK_MANIFEST_FILENAME } from '@/lib/db/core/pack';

/** The directories the exporter writes, relative to the repo root (or to the
 *  output root `export-fixtures.ts` is given). Every file in them is exporter
 *  output, so a file only one side has is stale too. */
export const FIXTURE_DIRS = [
  'ios/FinchCore/Tests/ParityTests/Fixtures',
  'ios/FinchApp/Tests/FinchAppTests/Fixtures/roundtrip',
] as const;

export const REGENERATE_COMMAND = 'cd frontend && bun scripts/export-fixtures.ts';

export interface StaleFixture {
  /** Repo-relative path. */
  path: string;
  /** Why it is stale, one line. */
  why: string;
}

async function listFiles(root: string, rel: string): Promise<string[]> {
  const out: string[] = [];
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(path.join(root, rel), { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return out;
    throw e;
  }
  for (const e of entries) {
    const child = path.posix.join(rel, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(root, child)));
    else if (e.isFile() && e.name !== '.DS_Store') out.push(child);
  }
  return out;
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** A canonical text dump of a SQLite database's content. The file is copied
 *  to a scratch dir first, so a committed fixture is never opened (or
 *  journaled) in place. */
export async function dumpDb(bytes: Uint8Array): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-fixture-dump-'));
  const file = path.join(dir, 'db.sqlite3');
  try {
    await fs.writeFile(file, bytes);
    const db = await openDb(file);
    try {
      const all = (sql: string) => db.prepare(sql).all() as Record<string, unknown>[];
      const lines: string[] = [];
      lines.push(`user_version ${String(all('PRAGMA user_version')[0]?.user_version)}`);
      const objects = all(
        "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_autoindex_%' ORDER BY type, name",
      );
      for (const o of objects) lines.push(`${o.type} ${o.name} on ${o.tbl_name}: ${o.sql ?? ''}`);
      const fts = objects
        .filter((o) => o.type === 'table' && /^CREATE VIRTUAL TABLE\b[\s\S]*\bUSING\s+fts5\b/i.test(String(o.sql ?? '')))
        .map((o) => String(o.name));
      const ftsIndex = new Set(fts.flatMap((t) => ['_data', '_idx', '_docsize', '_config'].map((s) => t + s)));
      for (const o of objects) {
        const name = String(o.name);
        if (o.type !== 'table' || /^CREATE VIRTUAL TABLE\b/i.test(String(o.sql ?? '')) || ftsIndex.has(name)) continue;
        const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
        const cols = all(`PRAGMA table_info(${q(name)})`).map((c) => String(c.name));
        const rows = all(`SELECT ${cols.map((c) => `quote(${q(c)}) AS ${q(c)}`).join(', ')} FROM ${q(name)}`)
          .map((r) => cols.map((c) => String(r[c])).join(' | '))
          .sort();
        lines.push(`rows ${name} (${cols.join(', ')}): ${rows.length}`);
        for (const r of rows) lines.push(`  ${r}`);
      }
      return lines.join('\n') + '\n';
    } finally {
      db.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** A canonical text dump of a `.finch` pack (see the header for what counts). */
export async function dumpPack(bytes: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
  const lines = [`entries: ${names.join(', ')}`];
  const dbBytes = await zip.file(PACK_DB_FILENAME)?.async('uint8array');
  for (const name of names) {
    const content = await zip.files[name].async('uint8array');
    if (name === PACK_MANIFEST_FILENAME) {
      // The DB's sha256 and byte_size change with its bytes, so they aren't
      // compared as values. Whether they still describe the pack's own DB is:
      // a pack whose manifest doesn't is one iOS refuses (Pack.swift's
      // shaMismatch).
      const manifest = JSON.parse(new TextDecoder().decode(content)) as { db?: Record<string, unknown> };
      if (manifest.db) {
        const { sha256: sha, byte_size: size } = manifest.db;
        delete manifest.db.sha256;
        delete manifest.db.byte_size;
        lines.push(
          `db.sha256 matches its DB: ${dbBytes !== undefined && sha === sha256(dbBytes)}`,
          `db.byte_size matches its DB: ${dbBytes !== undefined && size === dbBytes.length}`,
        );
      }
      lines.push(`${name}:`, JSON.stringify(manifest, null, 2));
    } else if (name === PACK_DB_FILENAME) {
      lines.push(`${name}:`, await dumpDb(content));
    } else {
      lines.push(`${name}: sha256 ${sha256(content)}`);
    }
  }
  return lines.join('\n') + '\n';
}

/** The content a fixture is compared by. */
export async function comparableContent(file: string): Promise<string> {
  const bytes = new Uint8Array(await fs.readFile(file));
  if (file.endsWith('.sqlite3')) return dumpDb(bytes);
  if (file.endsWith('.finch')) return dumpPack(bytes);
  if (file.endsWith('.json')) return new TextDecoder().decode(bytes);
  return `sha256 ${sha256(bytes)}\n`;
}

/** Where two dumps first differ: the line number, and both versions of that
 *  line. A long line is cut to a window around its first differing character
 *  (`…` marks a cut), so a late difference in a long row stays visible. */
export function firstDifference(a: string, b: string): string {
  const BEFORE = 60;
  const AFTER = 100;
  const al = a.split('\n');
  const bl = b.split('\n');
  for (let i = 0; i < Math.max(al.length, bl.length); i++) {
    if (al[i] === bl[i]) continue;
    const x = al[i] ?? '';
    const y = bl[i] ?? '';
    let at = 0;
    while (at < x.length && at < y.length && x[at] === y[at]) at++;
    const start = Math.max(0, at - BEFORE);
    const clip = (s: string | undefined) => {
      if (s === undefined) return '(nothing)';
      const end = Math.min(s.length, at + AFTER);
      return (start > 0 ? '…' : '') + s.slice(start, end) + (end < s.length ? '…' : '');
    };
    return `line ${i + 1}: committed ${JSON.stringify(clip(al[i]))}, fresh export ${JSON.stringify(clip(bl[i]))}`;
  }
  return 'differs';
}

/** Every committed fixture that does not match the fresh export at
 *  `freshRoot` (both roots laid out like the repo: `<root>/ios/...`). */
export async function staleFixtures(committedRoot: string, freshRoot: string): Promise<StaleFixture[]> {
  const stale: StaleFixture[] = [];
  for (const dir of FIXTURE_DIRS) {
    const committed = new Set(await listFiles(committedRoot, dir));
    const fresh = new Set(await listFiles(freshRoot, dir));
    for (const rel of [...new Set([...committed, ...fresh])].sort()) {
      if (!committed.has(rel)) { stale.push({ path: rel, why: 'exported but not committed' }); continue; }
      if (!fresh.has(rel)) { stale.push({ path: rel, why: 'committed but no longer exported' }); continue; }
      const [a, b] = await Promise.all([
        comparableContent(path.join(committedRoot, rel)),
        comparableContent(path.join(freshRoot, rel)),
      ]);
      if (a !== b) stale.push({ path: rel, why: firstDifference(a, b) });
    }
  }
  return stale;
}

/** The failure message: the stale files, then how to regenerate them. */
export function staleReport(stale: StaleFixture[]): string {
  return [
    `${stale.length} parity fixture${stale.length === 1 ? '' : 's'} out of date with a fresh export:`,
    ...stale.map((s) => `  ${s.path}\n      ${s.why}`),
    '',
    'Regenerate them and commit the result:',
    `  ${REGENERATE_COMMAND}`,
  ].join('\n');
}
