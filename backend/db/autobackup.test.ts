import { describe, test, expect, beforeEach, afterEach, setSystemTime, spyOn } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  autoBackup, backUpAfterChange, backUpIfBehind, backupFailedAt, exportPackBytes, getServerDb, importPackBytes, listBackups,
  restoreBackup, withWrite, _clearBackupTimerForTests, _resetServerDbForTests,
} from './core/server';
import { applyMutation } from './mutate';
import { setAppState } from '@/backend/db/queries/appState';
import { detectFileKind } from './core/pack';

// Each test gets a fresh tmp dir + resets the cached server connection so it
// reopens against that dir. Without the reset, the singleton would keep
// writing to whichever dir the first test happened to point at.

let tmpDir: string;
let originalDir: string | undefined;
let originalKeep: string | undefined;
let originalInterval: string | undefined;

beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  originalKeep = process.env.FINCH_BACKUP_KEEP;
  originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-autobackup-'));
  process.env.FINCH_DB_DIR = tmpDir;
  _resetServerDbForTests();
});

afterEach(async () => {
  _clearBackupTimerForTests();
  _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  if (originalKeep === undefined) delete process.env.FINCH_BACKUP_KEEP;
  else process.env.FINCH_BACKUP_KEEP = originalKeep;
  if (originalInterval === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = originalInterval;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

/** At that hour, so that a few of them are on one day whenever this runs. */
const tenDaysAgo = (hour: number) => { const d = new Date(Date.now() - 10 * 86400000); d.setHours(hour, 0, 0, 0); return d; };

test('autoBackup writes a sibling .finch.bak pack with timestamped name + zip content', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  const { path: backupPath, created } = await autoBackup();
  expect(created).toBe(true);
  expect(backupPath.startsWith(tmpDir)).toBe(true);
  expect(path.basename(backupPath)).toMatch(/^finch-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.finch\.bak$/);
  // Body is a .finch pack — first 4 bytes are the zip local-file header.
  const buf = await fs.readFile(backupPath);
  expect(detectFileKind(new Uint8Array(buf.subarray(0, 16)))).toBe('zip');
});

test('autoBackup throttle: second call within minInterval returns the same path with created=false', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '60000'; // 1 min
  const a = await autoBackup();
  const b = await autoBackup();
  expect(a.created).toBe(true);
  expect(b.created).toBe(false);
  expect(b.path).toBe(a.path);
  expect((await listBackups()).length).toBe(1);
});

test('autoBackup retention: prunes oldest beyond FINCH_BACKUP_KEEP', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  process.env.FINCH_BACKUP_KEEP = '3';
  // Drop 4 fake older backup files into the dir (with mtimes in the past so
  // listBackups() sorts them after the real one we're about to write). This
  // avoids the >1s/file wait that the second-precision timestamp would force.
  // All on one day: the last of each day stays for 30 days, so only the newest
  // count is what is left to test here.
  for (let i = 0; i < 4; i++) {
    const name = `finch-2025-01-0${i + 1}T00-00-00Z.finch.bak`;
    const p = path.join(tmpDir, name);
    await fs.writeFile(p, Buffer.from('fake'));
    const past = tenDaysAgo(8 + i);
    await fs.utimes(p, past, past);
  }
  await autoBackup(); // real one — should retain 3 newest (incl. itself), prune 2
  const all = await listBackups();
  expect(all.length).toBe(3);
});

test('the last backup of each of the past 30 days stays, beside the newest ones', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  process.env.FINCH_BACKUP_KEEP = '2';
  const at = async (daysAgo: number, hour: number) => {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    d.setHours(hour, 0, 0, 0);
    const p = path.join(tmpDir, `finch-${daysAgo}d-${hour}h.finch.bak`);
    await fs.writeFile(p, 'x');
    await fs.utimes(p, d, d);
  };
  for (const day of [1, 2, 29, 30]) for (const hour of [0, 9, 23]) await at(day, hour);
  const { path: now } = await autoBackup();
  // The newest two are today's and yesterday's last; then the last of each of the 30 most
  // recent days that have a backup, so the 30th day back stays too.
  expect((await listBackups()).map((b) => b.name)).toEqual([
    path.basename(now), 'finch-1d-23h.finch.bak', 'finch-2d-23h.finch.bak', 'finch-29d-23h.finch.bak', 'finch-30d-23h.finch.bak',
  ]);
});

