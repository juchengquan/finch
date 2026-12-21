import { test, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// These env-var reads happen at module load (dbFile() reads process.env when
// getServerDb runs). We set them per-test in beforeEach and reset in
// afterEach to keep tests isolated from any prior server-state in the runner.
let tmpDir = '';
let originalDir: string | undefined;
let originalFile: string | undefined;

beforeEach(() => {
  originalDir = process.env.FINCH_DB_DIR;
  originalFile = process.env.FINCH_DB_FILE;
  tmpDir = mkdtempSync(join(tmpdir(), 'finch-server-audit-'));
  process.env.FINCH_DB_DIR = tmpDir;
  process.env.FINCH_DB_FILE = 'audit.sqlite3';
});

afterEach(async () => {
  // Drop the cached connection + audit cache so the next test (or the next
  // process boot) sees a clean slate.
  const { _resetServerDbForTests, _resetAuditCacheForTests } = await import('./core/server');
  _resetAuditCacheForTests();
  _resetServerDbForTests();
  rmSync(tmpDir, { recursive: true, force: true });
  // Put both back: a FINCH_DB_FILE left set sends every later test file's
  // server DB to a file of this name.
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  if (originalFile === undefined) delete process.env.FINCH_DB_FILE;
  else process.env.FINCH_DB_FILE = originalFile;
});

test('getCachedAudit populates the cache on first call', async () => {
  const { getCachedAudit } = await import('./core/server');
  const first = await getCachedAudit();
  expect(first.problemCount).toBe(0);
  expect(first.problems).toEqual([]);
  expect(typeof first.checkedAt).toBe('string');
  // checkedAt is an ISO 8601 string; verify it parses to a recent timestamp.
  const t = Date.parse(first.checkedAt);
  expect(Number.isFinite(t)).toBe(true);
  expect(Math.abs(Date.now() - t)).toBeLessThan(5_000);
});

test('getCachedAudit returns the cached value on subsequent calls', async () => {
  const { getCachedAudit } = await import('./core/server');
  const first = await getCachedAudit();
  // Second call should return the SAME checkedAt — proves the cache fired
  // (a fresh audit would generate a slightly later timestamp).
  const second = await getCachedAudit();
  expect(second.checkedAt).toBe(first.checkedAt);
  expect(second.problemCount).toBe(first.problemCount);
  expect(second.problems).toBe(first.problems);
});

test('getCachedAudit resets on cache clear', async () => {
  const { getCachedAudit, _resetAuditCacheForTests, _setAuditClockForTests } = await import('./core/server');

  // Install a controllable clock. The fake clock starts at 1_000_000 ms
  // and advances by 2 ms on the second call, so the 2nd call's
  // `checkedAt` is provably different from the 1st call's. The 3rd
  // call is a cache hit and returns the 2nd call's value. No more
  // `setTimeout` flakiness.
  let clockValue = 1_000_000;
  const restoreClock = _setAuditClockForTests(() => clockValue);

  try {
    const first = await getCachedAudit();
    expect(typeof first.checkedAt).toBe('string');
    _resetAuditCacheForTests();
    // Advance the clock before the 2nd call so its `checkedAt` is
    // provably different from the 1st call's. The 3rd call is a cache
    // hit (the 2nd call repopulated the cache), so it returns the 2nd
    // call's value — which is now different from the 1st's.
    clockValue += 2;
    await getCachedAudit();
    const third = await getCachedAudit();
    expect(third.checkedAt).not.toBe(first.checkedAt);
  } finally {
    restoreClock();
  }
});

test('getCachedAudit recomputes after an import swaps the live ledger', async () => {
  const {
    getServerDb,
    getCachedAudit,
    exportDbBytes,
    importDbBytes,
    _setAuditClockForTests,
  } = await import('./core/server');
  await getServerDb();
  let clock = 1_000_000;
  const restore = _setAuditClockForTests(() => clock);
  try {
    const first = await getCachedAudit();
    expect(first.checkedAt).toBe(new Date(clock).toISOString());
    const { bytes } = await exportDbBytes();
    await importDbBytes(bytes, { confirmOverwrite: true });
    clock += 5_000;
    const after = await getCachedAudit();
    expect(after.checkedAt).toBe(new Date(clock).toISOString());
  } finally {
    restore();
  }
});
