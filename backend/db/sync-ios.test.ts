// contract/tools/sync-ios.ts: carriage into the native repo. The target is a
// scratch checkout; nothing here writes finch-ios.
import { test, expect } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

const REPO = path.join(import.meta.dir, '../../..');
const SYNC = path.join(REPO, 'contract/tools/sync-ios.ts');

function run(target: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [SYNC, target, ...args], { cwd: REPO, encoding: 'utf8' });
  return { code: r.status ?? -1, out: r.stdout ?? '', err: r.stderr ?? '' };
}

test('sync-ios removes stale files once (from manifest and disk), treats a missing manifest as out of sync', () => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'finch-sync-ios-'));
  try {
    expect(fs.statSync(REPO).isDirectory()).toBe(true);
    // First sync writes the target and its manifest.
    const first = run(target);
    expect(first.err).toBe('');
    expect(first.code).toBe(0);
    expect(fs.existsSync(path.join(target, 'contract/SYNCED.json'))).toBe(true);
    expect(run(target, '--status').code).toBe(0);

    // A file both listed in the manifest and present under contract/ is what
    // a removed or renamed source looks like. It used to be collected twice,
    // and the second rmSync threw ENOENT before the manifest was written.
    const stale = 'contract/old-removed.txt';
    fs.writeFileSync(path.join(target, stale), 'old');
    const manifestPath = path.join(target, 'contract/SYNCED.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.files[stale] = 'deadbeef';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    // An extra file under contract/ that the manifest does not list at all.
    fs.writeFileSync(path.join(target, 'contract/stray.txt'), 'stray');

    const status = run(target, '--status');
    expect(status.code).toBe(1);
    expect(status.out).toContain('would remove');
    expect(status.out).toContain(stale);
    expect(status.out).toContain('contract/stray.txt');

    const second = run(target);
    expect(second.err).toBe('');
    expect(second.code).toBe(0);
    expect(fs.existsSync(path.join(target, stale))).toBe(false);
    expect(fs.existsSync(path.join(target, 'contract/stray.txt'))).toBe(false);
    const rewritten = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(rewritten.files[stale]).toBeUndefined();
    expect(run(target, '--status').code).toBe(0);

    // A present manifest whose hashes disagree with disk is out of sync:
    // mismatched hash, missing entry, and extra entry each count.
    const manifestRel = 'contract/fixtures/count-keys.json';
    const goodManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const staleHash = { ...goodManifest, files: { ...goodManifest.files, [manifestRel]: '0'.repeat(64) } };
    fs.writeFileSync(manifestPath, JSON.stringify(staleHash, null, 2) + '\n');
    const mismatched = run(target, '--status');
    expect(mismatched.code).toBe(1);
    expect(mismatched.out).toContain(`manifest hash mismatch ${manifestRel}`);

    const missingEntry = { ...goodManifest, files: { ...goodManifest.files } };
    delete missingEntry.files[manifestRel];
    fs.writeFileSync(manifestPath, JSON.stringify(missingEntry, null, 2) + '\n');
    const missing = run(target, '--status');
    expect(missing.code).toBe(1);
    expect(missing.out).toContain(`missing manifest entry ${manifestRel}`);

    const extraEntry = { ...goodManifest, files: { ...goodManifest.files, 'contract/ghost.txt': 'deadbeef' } };
    fs.writeFileSync(manifestPath, JSON.stringify(extraEntry, null, 2) + '\n');
    const extra = run(target, '--status');
    expect(extra.code).toBe(1);
    expect(extra.out).toContain('extra manifest entry contract/ghost.txt');

    // One sync rewrites the manifest; status is clean again.
    const repaired = run(target);
    expect(repaired.err).toBe('');
    expect(repaired.code).toBe(0);
    expect(run(target, '--status').code).toBe(0);

    // Missing manifest: even with every file identical, the target is not in sync.
    fs.rmSync(manifestPath);
    const noManifest = run(target, '--status');
    expect(noManifest.code).toBe(1);
    expect(noManifest.out).not.toContain('in sync');
    const resync = run(target);
    expect(resync.err).toBe('');
    expect(resync.code).toBe(0);
    expect(fs.existsSync(manifestPath)).toBe(true);
    expect(run(target, '--status').code).toBe(0);
  } finally {
    fs.rmSync(target, { recursive: true, force: true });
  }
});