test('only the 30 most recent days that have a backup keep theirs', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  process.env.FINCH_BACKUP_KEEP = '1';
  for (let day = 1; day <= 31; day++) await backupAt(day, 12);
  await autoBackup();
  const names = (await listBackups()).map((b) => b.name);
  // The one just made, and 30 days before it.
  expect(names).toHaveLength(31);
  expect(names).toContain('finch-30d-12h.finch.bak');
  expect(names).not.toContain('finch-31d-12h.finch.bak');
});

/** An automatic backup file dated `daysAgo` days back at `hour`, as the writer would
 *  have stamped it then. */
async function backupAt(daysAgo: number, hour: number): Promise<string> {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, 0, 0, 0);
  const p = path.join(tmpDir, `finch-${daysAgo}d-${hour}h.finch.bak`);
  await fs.writeFile(p, 'x');
  await fs.utimes(p, d, d);
  return p;
}

test('a backup made with the clock a year ahead deletes no backup of the past 30 days', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  process.env.FINCH_BACKUP_KEEP = '2';
  const { path: today } = await autoBackup();
  const past = Array.from({ length: 29 }, (_, i) => i + 1);
  for (const day of past) await backupAt(day, 23);
  const wrong = new Date(Date.now() + 366 * 86400000);
  // The disk dates a file by the same wrong clock; the test's clock doesn't reach it.
  const link = fs.link;
  const spy = spyOn(fs, 'link').mockImplementation(async (from, to) => { await link(from, to); await fs.utimes(to, wrong, wrong); });
  setSystemTime(wrong);
  try {
    expect((await autoBackup()).created).toBe(true);
  } finally {
    setSystemTime();
    spy.mockRestore();
  }
  const names = (await listBackups()).map((b) => b.name);
  expect(names).toEqual(expect.arrayContaining([path.basename(today), ...past.map((day) => `finch-${day}d-23h.finch.bak`)]));
  expect(names).toHaveLength(31);
});

test('on a drive without hard links backups are made all the same, and none overwrites another', async () => {
  const spy = spyOn(fs, 'link').mockImplementation(async () => { throw Object.assign(new Error('no links here'), { code: 'ENOTSUP' }); });
  try {
    const made = [await autoBackup({ force: true }), await autoBackup({ force: true })];
    expect(new Set(made.map((b) => b.path)).size).toBe(2);
    for (const b of made) expect(detectFileKind(new Uint8Array((await fs.readFile(b.path)).subarray(0, 16)))).toBe('zip');
    const { bytes } = await exportPackBytes();
    const { backupPath } = await importPackBytes(bytes, { confirmOverwrite: true });
    expect((await listBackups()).map((b) => b.path)).toContain(backupPath);
  } finally {
    spy.mockRestore();
  }
});

test('on a drive without hard links a failed placement leaves no backup under any name', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  const first = await autoBackup({ force: true });
  const before = (await fs.readdir(tmpDir)).sort();
  const link = spyOn(fs, 'link').mockImplementation(async () => { throw Object.assign(new Error('no links here'), { code: 'ENOTSUP' }); });
  const rename = spyOn(fs, 'rename').mockImplementation(async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
  try {
    await expect(autoBackup({ force: true })).rejects.toMatchObject({ code: 'ENOSPC' });
  } finally {
    rename.mockRestore();
    link.mockRestore();
  }
  // The name it reserved was removed on the failure, and the partial it wrote is gone.
  expect((await fs.readdir(tmpDir)).sort()).toEqual(before);
  expect((await listBackups()).map((b) => b.path)).toEqual([first.path]);
});

test('an empty file under a backup name, a name reserved before a crash, is not a backup', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '60000';
  const made = await autoBackup();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const empty = path.join(tmpDir, 'finch-2027-03-01T00-00-00Z.finch.bak');
  await fs.writeFile(empty, '');
  expect((await listBackups()).map((b) => b.path)).toEqual([made.path]);
  expect(await autoBackup()).toEqual({ path: made.path, created: false });
});

