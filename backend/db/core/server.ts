import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { openDb, execFor, applyPragmaBootstrap, runOnce, type SqliteDriver } from './driver';
import { upgradeLedger, buildVersion, contractSource, nowIsoSeconds } from './upgrade';
import { recordAudit, upgradeAnyway as upgradeHeldLedger } from './lowered-recovery';
import { projectState, readBackupConfig } from '../state';
import { bumpUpdated, rowCounts, stampExport, readExportVersions, type ExportVersions } from '../queries/metadata';
import { computeChecksum } from './checksum';
import { rollBudgetsIfDue } from '@/backend/budgets/rollover';
import { updateCopy } from '@/shared/update-copy';
import {
  probe,
  admit,
  packFormatFor,
  withReadOnly,
  isBusyError,
  PROBE_BUSY_TIMEOUT_MS,
} from './version-probe';
import { LedgerRefusedError, LedgerBusyError, ImportOverwriteError, InputRefusal, ShuttingDownError, liveRefusal } from './refusal';
import { readTimeline, verdict } from './timeline';
import {
  settleSwap,
  swapPaths,
  writeSwapMarker,
  finishSwapCleanup,
  setAsideSidecars,
  discardAmbiguousSwap,
  AmbiguousSwapError,
  fsyncPath,
} from './swap-marker';
import { placeFile } from './place-file';
import { vacuumPrivateCopy, clearChecksum, cantReadInPlace } from './as-is-copy';
import { makeStagingDir, precheckManifest, validateStagedFile, STAGED_DB } from './staged-import';
import type { Exec } from './repo';
import type { ProjectedState } from '@/shared/types/state';
import type { DbAudit } from '@/shared/types/audit';
import type { BackupEntry, ImportResult, LedgerNotice } from '@/shared/types/backups';
import type { HealthResponse } from '@/shared/types/health';
import { I18nError } from '@/shared/i18n-error';
import { today } from '../domain/_shared/clock';
import { ledgerMark, readBackupNote, writeBackupNote } from './backup-note';
import { flushAttachmentCleanup, discardAttachmentCleanup } from '../domain/_shared/attachment-cleanup';
import {
  commitUndo,
  discardUndo,
  expireUndo,
  planUndo,
  sweepUndo,
  undoMark,
  type UndoOffer,
  type UndoPlan,
} from '../domain/_shared/undo-offer';
import { UNDO_HOLD_MS } from '@/shared/undo';
import { saveDone, stampState, type SavesDone } from './state-stamp';
import { logFault, logNote } from '@/backend/log';

// The authoritative database: a single file-backed SQLite connection held by
// the Node server for the life of the process. WAL is the durability boundary
// (every COMMIT fsyncs frames) — there's no per-mutation full-file snapshot
// any more. See FILE_BACKED_DB_PLAN §3.
//
// File location comes from env vars so it can point at persistent storage:
//   FINCH_DB_DIR   directory (default: <cwd>/.data)
//   FINCH_DB_FILE  filename  (default: finch.sqlite3)
// The sidecar files SQLite manages alongside the main file are
// `${FINCH_DB_FILE}-wal` and `-shm`.

function dbFile(): { dir: string; full: string } {
  const dir = process.env.FINCH_DB_DIR || path.join(process.cwd(), '.data');
  const file = process.env.FINCH_DB_FILE || 'finch.sqlite3';
  return { dir, full: path.join(dir, file) };
}

/** Remove the SQLite sidecars alongside `full`, if they exist. Used after we
 *  close a connection prior to swapping the underlying file (import / restore)
 *  so the new file isn't accidentally paired with the old WAL on reopen. A
 *  stale `-journal` goes too: nothing ties a rollback journal to the file it
 *  came from, and SQLite could take it for a hot journal of the new one
 *  (plans/2026-12-15-contract-and-versions-design.md §2.2.2). */
async function removeSidecars(full: string): Promise<void> {
  await fs.unlink(`${full}-wal`).catch(() => {});
  await fs.unlink(`${full}-shm`).catch(() => {});
  await fs.unlink(`${full}-journal`).catch(() => {});
}

interface ServerDb {
  exec: Exec;
  driver: SqliteDriver;
  file: string;
  /** The saves done since it was opened (shared/saves.ts). */
  saves: SavesDone;
}

// The process's one live connection, the swap in progress, and the lock every
// use of the connection takes. They live on globalThis, not in this module:
// were this file ever loaded twice (Next.js did so on a reload), two
// copies would mean two live connections, so "close every connection" before
// a swap couldn't be true (plans/2026-12-15-contract-and-versions-design.md
// §2.2.1 item 5).
interface ProcessDb {
  /** The open (or opening) live ledger, or the refusal that keeps it closed. */
  db: Promise<ServerDb> | null;
  /** Set while an import/restore has closed the live connection and is
   *  replacing the file on disk. A getServerDb() call in that window must not
   *  reopen the OLD file: the rename would then swap the file out from under
   *  that connection, every later write would land in a deleted inode, and its
   *  WAL would be paired with the new file on the next open (corruption,
   *  observed). */
  swap: Promise<void> | null;
  writeChain: Promise<unknown>;
  /** Set while a change waits for the next automatic backup (`backUpAfterChange`). */
  backupTimer?: ReturnType<typeof setTimeout> | null;
  /** When the last backup failed, ISO; null once one has worked again. */
  backupFailedAt?: string | null;
  /** What to tell the user once, after finch recovered a ledger an older finch had
   *  opened (design §2.6.2 step 7, Q12 a and b). Taken by POST /api/ledger-notice. */
  notice?: LedgerNotice | null;
  /** The program holds the ledger alone (holdLedgerExclusively), also after a reopen. */
  exclusive?: boolean;
  /** The program is stopping: nothing new starts (beginStopping). */
  stopping?: boolean;
  /** The program closes the ledger on a stop signal itself (ownShutdown). */
  shutdownOwner?: boolean;
  /** The last open that found the ledger busy, until one succeeds: for /api/health. */
  lastBusy?: { code: string; message: string } | null;
}

const PROCESS_DB = Symbol.for('finch.db.process');
const proc: ProcessDb = ((globalThis as Record<symbol, unknown>)[PROCESS_DB] ??= {
  db: null,
  swap: null,
  writeChain: Promise.resolve(),
} satisfies ProcessDb) as ProcessDb;

let probeBusyTimeoutMs = PROBE_BUSY_TIMEOUT_MS;

/** Test-only: how long the live probe waits on another connection's lock.
 *  Returns a teardown that restores the default. */
export function _setProbeBusyTimeoutForTests(ms: number): () => void {
  const prev = probeBusyTimeoutMs;
  probeBusyTimeoutMs = ms;
  return () => {
    probeBusyTimeoutMs = prev;
  };
}

/** The points a swap can be stopped at, as a killed process would stop
 *  there, in the order the swap reaches them (design §2.2.1's crash table). */
export const SWAP_CRASH_POINTS = [
  'copiedBeforeMarker',
  'markerWritten',
  'sidecarsRemoved',
  'dbRenamed',
  'liveReceiptsMoved',
  'incomingReceiptsIn',
  'oldReceiptsDeleted',
] as const;
/** A swap's crash points, and the kept copy's: written, not yet named. */
export type SwapCrashPoint = (typeof SWAP_CRASH_POINTS)[number] | 'keptCopyWritten';

