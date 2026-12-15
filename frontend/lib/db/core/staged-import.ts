// The staged copy an import is checked and upgraded on, before it replaces the
// live ledger (plans/2026-12-15-contract-and-versions-design.md §2.2, §2.2.1).
//
// One file, `<staging>/finch.sqlite3`, from upload to swap: the probe and
// admission, the checksum (on the file as exported, before anything changes
// it), the upgrade, the integrity checks and the audit all run on it, and the
// file swapped in is that file, upgraded. Nothing here touches the live
// ledger; server.ts does the swap.

import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, execFor, applyPragmaBootstrap, type SqliteDriver } from './driver';
import { probe, admit, isIsoVersion, PROBE_BUSY_TIMEOUT_MS } from './version-probe';
import { importRefusal, ImportRefusedError } from './refusal';
import { upgradeLedger, buildVersion } from './upgrade';
import { finishImport } from './lowered-recovery';
import { computeChecksum } from './checksum';
import { readMetadata } from '../queries/metadata';
import type { DbMetadata } from '@/lib/db/domain/_app/metadata.types';

/** The staged database's name inside its staging folder (as in a pack). */
export const STAGED_DB = 'finch.sqlite3';

/** A new, empty staging folder for one import. The caller removes it. */
export function makeStagingDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'finch-import-'));
}

type Manifest = { min_reader_version?: unknown } | null | undefined;

/** The early refusal a pack's manifest allows, before anything is unpacked
 *  (design §2.2). The database inside still decides: this only refuses. */
export function precheckManifest(manifest: Manifest): void {
  const claimed = manifest?.min_reader_version;
  if (isIsoVersion(claimed) && claimed > buildVersion()) throw new ImportRefusedError('needsNewerApp', claimed);
}

const SQLITE_HEADER = 'SQLite format 3\0';

async function looksLikeSqlite(file: string): Promise<boolean> {
  const fh = await fs.open(file, 'r');
  try {
    const head = Buffer.alloc(16);
    const { bytesRead } = await fh.read(head, 0, 16, 0);
    return bytesRead === 16 && head.toString('latin1') === SQLITE_HEADER;
  } finally {
    await fh.close();
  }
}

/**
 * Check and upgrade the staged file in place. Returns its metadata when every
 * check passes; throws (an ImportRefusedError for what the version probe
 * refuses, an Error with the reason otherwise) when one fails. In order:
 *   - a SQLite header (an empty file goes on, for the probe to call it no ledger)
 *   - probe(import) and admit, against the manifest's claim when there is one
 *   - app_name, and the recorded checksum, before any change to the file;
 *     then the checksum is cleared, so the live ledger never carries one that
 *     a later edit makes stale (an as-is copy of it would be refused forever)
 *   - the upgrade (`upgradeLedger`: the frozen list before any contract step, then
 *     the contract steps), then the canonical tables, foreign keys, and the audit
 * Then it seals the file (`sealStagedFile`), so the main file alone holds
 * every row and the caller can copy it.
 */
export async function validateStagedFile(file: string, manifest?: Manifest): Promise<DbMetadata> {
  const { size } = await fs.stat(file);
  if (size > 0 && !(await looksLikeSqlite(file))) throw new Error("This doesn't look like a SQLite file.");

  const found = await probe(file, 'import');
  const admission = admit(found, manifest, buildVersion());
  if ('refuse' in admission) throw importRefusal(admission);
  // A lowered pack whose contract version is above this build: this build can't
  // build its shape to recover it, so it's refused like a too-new one (§2.6.3).
  if (found.kind === 'file' && found.lowered && found.contract !== null && found.contract > buildVersion()) {
    throw new ImportRefusedError('needsNewerApp', found.contract);
  }

  const driver = await openDb(file, { readonly: false, busyTimeoutMs: PROBE_BUSY_TIMEOUT_MS });
  let sealed = false;
  try {
    const exec = execFor(driver);
    // The checksum covers the file as it was exported. Taken after the
    // upgrade, it would refuse any healthy file the upgrade changes (§2.2).
    const exported = await readMetadata(exec);
    if (exported && exported.appName !== 'finch') throw new Error("This doesn't look like a Finch export.");
    if (exported?.checksum) {
      const fresh = await computeChecksum(exec);
      if (fresh !== exported.checksum) throw new Error('Checksum mismatch — file may be corrupted or tampered with.');
    }

    applyPragmaBootstrap(driver);
    // Verified; it vouched for the file as exported, not for the ledger it becomes.
    if (exported?.checksum) await exec('UPDATE db_metadata SET checksum = NULL WHERE id = 1');
    const now = new Date().toISOString();
    const upgraded = await upgradeLedger(driver, { purpose: 'import', now });

    const meta = await readMetadata(exec);
    if (!meta) throw new Error('Could not read database metadata.');
    if (meta.appName !== 'finch') throw new Error("This doesn't look like a Finch export.");
    for (const t of ['ledgers', 'accounts', 'categories', 'entries', 'postings']) {
      const info = await exec(`PRAGMA table_info(${t})`);
      if (info.length === 0) throw new Error(`Required table missing: ${t}`);
    }
    const fkRows = await exec('PRAGMA foreign_key_check');
    if (fkRows.length > 0) throw new Error('Foreign-key check failed after migration.');

    // DE §3.3: the postings must be double-entry sound, on the file that will
    // go live. The checksum proves the bytes; the audit proves the books.
    const { auditLedger } = await import('./entries');
    // The import's one audit (§2.6.3): the books, plus any table an older finch
    // brought back with data. It gates the import and becomes the copy's last_audit.
    const problems = [...(await auditLedger(exec)), ...upgraded.importProblems];
    if (problems.length > 0) {
      const top = problems
        .slice(0, 5)
        .map((p) => `${p.code}${p.entryId ? `:${p.entryId}` : ''}`)
        .join(', ');
      throw new Error(
        `Audit failed on imported DB (${problems.length} problem${problems.length === 1 ? '' : 's'}: ${top}${problems.length > 5 ? ', …' : ''})`,
      );
    }

    await finishImport(driver, now, problems);
    sealed = true;
    await sealStagedFile(file, [driver]);
    return meta;
  } finally {
    if (!sealed) driver.close();
  }
}

/**
 * Make the staged main file whole before it is copied (design §2.2.1 item 3):
 * checkpoint the `-wal` into it on the last open connection, close every
 * connection, then require that no `-wal` with content and no `-journal` is
 * left. A copy of the main file taken while another connection still held
 * rows in the `-wal` would lack them. Throws, and the import stops, when the
 * file isn't whole.
 */
export async function sealStagedFile(file: string, drivers: SqliteDriver[]): Promise<void> {
  try {
    drivers.at(-1)?.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    for (const d of drivers) d.close();
  }
  const wal = await fs.stat(`${file}-wal`).catch(() => null);
  if (wal && wal.size > 0) {
    throw new Error(`The staged copy still has ${wal.size} bytes in its -wal, so it wasn't swapped in.`);
  }
  if (existsSync(`${file}-journal`)) throw new Error("The staged copy has a -journal, so it wasn't swapped in.");
}