test('a backup dated ahead takes no place among the newest, and is left alone', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  process.env.FINCH_BACKUP_KEEP = '3';
  const ahead = path.join(tmpDir, 'finch-2099-01-01T00-00-00Z.finch.bak');
  await fs.writeFile(ahead, 'x');
  await fs.utimes(ahead, new Date('2099-01-01'), new Date('2099-01-01'));
  await backupAt(1, 23);
  await backupAt(1, 9);
  await autoBackup();
  const names = (await listBackups()).map((b) => b.name);
  // The newest three are today's and yesterday's two, not the one from 2099.
  expect(names).toContain('finch-1d-9h.finch.bak');
  // It can't be judged yet, so it is kept rather than deleted.
  expect(names).toContain('finch-2099-01-01T00-00-00Z.finch.bak');
});

test('listBackups returns newest first; mixes new .finch.bak and legacy .sqlite3.bak', async () => {
  // Two pre-populated backups: one in each format. Both should surface.
  const legacyPath = path.join(tmpDir, 'finch-2025-01-01T00-00-00Z.sqlite3.bak');
  const newPath = path.join(tmpDir, 'finch-2026-01-01T00-00-00Z.finch.bak');
  await fs.writeFile(legacyPath, Buffer.from('a'));
  await fs.writeFile(newPath, Buffer.from('b'));
  await fs.utimes(legacyPath, new Date('2025-01-01'), new Date('2025-01-01'));
  await fs.utimes(newPath, new Date('2026-01-01'), new Date('2026-01-01'));
  const all = await listBackups();
  expect(all.map((b) => b.name)).toEqual([
    'finch-2026-01-01T00-00-00Z.finch.bak',
    'finch-2025-01-01T00-00-00Z.sqlite3.bak',
  ]);
});

test('autoBackup when frequencyMs = -1 (off): returns created=false, no new file', async () => {
  // No env var; instead seed app_state with frequency=-1 so the runtime sees "off".
  // First boot the DB so app_state exists.
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  await autoBackup({ force: true }); // sanity: forces one
  const before = (await listBackups()).length;
  expect(before).toBeGreaterThanOrEqual(1);

  // Now write the off setting via the mutation path (round-trip through the server).
  const { getServerDb } = await import('./core/server');
  const { setAppState } = await import('@/backend/db/queries/appState');
  const db = await getServerDb();
  await setAppState(db.exec, 'backupConfig', JSON.stringify({ frequencyMs: -1, retention: 14 }));

  const result = await autoBackup(); // not forced
  expect(result.created).toBe(false);
  // No new file was written — the count is unchanged from before.
  const after = await listBackups();
  expect(after.length).toBe(before);
});

test('autoBackup with force=true overrides both throttle AND off', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '60000';
  const a = await autoBackup({ force: true });
  expect(a.created).toBe(true);

  // Now flip to "off" via app_state.
  const { getServerDb } = await import('./core/server');
  const { setAppState } = await import('@/backend/db/queries/appState');
  const db = await getServerDb();
  await setAppState(db.exec, 'backupConfig', JSON.stringify({ frequencyMs: -1, retention: 14 }));

  // Sleep enough for a fresh timestamp (timestamp is per-second).
  await new Promise((r) => setTimeout(r, 1100));
  const b = await autoBackup({ force: true });
  expect(b.created).toBe(true);
  expect(b.path).not.toBe(a.path);
});

// A `.kept.` copy is the snapshot of a ledger finch couldn't open, taken before
// it was replaced (plans/2026-12-15-contract-and-versions-design.md §2.3). It
// may hold the user's newest data, so retention never deletes it, and it is no
// reason to skip the next scheduled backup.

test('a .kept. copy survives pruning and doesn\'t use up a retention slot', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  process.env.FINCH_BACKUP_KEEP = '2';
  const kept = path.join(tmpDir, 'finch-2024-01-01T00-00-00Z.kept.finch.bak');
  await fs.writeFile(kept, Buffer.from('kept'));
  await fs.utimes(kept, new Date('2024-01-01'), new Date('2024-01-01'));
  for (let i = 0; i < 3; i++) {
    const p = path.join(tmpDir, `finch-2025-01-0${i + 1}T00-00-00Z.finch.bak`);
    await fs.writeFile(p, Buffer.from('fake'));
    const past = tenDaysAgo(8 + i);
    await fs.utimes(p, past, past);
  }
  await autoBackup();
  const all = await listBackups();
  expect(all.filter((b) => !b.kept)).toHaveLength(2);
  expect(all.filter((b) => b.kept).map((b) => b.name)).toEqual(['finch-2024-01-01T00-00-00Z.kept.finch.bak']);
});