class SimulatedCrash extends Error {
  constructor(point: SwapCrashPoint) {
    super(`simulated crash at ${point}`);
    this.name = 'SimulatedCrash';
  }
}

let crashPoint: SwapCrashPoint | null = null;
let crashFails = false;

/** Test-only: stop the next swap (or kept copy) at `point` with no clean-up,
 *  as a killed process would; with `fail`, throw an ordinary error there
 *  instead, which the swap handles as any failure. null turns it off. */
export function _setSwapCrashPointForTests(point: SwapCrashPoint | null, opts?: { fail?: boolean }): void {
  crashPoint = point;
  crashFails = opts?.fail === true;
}

function crashAt(point: SwapCrashPoint): void {
  if (crashPoint !== point) return;
  if (crashFails) throw new Error(`simulated failure at ${point}`);
  throw new SimulatedCrash(point);
}

async function open(): Promise<ServerDb> {
  const { dir, full } = dbFile();
  await fs.mkdir(dir, { recursive: true });

  // A swap a crash interrupted is settled first, so the probe sees the
  // ledger that is really live (design §2.2.1). The one state it won't
  // settle is refused like any ledger this build can't open safely: kept as
  // it is, exportable, replaceable after a copy with every receipt is kept.
  try {
    await settleSwap(dir, full);
  } catch (err) {
    if (!(err instanceof AmbiguousSwapError)) throw err;
    logFault('An import was cut off and could not be settled', err);
    const found = await probe(full, 'live', { busyTimeoutMs: probeBusyTimeoutMs });
    if (found.kind === 'busy') throw new LedgerBusyError();
    throw new LedgerRefusedError('interruptedImport', found);
  }

  // Before anything writes to the file, not even the pragma bootstrap (its
  // journal_mode = WAL writes the header): can this build read it correctly?
  // A file it can't is refused and left exactly as it is (design §2.2, §2.3).
  const found = await probe(full, 'live', { busyTimeoutMs: probeBusyTimeoutMs });
  const admission = admit(found, undefined, buildVersion());
  if ('refuse' in admission) throw liveRefusal(found, admission);
  // An older finch opened a ledger last upgraded by a finch newer than this one
  // (the skip case, design §2.6.2): this build can't check it. It is held as a
  // ledger that needs a newer finch, before anything opens it, so nothing in it
  // changes, and the newer finch recovers it (Q12 d).
  if (found.kind === 'file' && found.lowered && found.contract !== null && found.contract > buildVersion()) {
    throw new LedgerRefusedError('needsNewerApp', found, found.contract);
  }
  const isFresh = found.kind === 'fresh';

  const driver = await openDb(full);
  applyPragmaBootstrap(driver);
  // The program holds the ledger alone: from the first lock, so no other program can
  // get in between (SQLite takes the lock on the first read or write).
  if (proc.exclusive) {
    try {
      holdExclusive(driver);
    } catch (err) {
      driver.close();
      throw isBusyError(err) ? new LedgerBusyError() : err;
    }
  }
  const exec = execFor(driver);
  try {
    // A new ledger comes from the contract's DDL; an existing one through the
    // frozen list (only before any contract step), the recovery when an older
    // finch has opened it, and then the contract steps. The canonical SCHEMA
    // never runs on an existing file (design §4.4).
    const { recovery } = await upgradeLedger(driver, { fresh: isFresh });
    if (recovery.kind === 'held' || recovery.kind === 'tooNew') {
      // Held (§2.6.2 step 5): protected, exportable, replaceable, not shown.
      throw recovery.kind === 'held'
        ? new LedgerRefusedError('loweredHeld', found, undefined, { count: recovery.newProblems.length })
        : new LedgerRefusedError('needsNewerApp', found, recovery.contractVersion);
    }
    if (recovery.kind === 'recovered') proc.notice = { kind: 'olderVersionChecked', problems: recovery.problemCount };
  } catch (err) {
    // A failed step rolled back and left the file at its last completed step;
    // the connection goes, and the next call tries again.
    driver.close();
    throw err;
  }

  await sweepUndo(exec, full);
  return { exec, driver, file: full, saves: new Map() };
}

/** The shared server database, opened once per process.
 *
 *  App code should not call this directly — use `withDb` / `withWrite` /
 *  `readState`, which hold the process lock. There is ONE connection, so an
 *  unlocked read can run inside another request's open transaction (seeing
 *  uncommitted rows, or failing `VACUUM INTO`).
 *
 *  Rejects with a LedgerRefusedError when this build can't read the live file
 *  correctly. That answer is kept until an import or restore replaces the
 *  file; any other failure (busy, a failed upgrade) is retried by the next
 *  call. */
export function getServerDb(): Promise<ServerDb> {
  if (proc.swap) return proc.swap.then(getServerDb, getServerDb);
  if (!proc.db) {
    const opening = open();
    proc.db = opening;
    opening.then(
      () => {
        proc.lastBusy = null;
      },
      (err: unknown) => {
        if (err instanceof LedgerBusyError) proc.lastBusy = { code: err.code, message: err.message };
        if (proc.db === opening && !(err instanceof LedgerRefusedError)) proc.db = null;
      },
    );
  }
  return proc.db;
}

/** The refusal that keeps the live ledger closed, or null when it opens.
 *  Other open failures propagate. Caller holds the write-chain lock. */
async function liveRefusalLocked(): Promise<LedgerRefusedError | null> {
  try {
    await getServerDb();
    return null;
  } catch (err) {
    if (err instanceof LedgerRefusedError) return err;
    throw err;
  }
}

/** Close the live connection, run `fn` (which replaces the file on disk), and
 *  hold every getServerDb() caller until it finishes. Caller must already hold
 *  the write-chain lock. */
async function swapLiveFile<T>(fn: () => Promise<T>): Promise<T> {
  // The cached audit describes the ledger being replaced; the swapped ledger
  // must be audited afresh on the next /api/db-info.
  _auditCache = null;
  let release!: () => void;
  proc.swap = new Promise<void>((resolve) => (release = resolve));
  try {
    // Close the live connection so the OS file lock + WAL sidecars are
    // released BEFORE we touch the file. Otherwise the rename could leave the
    // old WAL paired with the new main file → corrupted next-open.
    await closeLiveDb();
    return await fn();
  } finally {
    proc.swap = null;
    release();
    // Opened again now, rather than by the next request: a program that holds the ledger
    // alone has it back at once, whether the swap worked or not. A failure to open it is
    // left to that request.
    if (proc.exclusive) await getServerDb().catch(() => {});
  }
}

/** Test-only: drop the cached connection so the next getServerDb() reopens
 *  against (possibly-changed) FINCH_DB_DIR, waiting for it to close. Never call
 *  from app code. */
export async function _resetServerDbForTests(): Promise<void> {
  const cached = proc.db;
  proc.db = null;
  proc.exclusive = false;
  proc.stopping = false;
  proc.shutdownOwner = false;
  proc.lastBusy = null;
  await cached?.then((d) => d.driver.close()).catch(() => {});
}

// ---------------------------------------------------------------------------
// Audit result cache
// ---------------------------------------------------------------------------
// `/api/db-info` runs `auditLedger` on every call. The DB doesn't change
// between two `/api/db-info` calls unless a mutation happens, and the
// response carries a `checkedAt` so the client can see staleness. Caching
// the result per-process reduces it to one audit per server life.
//
// No manual invalidation: if the user mutates the DB, the cached audit is
// stale until the next process restart. The `checkedAt` field makes the
// staleness visible; a future PR can wire mutation-driven invalidation.

