// The web's generated copy of contract/ (plans/2026-12-15-contract-and-versions-design.md §4.2):
// a hand edit fails its hash, the baseline keeps its pin, and the web builds
// every intermediate shape the generator recorded (check 5) and the fresh
// shape the steps lead to (check 4). FinchCore's ContractGeneratedTests are
// the same checks on the Swift copy.
import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  BASELINE_DDL,
  BASELINE_SHA256,
  BASELINE_VERSION,
  CONTRACT_SCHEMA_DDL,
  CONTRACT_SCHEMA_SHA256,
  CONTRACT_SHAPE_SHA256,
  CONTRACT_STEPS,
  FROZEN_VERSION,
  MIN_READER_VERSION,
  SCHEMA_VERSION,
} from './contract.generated';
import { fingerprintOfDdl, fingerprintSha256 } from './contract-shape';
import { shapeAt } from './contract';
import * as schema from './schema';

const REPO = path.join(import.meta.dir, '../../../..');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const versions = JSON.parse(fs.readFileSync(path.join(REPO, 'contract/versions.json'), 'utf8'));

describe('contract.generated.ts', () => {
  test('a hand edit of either DDL fails its hash', () => {
    expect(sha256(CONTRACT_SCHEMA_DDL)).toBe(CONTRACT_SCHEMA_SHA256);
    expect(sha256(BASELINE_DDL)).toBe(BASELINE_SHA256);
  });

  test('the baseline keeps the sha256 contract/versions.json pins', () => {
    expect(BASELINE_SHA256).toBe(versions.baseline_sha256);
  });

  test('the versions come from contract/versions.json and the steps', () => {
    expect(FROZEN_VERSION).toBe(versions.frozen_version);
    expect(BASELINE_VERSION).toBe(versions.baseline_version);
    expect(SCHEMA_VERSION).toBe(CONTRACT_STEPS.length ? CONTRACT_STEPS[CONTRACT_STEPS.length - 1].version : FROZEN_VERSION);
    expect(MIN_READER_VERSION >= FROZEN_VERSION).toBe(true);
    expect(schema.SCHEMA_VERSION).toBe(SCHEMA_VERSION);
    expect(schema.FROZEN_VERSION).toBe(FROZEN_VERSION);
  });

  test('a shape hash is recorded for the baseline and for every step', () => {
    expect(Object.keys(CONTRACT_SHAPE_SHA256).sort()).toEqual([FROZEN_VERSION, ...CONTRACT_STEPS.map((s) => s.version)].sort());
  });

  test('the web builds every recorded shape itself (check 5)', async () => {
    for (const [v, want] of Object.entries(CONTRACT_SHAPE_SHA256)) {
      expect(`${v} ${fingerprintSha256(await shapeAt(v))}`).toBe(`${v} ${want}`);
    }
  });

  test('a fresh file has the shape the baseline plus every step gives (check 4)', async () => {
    expect(fingerprintSha256(await fingerprintOfDdl(CONTRACT_SCHEMA_DDL))).toBe(CONTRACT_SHAPE_SHA256[SCHEMA_VERSION]);
  });
});

describe('contract/tools/generate.ts', () => {
  // The generator must never read its own output (§4.2): walk its imports.
  test('never imports contract.generated.ts, directly or through anything it imports', () => {
    const seen = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"]*?from\s+['"](\.[^'"]+)['"]/g)) {
        const base = path.resolve(path.dirname(file), m[1]);
        const target = [base, `${base}.ts`, path.join(base, 'index.ts')].find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
        if (target) walk(target);
      }
    };
    walk(path.join(REPO, 'contract/tools/generate.ts'));
    expect(seen.size).toBeGreaterThan(3);
    expect([...seen].filter((f) => f.endsWith('contract.generated.ts'))).toEqual([]);
  });
});