test('a backup asked for, and the one before an import, are never pruned nor counted', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  process.env.FINCH_BACKUP_KEEP = '2';
  const { path: asked } = await autoBackup({ force: true });
  const { bytes } = await exportPackBytes();
  const { backupPath } = await importPackBytes(bytes, { confirmOverwrite: true });
  for (let i = 0; i < 4; i++) await autoBackup();
  const all = await listBackups();
  expect(all.filter((b) => b.kept).map((b) => b.path).sort()).toEqual([asked, backupPath].sort());
  expect(all.filter((b) => !b.kept)).toHaveLength(2);
});

test('a copy an update made is told apart: kept, and made before an update; pruning leaves it alone', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  process.env.FINCH_BACKUP_KEEP = '1';
  const names = ['finch-2026-12-25T01-02-03Z.update.kept.finch.bak', 'finch-2026-12-25T01-02-03Z-2.update.kept.finch.bak', 'finch-2026-12-25T01-02-03Z.kept.finch.bak', 'finch-2026-12-23-before.update.kept.finch.bak'];
  for (const name of names) await fs.writeFile(path.join(tmpDir, name), Buffer.from('k'));
  for (let i = 0; i < 3; i++) await autoBackup();
  const all = await listBackups();
  expect(Object.fromEntries(all.filter((b) => b.name.includes('kept') || b.name.includes('before')).map((b) => [b.name, [b.kept, b.beforeUpdate ?? null]]))).toEqual({
    [names[0]]: [true, true], [names[1]]: [true, true], [names[2]]: [true, null], [names[3]]: [true, null],
  });
});

test('a fresh .kept. copy doesn\'t delay the next scheduled backup', async () => {
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '60000';
  const old = path.join(tmpDir, 'finch-2025-01-01T00-00-00Z.finch.bak');
  await fs.writeFile(old, Buffer.from('fake'));
  await fs.utimes(old, new Date('2025-01-01'), new Date('2025-01-01'));
  await fs.writeFile(path.join(tmpDir, 'finch-2099-01-01T00-00-00Z.kept.finch.bak'), Buffer.from('kept just now'));
  const r = await autoBackup();
  expect(r.created).toBe(true);
  expect(path.basename(r.path)).not.toContain('.kept.');
});

test('listBackups lists .kept. copies, marked', async () => {
  await fs.writeFile(path.join(tmpDir, 'finch-2026-01-01T00-00-00Z.kept.finch.bak'), Buffer.from('k'));
  await fs.writeFile(path.join(tmpDir, 'finch-2026-01-02T00-00-00Z.finch.bak'), Buffer.from('b'));
  const all = await listBackups();
  expect(Object.fromEntries(all.map((b) => [b.name, b.kept]))).toEqual({
    'finch-2026-01-01T00-00-00Z.kept.finch.bak': true,
    'finch-2026-01-02T00-00-00Z.finch.bak': false,
  });
});

describe('backUpAfterChange', () => {
  const setFrequency = async (frequencyMs: number) =>
    setAppState((await getServerDb()).exec, 'backupConfig', JSON.stringify({ frequencyMs, retention: 14 }));

  test('the first change is backed up; one soon after waits instead of being forgotten', async () => {
    await setFrequency(60 * 60 * 1000);
    await backUpAfterChange();
    expect(await listBackups()).toHaveLength(1);
    expect(_clearBackupTimerForTests()).toBe(false);

    await backUpAfterChange();
    expect(await listBackups()).toHaveLength(1);
    expect(_clearBackupTimerForTests()).toBe(true);
  });

  test('a change that waited is backed up once the time has passed', async () => {
    await setFrequency(1500);
    await backUpAfterChange();
    await backUpAfterChange();
    expect(await listBackups()).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 2200));
    expect(await listBackups()).toHaveLength(2);
  });

  test('off means off', async () => {
    await setFrequency(-1);
    await backUpAfterChange();
    expect(await listBackups()).toHaveLength(0);
    expect(_clearBackupTimerForTests()).toBe(false);
  });

  test('a copy kept by hand neither counts as the last backup nor is pruned', async () => {
    await setFrequency(60 * 60 * 1000);
    await fs.writeFile(path.join(tmpDir, 'finch-by-hand.kept.finch.bak'), 'x');
    await backUpAfterChange();
    expect((await listBackups()).map((b) => b.kept).sort()).toEqual([false, true]);
  });

  test('a backup dated ahead by a wrong clock does not hold the next one back', async () => {
    await setFrequency(60 * 60 * 1000);
    const ahead = path.join(tmpDir, 'finch-2099-01-01T00-00-00Z.finch.bak');
    await fs.writeFile(ahead, 'x');
    await fs.utimes(ahead, new Date('2099-01-01'), new Date('2099-01-01'));
    await backUpAfterChange();
    expect(await listBackups()).toHaveLength(2);
  });

  test('a failure is swallowed: the change it followed is saved already', async () => {
    await setFrequency(0);
    await fs.chmod(tmpDir, 0o500);
    try {
      await backUpAfterChange();
    } finally {
      await fs.chmod(tmpDir, 0o700);
    }
    expect(await listBackups()).toHaveLength(0);
  });
});