let _auditCache: DbAudit | null = null;
let _auditClock: () => number = () => Date.now();

const AUDIT_MAX_PROBLEMS = 50;

/** Return the audit result for the live DB, computing + caching on the first
 *  call and returning the cached value on subsequent calls. */
export async function getCachedAudit(): Promise<DbAudit> {
  if (_auditCache) return _auditCache;
  return withDb(async ({ exec }) => {
    if (_auditCache) return _auditCache;
    const { auditLedger } = await import('./entries');
    const problems = await auditLedger(exec);
    // Every full audit is recorded, from the whole list (design §2.6.2 step 4):
    // a later recovery tells the problems an older finch brought from these.
    // A held ledger never gets here: getServerDb refuses it.
    await recordAudit(exec, new Date(_auditClock()).toISOString(), problems);
    _auditCache = {
      problems: problems.slice(0, AUDIT_MAX_PROBLEMS),
      problemCount: problems.length,
      checkedAt: new Date(_auditClock()).toISOString(),
    };
    return _auditCache;
  });
}

/** Test-only: drop the cached audit so the next getCachedAudit() re-runs
 *  the audit. Never call from app code. */
export function _resetAuditCacheForTests(): void {
  _auditCache = null;
}

/** Test-only: install a fake clock used to compute the `checkedAt`
 *  timestamp. Returns a teardown that restores the real clock. */
export function _setAuditClockForTests(fn: () => number): () => void {
  const prev = _auditClock;
  _auditClock = fn;
  return () => { _auditClock = prev; };
}

// Best-effort graceful-shutdown checkpoint. SQLite auto-checkpoints when the
// WAL grows past ~1000 pages (~4 MB), so the only thing this catches is the
// "process killed before the next auto-checkpoint" case — small but worth a
// few lines. Registered once per process; tagged on globalThis, so that a
// second copy of this module doesn't register it again.
const SHUTDOWN_FLAG = Symbol.for('finch.db.shutdownRegistered');
function registerShutdownCheckpoint(): void {
  const g = globalThis as Record<symbol, unknown>;
  if (g[SHUTDOWN_FLAG]) return;
  g[SHUTDOWN_FLAG] = true;
  const onExit = () => {
    // A program that stops itself (backend/server/main.ts) closes the ledger when the
    // write in progress is done, not here, in the middle of one.
    if (proc.shutdownOwner) return;
    void closeLiveDb();
  };
  process.once('SIGTERM', onExit);
  process.once('SIGINT', onExit);
  process.once('beforeExit', onExit);
}
registerShutdownCheckpoint();

/** Close the live connection (best-effort checkpoint first) and forget the
 *  cached promise. Used by import/restore before file-swapping, and by the
 *  shutdown hook above. */
async function closeLiveDb(): Promise<void> {
  if (!proc.db) return;
  const cached = proc.db;
  proc.db = null;
  try {
    const d = await cached;
    try {
      d.driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      /* a busy/partial checkpoint is harmless; the open() path will recover */
    }
    d.driver.close();
  } catch {
    /* opening failed or was refused — nothing live to close */
  }
}

// Process-local mutex around EVERY use of the shared connection — writes,
// imports, and reads alike. Reads need it too: with a single connection, WAL
// gives no isolation between requests, so an unlocked read can see another
// request's uncommitted rows, fail with "cannot VACUUM from within a
// transaction", or reopen the file mid-import. Single-process by design;
// multi-worker is out of scope. Never call serialize() from inside a
// serialized function — it would wait on itself.
function serialize<T>(fn: () => Promise<T>, evenWhenStopping = false): Promise<T> {
  const run = () => {
    if (proc.stopping && !evenWhenStopping) throw new ShuttingDownError();
    return fn();
  };
  const next = proc.writeChain.then(run, run);
  proc.writeChain = next.catch(() => {});
  return next;
}

/** Hold the ledger for this process alone, until it exits: another finch, the `sqlite3`
 *  command or any other program then finds it locked, and can read nothing of it and
 *  write nothing to it. A program that serves one ledger does this (#1070). It is
 *  re-applied whenever the file is reopened (an import, a restore), also when this first
 *  open fails: a ledger finch refuses can still be replaced by one it opens. Only when
 *  another program has it open (LedgerBusyError) is it given up. */
export function holdLedgerExclusively(): Promise<void> {
  return serialize(async () => {
    proc.exclusive = true;
    try {
      const db = await getServerDb();
      holdExclusive(db.driver);
    } catch (err) {
      const busy = err instanceof LedgerBusyError || isBusyError(err);
      if (busy) proc.exclusive = false;
      throw busy ? new LedgerBusyError() : err;
    }
  });
}

/** The lock, on a connection: held from now on, and taken now rather than at the first
 *  read or write. */
function holdExclusive(driver: SqliteDriver): void {
  driver.exec('PRAGMA locking_mode = EXCLUSIVE');
  driver.exec('BEGIN IMMEDIATE');
  driver.exec('COMMIT');
}

/** The program closes the ledger on a stop signal itself (backend/server/main.ts): the
 *  shutdown checkpoint then leaves it alone. */
export function ownShutdown(): void {
  proc.shutdownOwner = true;
}

/** From now on nothing new starts: what waits for the ledger and what comes after is
 *  refused with error.shuttingDown. What runs finishes. */
export function beginStopping(): void {
  proc.stopping = true;
}

/** Close the ledger once the work in progress is done, for a program that is stopping. */
export function closeLedger(): Promise<void> {
  return serialize(closeLiveDb, true);
}

/** The live ledger, as this process has it, for /api/health: it opens nothing, and says
 *  nothing of the ledger's contents. */
export async function ledgerStatus(): Promise<HealthResponse['ledger']> {
  if (proc.db === null) return proc.lastBusy ? { state: 'busy', ...proc.lastBusy } : { state: 'notOpen' };
  try {
    await proc.db;
    return { state: 'open' };
  } catch (err) {
    if (err instanceof LedgerRefusedError) return { state: 'refused', code: err.code, message: err.message };
    if (err instanceof LedgerBusyError) return { state: 'busy', code: err.code, message: err.message };
    return { state: 'notOpen' };
  }
}

/** The program's version, from backend/package.json. */
export function backendVersion(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pkg = require('@/backend/package.json') as { version?: string };
    return String(pkg.version ?? '0.0.0');
  } catch {
    return '0.0.0';
  }
}

/** Run a read against the server database under the process lock (see
 *  `serialize`). Use this rather than `getServerDb()` in routes. */
export function withDb<T>(fn: (db: ServerDb) => Promise<T>): Promise<T> {
  return serialize(async () => fn(await getServerDb()));
}

function importMaxMb(): number {
  const v = Number(process.env.FINCH_IMPORT_MAX_MB);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 50;
}

/** For what is uploaded. A backup finch wrote itself is restored whatever its size. */
function assertUnderCap(bytes: Uint8Array): void {
  const cap = importMaxMb();
  if (bytes.byteLength > cap * 1024 * 1024) {
    throw new InputRefusal(`Upload too large (max ${cap} MB).`);
  }
}

export interface ImportOptions {
  /** The user has seen the overwrite warning and confirmed (design §7.4, §7.5).
   *  Without it, an import that would lose changes is answered with an
   *  ImportOverwriteError (409) and nothing is changed. */
  confirmOverwrite?: boolean;
}

/**
 * Import the staged file (design §2.2, §7.5): check and upgrade it where it is
 * (validateStagedFile), judge it against the live ledger (the overwrite
 * verdict), keep the ledger it replaces, then swap it in. Assumes the caller
 * holds the write-chain lock, and removes the staging folder itself
 * afterwards, whatever happens.
 */
async function importStagedLocked(
  stagedDb: string,
  stagedAttachments: string | null,
  manifest: import('./pack').PackManifest | undefined,
  opts: ImportOptions,
): Promise<ImportResult> {
  const { metadata, packVec } = await validateStagedFile(stagedDb, manifest);
  // A ledger this build refused or holds was never opened: it is kept as it is
  // (rule 1). Any other is judged by what it holds that the pack lacks.
  const refusal = await liveRefusalLocked();
  if (!opts.confirmOverwrite) {
    const v = verdict(refusal ? 'unopened' : await readTimeline((await getServerDb()).exec), packVec);
    if (v.kind === 'warn') throw new ImportOverwriteError(v.count);
  }
  // The snapshot: a ledger this build refused is kept as it is, never opened
  // to be backed up; any other gets the usual forced backup.
  const backupPath = refusal ? await keepAsIsCopyLocked(refusal) : (await autoBackupLocked({ force: true })).path;
  // The kept copy holds every receipt of an interrupted swap's three folders.
  if (refusal?.reason === 'interruptedImport') await discardAmbiguousSwap(dbFile().dir, dbFile().full);
  await swapInStaged(stagedDb, stagedAttachments);
  // Another ledger, with its own setting: its first opening sees to its backup.
  clearBackupTimer();
  // The live connection is closed (or never opened); the next getServerDb()
  // probes and opens the new file.
  return { ok: true, metadata, backupPath };
}