describe('automatic backups that must not be fooled', () => {
  const HOUR = 60 * 60 * 1000;
  const setFrequency = async (frequencyMs: number) =>
    setAppState((await getServerDb()).exec, 'backupConfig', JSON.stringify({ frequencyMs, retention: 14 }));
  const change = (name: string) =>
    withWrite(async (exec) => void (await applyMutation(exec, 'createTag', { ledgerId: 'personal', name })));

  test('a shorter frequency takes effect at once, not after the old wait', async () => {
    await setFrequency(7 * 24 * HOUR);
    await backUpAfterChange();
    await backUpAfterChange(); // waits for a week
    expect(await listBackups()).toHaveLength(1);
    await setFrequency(0);
    await backUpAfterChange();
    expect(await listBackups()).toHaveLength(2);
    expect(_clearBackupTimerForTests()).toBe(false);
  });

  test('a frequency too long for a timer waits instead of spinning', async () => {
    await setFrequency(400 * 24 * HOUR);
    await backUpAfterChange();
    await backUpAfterChange();
    await new Promise((r) => setTimeout(r, 300));
    expect(await listBackups()).toHaveLength(1);
    expect(_clearBackupTimerForTests()).toBe(true);
  });

  test('two backups in the same second are two files', async () => {
    const made = [await autoBackup({ force: true }), await autoBackup({ force: true }), await autoBackup({ force: true })];
    expect(new Set(made.map((b) => b.path)).size).toBe(3);
    expect(await listBackups()).toHaveLength(3);
  });

  test('a failed backup is told, leaves no file, and the next one clears it', async () => {
    await setFrequency(0);
    await fs.chmod(tmpDir, 0o500);
    try {
      await backUpAfterChange();
    } finally {
      await fs.chmod(tmpDir, 0o700);
    }
    expect(backupFailedAt()).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(await listBackups()).toHaveLength(0);
    await backUpAfterChange();
    expect(backupFailedAt()).toBeNull();
    expect(await listBackups()).toHaveLength(1);
    expect((await fs.readdir(tmpDir)).filter((n) => n.includes('partial'))).toEqual([]);
  });

  test('opening finch picks up a change that waited when the server stopped, and only then', async () => {
    await setFrequency(HOUR);
    await change('one');
    await backUpAfterChange();
    await backUpIfBehind();
    expect(_clearBackupTimerForTests()).toBe(false); // everything is in a backup

    await change('two');
    _resetServerDbForTests(); // stopped before its backup
    await backUpIfBehind();
    expect(_clearBackupTimerForTests()).toBe(true);
  });

  test('a backup is restored whatever its size; an upload is not', async () => {
    const before = process.env.FINCH_IMPORT_MAX_MB;
    process.env.FINCH_IMPORT_MAX_MB = '1';
    try {
      const { path: file } = await autoBackup({ force: true });
      const big = new Uint8Array(1024 * 1024 + 1);
      await expect(importPackBytes(big)).rejects.toThrow(/too large/i);
      // The same size as a backup gets past the size check and fails for what it is.
      await fs.writeFile(file, big);
      await expect(restoreBackup(path.basename(file))).rejects.toThrow(/format/i);
    } finally {
      if (before === undefined) delete process.env.FINCH_IMPORT_MAX_MB;
      else process.env.FINCH_IMPORT_MAX_MB = before;
    }
  });
});