// Inner import — assumes the caller already holds the write-chain mutex.
async function importDbBytesLocked(bytes: Uint8Array, opts: ImportOptions = {}): Promise<ImportResult> {
  const stagingDir = await makeStagingDir();
  try {
    const staged = path.join(stagingDir, STAGED_DB);
    await fs.writeFile(staged, Buffer.from(bytes));
    return await importStagedLocked(staged, null, undefined, opts);
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Replace the live DB with a bare database file. The ledger it replaces is
 * kept first, and the import is checked and upgraded on a staged copy before
 * the swap; all of it runs under the write-chain mutex.
 */
export function importDbBytes(bytes: Uint8Array, opts: ImportOptions = {}): Promise<ImportResult> {
  return serialize(async () => {
    assertUnderCap(bytes);
    return importDbBytesLocked(bytes, opts);
  });
}

// Inner pack import — assumes the caller already holds the write-chain mutex.
// PACK_FORMAT_PLAN §5: parse, refuse early on the manifest's claim, extract to
// the staging folder (which verifies the DB + every attachment sha256), then
// the same staged import, swapping in the receipts too.
async function importPackBytesLocked(bytes: Uint8Array, opts: ImportOptions = {}): Promise<ImportResult> {
  const { parsePack, extractPack } = await import('./pack');
  const parsed = await parsePack(bytes);
  precheckManifest(parsed.manifest);
  const stagingDir = await makeStagingDir();
  try {
    const extracted = await extractPack(parsed, stagingDir);
    return await importStagedLocked(extracted.dbPath, extracted.attachmentsDir, parsed.manifest, opts);
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Public entry point for `.finch` pack imports. Mirrors `importDbBytes`. */
export function importPackBytes(bytes: Uint8Array, opts: ImportOptions = {}): Promise<ImportResult> {
  return serialize(async () => {
    assertUnderCap(bytes);
    return importPackBytesLocked(bytes, opts);
  });
}

/** Copy a folder and fsync every file and folder in the copy. */
async function copyTreeDurably(from: string, to: string): Promise<void> {
  await fs.cp(from, to, { recursive: true, errorOnExist: true, force: false });
  const walk = async (d: string): Promise<void> => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else await fsyncPath(p);
    }
    await fsyncPath(d, true);
  };
  await walk(to);
}

/**
 * Swap the sealed, staged database (and, for a pack, its receipts) in for the
 * live ones (design §2.2.1 item 4). Everything is copied onto the live
 * folder's volume first, where a rename is atomic, before anything live is
 * touched; the staging folder may be on another volume (EXDEV). Then the
 * completion marker `finch.swap` is written, the renames run, and the marker
 * goes last, so a crash anywhere leaves a state settleSwap puts right
 * (swap-marker.ts). A bare database import leaves the live receipts as they are.
 */
async function swapInStaged(stagedDb: string, stagedAttachments: string | null): Promise<void> {
  const { dir, full } = dbFile();
  const p = swapPaths(dir, full);

  // A marker here is a swap that stopped after touching something live:
  // settle it before anything else (open() normally has already).
  await settleSwap(dir, full);
  // With no marker, leftovers can only be from a swap that stopped before
  // writing its marker, which never touched anything live.
  await fs.rm(p.incoming, { force: true });
  await fs.rm(p.attachmentsIncoming, { recursive: true, force: true });
  await fs.rm(p.attachmentsOld, { recursive: true, force: true });
  for (const aside of p.asideSidecars) await fs.rm(aside, { force: true });

  try {
    if (stagedAttachments) await copyTreeDurably(stagedAttachments, p.attachmentsIncoming);
    await fs.copyFile(stagedDb, p.incoming);
    await fsyncPath(p.incoming);
    await fsyncPath(dir, true);
  } catch (err) {
    await fs.rm(p.incoming, { force: true }).catch(() => {});
    await fs.rm(p.attachmentsIncoming, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
  crashAt('copiedBeforeMarker');

  // swapLiveFile closes the live connection (checkpointing it) and holds
  // getServerDb() callers until the files are in place.
  await swapLiveFile(async () => {
    try {
      await writeSwapMarker(dir, p);
      crashAt('markerWritten');
      // No sidecar of the old file may stay beside the new one: an old -wal or
      // a stale -journal could be taken for the new file's (design §2.2.2).
      // They are set aside, not deleted: a refused ledger was never
      // checkpointed, and a rollback must put its -wal back.
      await setAsideSidecars(dir, full);
      crashAt('sidecarsRemoved');
      await fs.rename(p.incoming, full);
      crashAt('dbRenamed');
      if (stagedAttachments && existsSync(p.attachments)) await fs.rename(p.attachments, p.attachmentsOld);
      crashAt('liveReceiptsMoved');
      if (stagedAttachments) await fs.rename(p.attachmentsIncoming, p.attachments);
      crashAt('incomingReceiptsIn');
      await fsyncPath(dir, true);
      await fs.rm(p.attachmentsOld, { recursive: true, force: true });
      crashAt('oldReceiptsDeleted');
      await finishSwapCleanup(dir, p);
    } catch (err) {
      if (err instanceof SimulatedCrash) throw err;
      // Settle as open() would. When the database was already renamed the
      // import has happened, and finishing it is the success it is; when
      // settling fails, the marker stays for open().
      const outcome = await settleSwap(dir, full).catch(() => null);
      if (outcome === 'finished') {
        logFault('The import had replaced the ledger when this failed; it was finished', err);
        return;
      }
      throw err;
    }
  });
}

/** Replace the live DB with the contents of a named backup file. Routes by
 *  magic bytes — `.finch.bak` (zip) goes through importPackBytesLocked
 *  (restores DB + attachments); legacy `.sqlite3.bak` (bare DB) goes through
 *  importDbBytesLocked. Files older than this PR remain restorable, and so
 *  are `.kept.` copies. */
export function restoreBackup(name: string, opts: ImportOptions = {}): Promise<ImportResult> {
  return serialize(async () => {
    const entry = await findBackup(name);
    const bytes = new Uint8Array(await fs.readFile(entry.path));
    const { detectFileKind } = await import('./pack');
    const kind = detectFileKind(bytes.subarray(0, 16));
    if (kind === 'zip') return importPackBytesLocked(bytes, opts);
    if (kind === 'sqlite') return importDbBytesLocked(bytes, opts);
    throw new InputRefusal('Unrecognised backup format');
  });
}

/** Read the full app state from the server database. Catches up any due
 *  budget rollovers (idempotent — no-op when no period boundary has passed
 *  since the last call) before projecting. */
export async function readState(): Promise<ProjectedState> {
  return serialize(async () => {
    const db = await getServerDb();
    await rollBudgetsIfDue(db.exec, today());
    // Numbered here, one at a time: the order of the numbers is the order of the ledger.
    return stampState(await projectState(db.exec), db.saves);
  });
}

/** Run a write against the server database, return new state. The write is
 *  wrapped in a BEGIN/COMMIT pair so a partial mutation rolls back on throw —
 *  WAL handles durability on COMMIT via the synchronous=NORMAL bootstrap. */
let afterCommitHook: (() => void) | null = null;

/** Test-only: run `fn` after COMMIT and before projecting state (a throw
 *  simulates a post-commit failure). Null turns it off. */
export function _setAfterCommitHookForTests(fn: (() => void) | null): void {
  afterCommitHook = fn;
}

/** `save` is the id its page gave it (shared/saves.ts). */
export function withWrite(fn: (exec: Exec) => Promise<void>, save?: string | null): Promise<ProjectedState> {
  return serialize(async () => {
    const db = await getServerDb();
    let undo: UndoPlan;
    await db.exec('BEGIN');
    try {
      const before = await undoMark(db.exec);
      await fn(db.exec);
      await rollBudgetsIfDue(db.exec, today());
      await bumpUpdated(db.exec);
      undo = await planUndo(db.exec, db.file, before);
      await db.exec('COMMIT');
    } catch (err) {
      await db.exec('ROLLBACK').catch(() => {});
      discardAttachmentCleanup(db.exec);
      discardUndo(db.exec);
      throw err;
    }
    saveDone(db.saves, save);
    const offer = await commitUndo(db.exec, db.file, undo);
    if (offer) endUndoLater(offer, db.file);
    try {
      afterCommitHook?.();
      return stampState(await projectState(db.exec), db.saves);
    } finally {
      // File unlinks queued by handlers run only after COMMIT succeeded; a
      // rolled-back transaction kept its rows, so it kept its files too.
      await flushAttachmentCleanup(db.exec);
    }
  });
}

/** End an Undo offer once its time is up. It never opens the ledger for that: closed
 *  meanwhile, opening it ends the offer. */
function endUndoLater(offer: UndoOffer, file: string): void {
  const timer = setTimeout(() => {
    serialize(async () => {
      const db = await proc.db?.catch(() => null);
      await expireUndo(offer, file, db?.exec ?? null);
    }).catch((err: unknown) => logFault('Could not end an undo offer', err));
  }, UNDO_HOLD_MS);
  // It must not keep the process running.
  timer.unref();
}

// Auto-backup configuration. Backups are siblings of the live DB file with
// timestamped names; retention keeps the most recent N.
//
// Format: `.finch.bak` packs (DB + receipts + manifest) going forward;
// legacy `.sqlite3.bak` bare-DB backups are still readable on restore for
// users with on-disk history from before this change.
// Frequency + retention are read from app_state via `readBackupConfig`
// (env vars are fallback defaults — see `backend/db/state.ts`).
const BACKUP_NEW_SUFFIX = '.finch.bak';
const BACKUP_LEGACY_SUFFIX = '.sqlite3.bak';
const BACKUP_PREFIX = 'finch-';
/** A backup being written. */
const BACKUP_PARTIAL_PREFIX = '.finch-backup-partial-';

/** Marks a copy that finch itself never deletes, `finch-<stamp>.kept.finch.bak`: one the user
 *  asked for, the one saved before an import or restore, and the one of a ledger this build
 *  refused (design §2.3). The installer's are marked too, and it deletes the older ones that its
 *  updates made (shared/update-copy.ts). Retention never deletes one, and the backup throttle never counts one. */
const KEPT_MARK = '.kept.';

function isBackupName(name: string): boolean {
  if (!name.startsWith(BACKUP_PREFIX)) return false;
  return name.endsWith(BACKUP_NEW_SUFFIX) || name.endsWith(BACKUP_LEGACY_SUFFIX);
}

const isKeptName = (name: string) => name.includes(KEPT_MARK);

function fsSafeTimestamp(d: Date = new Date()): string {
  // ISO 8601 with colons / dots swapped for filesystem-friendly chars; ends
  // in 'Z' so backups sort chronologically by filename.
  return d.toISOString().replace(/[:.]/g, '-').replace(/-(\d{3})Z$/, 'Z');
}

/** List existing backup files in the data dir, newest first. Includes both
 *  the new `.finch.bak` packs and any legacy `.sqlite3.bak` bare-DB backups
 *  still on disk.
 *
 *  Never the live ledger file, whatever it is called: FINCH_DB_FILE can be a name
 *  that looks like a backup's, and everything listed here can be pruned, deleted
 *  and downloaded. It is recognised by the file itself, so a link to it isn't
 *  listed either. */
export async function listBackups(): Promise<BackupEntry[]> {
  const { dir, full: liveFile } = dbFile();
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }
  const backups = entries.filter((name) => isBackupName(name) && name !== path.basename(liveFile));
  const live = await fs.stat(liveFile).catch(() => null);
  const out: BackupEntry[] = [];
  for (const name of backups) {
    const full = path.join(dir, name);
    try {
      const st = await fs.stat(full);
      if (live && st.dev === live.dev && st.ino === live.ino) continue;
      // A name reserved by a placement that crashed before the rename: not a backup.
      if (st.size === 0) continue;
      out.push({ path: full, name, size: st.size, createdAt: st.mtime.toISOString(), kept: isKeptName(name), ...(updateCopy(name) && { beforeUpdate: true as const }) });
    } catch {
      // race: file vanished between readdir and stat — skip
    }
  }
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return out;
}

/** The listed backup with exactly this name. The one way from a name someone sent to a
 *  file: the name is compared, never joined to a path. */
async function findBackup(name: string): Promise<BackupEntry> {
  const entry = (await listBackups()).find((b) => b.name === name);
  if (!entry) throw new I18nError('error.backup.notFound', {}, 'Backup not found');
  return entry;
}

/** Delete one backup for good; also a `.kept.` copy, which retention leaves alone. */
export function deleteBackup(name: string): Promise<void> {
  return serialize(async () => fs.unlink((await findBackup(name)).path));
}

/** Open one backup for reading. The caller closes `file`; from here on it is readable
 *  to the end even if the backup is deleted meanwhile. */
export function openBackup(name: string): Promise<{ file: fs.FileHandle; name: string; size: number }> {
  return serialize(async () => {
    const entry = await findBackup(name);
    return { file: await fs.open(entry.path, 'r'), name: entry.name, size: entry.size };
  });
}

/** On so many days the last backup of the day stays as well: with one an hour, the newest
 *  14 can all be from today. */
const DAILY_BACKUP_DAYS = 30;

/** Delete the automatic backups that are neither `made`, nor among the newest `keep`, nor
 *  the last of one of the 30 most recent other days that have one. Days are the server's
 *  own, as the clock on its wall has them.
 *
 *  The clock may be wrong. Counting back from today, one a year ahead would put every
 *  real day out of reach; so days are counted by the backups there are, and the day of
 *  `made` isn't one of the 30, or it would push out the oldest. Backups dated after now
 *  come from such a clock: they take no place, and stay until their day comes or someone
 *  deletes them. */
async function pruneBackups(keep: number, made: string): Promise<void> {
  const all = (await listBackups()).filter((b) => !b.kept); // newest first
  const now = Date.now();
  const dayOf = (b: BackupEntry) => new Date(b.createdAt).toDateString();
  const days = new Set(all.filter((b) => b.path === made).map(dayOf));
  const upToNow = all.filter((b) => b.path === made || new Date(b.createdAt).getTime() <= now);
  for (const [i, b] of upToNow.entries()) {
    const lastOfItsDay = !days.has(dayOf(b)) && days.size <= DAILY_BACKUP_DAYS;
    if (lastOfItsDay) days.add(dayOf(b));
    if (i >= keep && !lastOfItsDay && b.path !== made) await fs.unlink(b.path).catch(() => {});
  }
}

/**
 * Snapshot the live server DB to a timestamped sibling:
 *   <FINCH_DB_DIR>/finch-YYYY-MM-DDTHH-MM-SSZ.finch.bak
 *
 * Format is a `.finch` pack (DB + receipts + manifest, PACK_FORMAT_PLAN §3)
 * so restoring brings receipts back too — not just the database. Frequency
 * + retention come from app_state (`readBackupConfig`), env vars are
 * fallback defaults.
 *
 * Gates (highest to lowest priority):
 *   - `opts.force === true` — write a backup unconditionally, bypassing
 *     both throttle and the "off" setting, as a `.kept.` copy. Used by import-time safety
 *     snapshots and by the user-pressed "Backup now" button.
 *   - frequencyMs === -1 — auto-backup is off; return without writing.
 *     `created: false` in the result.
 *   - throttle: if the newest existing backup is younger than frequencyMs,
 *     return its path with `created: false`.
 *   - else: write a fresh pack; prune beyond retention (`pruneBackups`).
 *
 * Result.path is the file path that should be considered "the current
 * backup," whether we wrote it just now or not. result.created is true
 * iff a new file was just written.
 */
export async function autoBackup(opts?: { force?: boolean }): Promise<{ path: string; created: boolean }> {
  const { path, created } = await serialize(() => autoBackupLocked(opts));
  return { path, created };
}

/** The longest wait before looking again. The setting can be weeks, or in an imported file
 *  anything, and a timer can't be set for longer than about 24 days. */
const MAX_BACKUP_WAIT_MS = 6 * 60 * 60 * 1000;

function clearBackupTimer(): void {
  if (proc.backupTimer) clearTimeout(proc.backupTimer);
  proc.backupTimer = null;
}

/** The user changed something: back up as often as Settings › Backups says. When the last
 *  backup is too recent, the change waits until the next one is due, so that the last of
 *  several changes is in a backup too. The answer to the change doesn't wait for it. A
 *  backup that fails is told on the Backups page, and tried again at the next change. */
export function backUpAfterChange(): Promise<void> {
  return serialize(async () => {
    try {
      const { waitMs } = await autoBackupLocked();
      // Set anew each time: the setting may have changed since, by this very change.
      clearBackupTimer();
      if (waitMs === undefined) return;
      proc.backupTimer = setTimeout(() => {
        proc.backupTimer = null;
        void backUpAfterChange();
      }, Math.min(waitMs, MAX_BACKUP_WAIT_MS));
      // It must not keep the process running.
      proc.backupTimer.unref();
    } catch (err) {
      logFault('Automatic backup failed', err);
    }
  });
}

/** finch was opened: back up what no backup has yet, such as a change that was waiting when
 *  the server stopped, a scheduled item booked just now, or a ledger just imported. */
export async function backUpIfBehind(): Promise<void> {
  const behind = await withDb(async ({ exec, file }) => readBackupNote(file).mark !== (await ledgerMark(exec))).catch(() => false);
  if (behind) await backUpAfterChange();
}

/** When the last backup failed, or null. */
export const backupFailedAt = (): string | null => proc.backupFailedAt ?? readBackupNote(dbFile().full).failedAt;

/** Test-only: forget a change that is waiting. */
export function _clearBackupTimerForTests(): boolean {
  const waiting = !!proc.backupTimer;
  clearBackupTimer();
  return waiting;
}

// Inner backup — assumes the caller already holds the write-chain lock. `waitMs` is how
// long until the next one is due, when it was too early for this one.
async function autoBackupLocked(opts?: { force?: boolean }): Promise<{ path: string; created: boolean; waitMs?: number }> {
  const db = await getServerDb();
  const cfg = await readBackupConfig(db.exec);
  const forced = opts?.force === true;

  if (!forced && cfg.frequencyMs < 0) {
    // Off — return the most recent existing backup (if any), or an empty
    // marker the caller can detect via `created: false`.
    const existing = (await listBackups()).filter((b) => !b.kept);
    return { path: existing[0]?.path ?? '', created: false };
  }

  // A `.kept.` copy may be of another ledger: it never delays the next one.
  // Nor is one dated ahead by a wrong clock: it would hold the next one back for good.
  const age = (b: BackupEntry) => Date.now() - new Date(b.createdAt).getTime();
  const newest = (await listBackups()).find((b) => !b.kept && age(b) >= 0);
  if (!forced && newest && cfg.frequencyMs > 0 && age(newest) < cfg.frequencyMs) {
    return { path: newest.path, created: false, waitMs: cfg.frequencyMs - age(newest) };
  }

  const { dir, full } = dbFile();
  await fs.mkdir(dir, { recursive: true });
  let target = '';
  // Written under another name, which is never listed, and named once it is on the disk:
  // half a backup would count as the newest and push out a good one.
  const partial = path.join(dir, `${BACKUP_PARTIAL_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    for (const n of await fs.readdir(dir)) {
      if (n.startsWith(BACKUP_PARTIAL_PREFIX)) await fs.rm(path.join(dir, n), { force: true });
    }
    // A .finch pack: the database, every receipt and a manifest, from one consistent copy.
    const mark = await ledgerMark(db.exec);
    const { bytes } = await exportPackBytesLocked();
    await fs.writeFile(partial, Buffer.from(bytes), { flag: 'wx' });
    await fsyncPath(partial);
    // Linked where the drive has them, or renamed over a name reserved for it where it
    // doesn't. Neither overwrites: of two in one second the first may be the copy of a
    // ledger that an import has just replaced.
    const stamp = fsSafeTimestamp();
    for (let n = 1; target === ''; n++) {
      const free = path.join(dir, `${BACKUP_PREFIX}${stamp}${n === 1 ? '' : `-${n}`}${forced ? '.kept' : ''}${BACKUP_NEW_SUFFIX}`);
      try {
        await placeFile(partial, free);
        target = free;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
    await fs.rm(partial, { force: true });
    await fsyncPath(dir, true);
    proc.backupFailedAt = null;
    writeBackupNote(full, { mark, failedAt: null });
  } catch (err) {
    await fs.rm(partial, { force: true }).catch(() => {});
    // In memory too: a full disk may not take the note either.
    proc.backupFailedAt = new Date().toISOString();
    writeBackupNote(full, { failedAt: proc.backupFailedAt });
    throw err;
  }

  if (!forced) await pruneBackups(cfg.retention, target);
  return { path: target, created: true };
}

function includeHostname(): boolean {
  // Opt-out switch — set FINCH_EXPORT_INCLUDE_HOST=0 to omit hostname from
  // exported files (privacy in shared contexts).
  return process.env.FINCH_EXPORT_INCLUDE_HOST !== '0';
}

/**
 * Export a copy of the DB with provenance stamped into db_metadata
 * (exported_at, exported_from, row_counts, checksum). The live DB is not
 * mutated — VACUUM INTO writes a clean snapshot to a tmp file, we stamp
 * metadata on it, then read its bytes back.
 */
export function exportDbBytes(): Promise<{ bytes: Uint8Array; filename: string }> {
  return serialize(exportDbBytesLocked);
}

async function exportDbBytesLocked(): Promise<{ bytes: Uint8Array; filename: string }> {
  const refusal = await liveRefusalLocked();
  if (refusal) return { bytes: await asIsDbBytes(), filename: `finch-${fileTimestamp()}.sqlite3` };
  const db = await getServerDb();
  const tmp = path.join(os.tmpdir(), `finch-export-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite3`);
  runOnce(db.driver, 'VACUUM INTO ?', tmp);
  try {
    const clone = await openDb(tmp);
    try {
      applyPragmaBootstrap(clone);
      const cloneExec = execFor(clone);
      const counts = await rowCounts(cloneExec);
      const checksum = await computeChecksum(cloneExec);
      await stampExport(cloneExec, {
        exportedAt: new Date().toISOString(),
        exportedFrom: includeHostname() ? os.hostname() : null,
        rowCounts: counts,
        checksum,
      });
      // Drain the WAL into the snapshot file before reading so the bytes are
      // self-contained and won't carry a stale -wal sidecar with them.
      clone.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      clone.close();
    }
    const bytes = new Uint8Array(await fs.readFile(tmp));
    const ts = new Date().toISOString().replace(/[:.]/g, '-').replace(/Z$/, 'Z');
    return { bytes, filename: `finch-${ts}.sqlite3` };
  } finally {
    await fs.unlink(tmp).catch(() => {});
    await removeSidecars(tmp).catch(() => {});
  }
}

/**
 * Export the server DB + every receipt attachment as a single `.finch` pack
 * (PACK_FORMAT_PLAN §4). The DB snapshot uses the same VACUUM INTO + stamp
 * dance as exportDbBytes; the attachment list is read from the **clone** so
 * the pack is internally consistent (no row references a file we didn't
 * include, no included file lacks a row).
 */
export function exportPackBytes(): Promise<{ bytes: Uint8Array; filename: string }> {
  return serialize(exportPackBytesLocked);
}

// Inner pack export — assumes the caller already holds the write-chain lock.
async function exportPackBytesLocked(): Promise<{ bytes: Uint8Array; filename: string }> {
  const refusal = await liveRefusalLocked();
  if (refusal) return { bytes: await asIsPackBytes(refusal), filename: `finch-${fileTimestamp()}.finch` };

  const { listAttachmentFiles } = await import('../queries/attachments');
  const { resolveAttachmentPath } = await import('./paths');
  const { buildPack } = await import('./pack');

  const db = await getServerDb();
  const tmp = path.join(os.tmpdir(), `finch-export-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite3`);
  runOnce(db.driver, 'VACUUM INTO ?', tmp);
  try {
    let attachmentRows: { id: string; relPath: string }[] = [];
    let rowCountsOut: Record<string, number> = {};
    let versions!: ExportVersions;

    const clone = await openDb(tmp);
    try {
      applyPragmaBootstrap(clone);
      const cloneExec = execFor(clone);
      versions = await readExportVersions(cloneExec);
      rowCountsOut = await rowCounts(cloneExec);
      const checksum = await computeChecksum(cloneExec);
      await stampExport(cloneExec, {
        exportedAt: new Date().toISOString(),
        exportedFrom: includeHostname() ? os.hostname() : null,
        rowCounts: rowCountsOut,
        checksum,
      });
      // Pull attachment pointers from the clone so the pack is consistent
      // with the DB snapshot it ships with.
      const files = await listAttachmentFiles(cloneExec);
      attachmentRows = files.map((f) => ({ id: f.id, relPath: f.relPath }));
      clone.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      clone.close();
    }
    const dbBytes = new Uint8Array(await fs.readFile(tmp));

    // Resolve each attachment to its absolute disk path under FINCH_DB_DIR.
    // resolveAttachmentPath refuses anything that escapes the attachments
    // root, so a malformed rel_path can't redirect the pack to read elsewhere.
    const attachmentFiles: { id: string; relPath: string; absPath: string }[] = [];
    for (const att of attachmentRows) {
      const abs = resolveAttachmentPath(att.relPath);
      if (!abs) {
        // Defensive: skip rather than throw — the row points outside the
        // attachments root, which would have to be tampering at the DB level.
        logNote('An export left out a receipt whose place is outside the receipts folder');
        continue;
      }
      // Skip rows whose file is missing on disk (rare crash window where the
      // DB outlived the file). The receiver would reject the pack on sha256
      // mismatch anyway; better to omit cleanly.
      try {
        await fs.access(abs);
      } catch {
        logNote('An export left out a receipt whose file is missing');
        continue;
      }
      attachmentFiles.push({ id: att.id, relPath: att.relPath, absPath: abs });
    }

    const appVersion = await readAppVersion();
    const built = await buildPack({
      dbBytes,
      attachmentFiles,
      meta: {
        appVersion,
        ...versions,
        exportedAt: new Date().toISOString(),
        exportedFrom: includeHostname()
          ? { device: 'web', device_name: os.hostname() }
          : { device: 'web' },
        rowCounts: rowCountsOut,
      },
    });

    const ts = new Date().toISOString().replace(/[:.]/g, '-').replace(/Z$/, 'Z');
    return { bytes: built.bytes, filename: `finch-${ts}.finch` };
  } finally {
    await fs.unlink(tmp).catch(() => {});
    await removeSidecars(tmp).catch(() => {});
  }
}

const readAppVersion = async (): Promise<string> => backendVersion();

const fileTimestamp = () => new Date().toISOString().replace(/[:.]/g, '-');

// ---------------------------------------------------------------------------
// As-is copies of a refused ledger (design §1.5, §2.3)
// ---------------------------------------------------------------------------
// A ledger this build refused is never opened read-write: not for a backup,
// not for an export. Its copies are taken from a read-only connection with
// VACUUM INTO, which folds in any rows still in its -wal, and carry no claim
// about versions: `schema_version: "unknown"`, no `min_reader_version`, and
// the pack format its probe calls for ("2": old builds refuse it).

/** The refused live database, as it is, through a read-only connection,
 *  except its `db_metadata.checksum`, which is cleared: it describes the
 *  ledger as some earlier export saw it, so after any later edit it no longer
 *  matches, and an import of the copy would be refused for it forever. The
 *  checksum doesn't cover `db_metadata`, so nothing else changes.
 *
 *  When the ledger can't be read in place because its folder can't be
 *  written (a WAL ledger can't make its -shm; cantReadInPlace), a private
 *  copy of its files is read
 *  instead, and used only when it passes quick_check: the copy is the user's
 *  safety net. Any other failure stands. Busy is LedgerBusyError. */
async function asIsDbBytes(): Promise<Uint8Array> {
  const { full } = dbFile();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-as-is-'));
  const tmp = path.join(tmpDir, 'finch.sqlite3');
  try {
    try {
      await withReadOnly(full, (ro) => runOnce(ro, 'VACUUM INTO ?', tmp), { busyTimeoutMs: probeBusyTimeoutMs });
    } catch (err) {
      if (isBusyError(err)) throw new LedgerBusyError();
      // Only for a folder nothing can write to: the files are copied with no
      // lock, so for anything else the error stands.
      if (!(await cantReadInPlace(err, full))) throw err;
      await fs.rm(tmp, { force: true });
      await vacuumPrivateCopy(full, tmpDir, tmp).catch(() => {
        throw err;
      });
    }
    await clearChecksum(tmp);
    return new Uint8Array(await fs.readFile(tmp));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Every file in the live receipts folder, as pack attachments. The refused
 *  database can't be asked which receipts it has, so the folder is: each
 *  item's id is its file name without the extension, as in iOS's kept-copy
 *  packs. */
async function receiptFolderFiles(): Promise<{ id: string; relPath: string; absPath: string }[]> {
  const { dir, full } = dbFile();
  const out: { id: string; relPath: string; absPath: string }[] = [];
  /** Every file under `root`, listed in the pack under `under`. */
  const walk = async (root: string, d: string, under: string): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(d, { withFileTypes: true });
    } catch {
      return; // no such folder
    }
    for (const e of entries) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) await walk(root, abs, under);
      else if (e.isFile()) {
        const rel = path.relative(root, abs).split(path.sep).join('/');
        out.push({ id: e.name.replace(/\.[^.]*$/, ''), relPath: `${under}/${rel}`, absPath: abs });
      }
    }
  };
  const p = swapPaths(dir, full);
  await walk(p.attachments, p.attachments, 'attachments');
  // A swap a crash interrupted (a marker settle refused) may hold receipts in
  // its other two folders too: each goes in under its own folder, so none is
  // lost and none collides with a live one.
  if (existsSync(p.marker)) {
    await walk(p.attachmentsOld, p.attachmentsOld, 'attachments/_interrupted-old');
    await walk(p.attachmentsIncoming, p.attachmentsIncoming, 'attachments/_interrupted-incoming');
  }
  return out;
}

/** The refused live ledger and its receipts as a `.finch` pack, as they are. */
async function asIsPackBytes(refusal: LedgerRefusedError): Promise<Uint8Array> {
  const { buildPack } = await import('./pack');
  const built = await buildPack({
    dbBytes: await asIsDbBytes(),
    attachmentFiles: await receiptFolderFiles(),
    meta: {
      appVersion: await readAppVersion(),
      schemaVersion: 'unknown',
      minReaderVersion: null,
      packFormatVersion: packFormatFor(refusal.probe),
      exportedAt: new Date().toISOString(),
      exportedFrom: includeHostname() ? { device: 'web', device_name: os.hostname() } : { device: 'web' },
      rowCounts: {},
    },
  });
  return built.bytes;
}

/** Keep the refused live ledger, as it is, before an import or restore
 *  replaces it: `finch-<stamp>.kept.finch.bak` beside the backups. Written
 *  under a temporary name in the same folder, fsynced, then named by
 *  `placeFile`: linked where the drive has hard links, or renamed over a name
 *  reserved for it where it doesn't. Neither overwrites another copy, so a
 *  crash never leaves a partial `.kept.` copy that looks whole (at most an
 *  empty reservation, which `listBackups` skips). Returns its path. */
async function keepAsIsCopyLocked(refusal: LedgerRefusedError): Promise<string> {
  const { dir } = dbFile();
  const bytes = await asIsPackBytes(refusal);
  // Partial copies a crash left: never listed (they aren't backup names).
  for (const n of await fs.readdir(dir)) {
    if (n.startsWith(KEPT_PARTIAL_PREFIX)) await fs.rm(path.join(dir, n), { force: true });
  }
  const partial = path.join(dir, `${KEPT_PARTIAL_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    await fs.writeFile(partial, Buffer.from(bytes), { flag: 'wx' });
    await fsyncPath(partial);
    crashAt('keptCopyWritten');
    const stamp = fsSafeTimestamp();
    for (let n = 1; ; n++) {
      const target = path.join(dir, `${BACKUP_PREFIX}${stamp}${n === 1 ? '' : `-${n}`}.kept${BACKUP_NEW_SUFFIX}`);
      try {
        await placeFile(partial, target);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw err;
      }
      await fs.rm(partial, { force: true });
      await fsyncPath(dir, true);
      return target;
    }
  } catch (err) {
    if (!(err instanceof SimulatedCrash)) await fs.rm(partial, { force: true }).catch(() => {});
    throw err;
  }
}

// ---------------------------------------------------------------------------
// After an older finch opened the ledger (design §2.6.2)
// ---------------------------------------------------------------------------

/** "Upgrade anyway" on a ledger held because an older finch changed it and the
 *  check found new problems with an upgrade waiting (§2.6.2 step 5, Q12 c):
 *  keep a `.kept.` copy of it as it is first (retention never deletes one),
 *  then record the current problems, run the waiting steps and finish the
 *  recovery. Refused unless the live ledger is held for that reason. Returns
 *  the kept copy's path. A step that fails leaves the ledger at its last
 *  completed step, with the copy kept; the next open shows the failure. */
export function upgradeAnyway(): Promise<{ keptPath: string }> {
  return serialize(async () => {
    const refusal = await liveRefusalLocked();
    if (refusal?.reason !== 'loweredHeld') {
      throw new I18nError('error.upgradeAnyway.notHeld', {}, "This ledger isn't waiting for an upgrade. Nothing in it has been changed.");
    }
    const keptPath = await keepAsIsCopyLocked(refusal);
    const { full } = dbFile();
    const driver = await openDb(full);
    try {
      applyPragmaBootstrap(driver);
      if (proc.exclusive) holdExclusive(driver);
      const done = await upgradeHeldLedger(driver, {
        source: contractSource(),
        now: nowIsoSeconds(),
        instanceId: randomUUID(),
        appVersion: await readAppVersion(),
      });
      driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      proc.notice = { kind: 'olderVersionChecked', problems: done.problemCount };
    } finally {
      driver.close();
      // The refusal described the file as it was; the next open sees it as it is now.
      proc.db = null;
      if (proc.exclusive) await getServerDb().catch(() => {}); // as after a swap
    }
    return { keptPath };
  });
}

/** The notice to show once, if finch has just recovered a ledger an older finch
 *  had opened (Q12 a, b); null otherwise. Taking it clears it. */
export function takeLedgerNotice(): Promise<LedgerNotice | null> {
  return serialize(async () => {
    const notice = proc.notice ?? null;
    proc.notice = null;
    return notice;
  });
}

/** The temporary name a kept copy is written under before it is named. */
const KEPT_PARTIAL_PREFIX = '.finch-kept-partial-';
