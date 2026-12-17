// What contract/tools/generate.ts refuses (plans/2026-12-15-contract-and-versions-design.md
// §4.1, §4.2, §5.1, §5.2). Each case edits a scratch copy of contract/ and runs the
// generator on it with --validate, which writes nothing.
import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { BASELINE_VERSION, CONTRACT_STEPS, FROZEN_VERSION, SCHEMA_VERSION } from './contract.generated';

const REPO = path.join(import.meta.dir, '../../../..');
const GENERATOR = path.join(REPO, 'contract/tools/generate.ts');
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Run the generator on a scratch copy of contract/ after `edit` changes it. */
function validate(edit: (root: string) => void): { code: number; out: string; err: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finch-contract-gen-'));
  try {
    for (const f of ['versions.json', 'schema.sql', 'baseline.sql', 'known-extras.json']) {
      fs.copyFileSync(path.join(REPO, 'contract', f), path.join(root, f));
    }
    fs.cpSync(path.join(REPO, 'contract/steps'), path.join(root, 'steps'), { recursive: true });
    edit(root);
    const r = spawnSync(process.execPath, [GENERATOR, '--validate', '--root', root], { cwd: REPO, encoding: 'utf8' });
    return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const V1 = '2027-01-10T00:00:00Z';
const write = (root: string, rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const append = (root: string, rel: string, text: string) => fs.appendFileSync(path.join(root, rel), text);
const stepJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ version: V1, min_reader_version: V1, kind: 'sql', foreign_keys_off: false, legacy_alter_table: false, summary: 't', ...over });
const setVersions = (root: string, over: Record<string, unknown>) => {
  const f = path.join(root, 'versions.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), ...over }));
};
const INDEX = 'CREATE INDEX IF NOT EXISTS idx_contract_test ON tags(name);\n';
/** A valid step after the baseline upgrade: schema.sql gains what it adds, so fresh equals upgraded. */
const validStep = (root: string) => {
  write(root, 'steps/20270110T000000Z/step.json', stepJson());
  write(root, 'steps/20270110T000000Z/up.sql', INDEX);
  append(root, 'schema.sql', INDEX);
};
/** The scratch contract without any step (the baseline upgrade and every one after it),
 *  so V1 is the first step. */
const withoutB = (root: string) => {
  for (const s of CONTRACT_STEPS) fs.rmSync(path.join(root, 'steps', s.version.replace(/[-:]/g, '')), { recursive: true });
};
/** Every committed step's version. */
const STEP_VERSIONS = CONTRACT_STEPS.map((s) => s.version);

describe('contract/tools/generate.ts', () => {
  test('accepts the committed contract, and records the baseline shape and every step\'s', () => {
    const r = validate(() => {});
    expect(r.err).toBe('');
    const shapes = JSON.parse(r.out);
    expect(Object.keys(shapes)).toEqual([FROZEN_VERSION, ...STEP_VERSIONS]);
    expect(STEP_VERSIONS[0]).toBe(BASELINE_VERSION!);
    expect(shapes[BASELINE_VERSION!]).not.toBe(shapes[FROZEN_VERSION]);
  });

  test('accepts a valid next step, and records a shape hash for it', () => {
    const r = validate(validStep);
    expect(r.err).toBe('');
    const shapes = JSON.parse(r.out);
    expect(Object.keys(shapes)).toEqual([FROZEN_VERSION, ...STEP_VERSIONS, V1]);
    expect(shapes[V1]).not.toBe(shapes[SCHEMA_VERSION]);
  });

  const refusals: [string, (root: string) => void, string][] = [
    ['schema.sql edited before any step exists', (r) => { withoutB(r); setVersions(r, { baseline_version: null }); fs.copyFileSync(path.join(r, 'baseline.sql'), path.join(r, 'schema.sql')); append(r, 'schema.sql', INDEX); }, 'differs from baseline.sql'],
    ['schema.sql edited with no step to match', (r) => append(r, 'schema.sql', INDEX), 'does not give the shape'],
    ['baseline.sql edited', (r) => append(r, 'baseline.sql', '-- edited\n'), 'contract/baseline.sql is frozen'],
    ['a PRAGMA in schema.sql', (r) => { append(r, 'schema.sql', 'PRAGMA foreign_keys = ON;\n'); append(r, 'baseline.sql', 'PRAGMA foreign_keys = ON;\n'); setVersions(r, { baseline_sha256: sha256(fs.readFileSync(path.join(r, 'baseline.sql'), 'utf8')) }); }, 'PRAGMA lines are not allowed'],
    ['a backtick', (r) => append(r, 'schema.sql', '-- `x`\n'), 'backticks are not allowed'],
    ['a step at or below FROZEN_VERSION', (r) => { validStep(r); fs.renameSync(path.join(r, 'steps/20270110T000000Z'), path.join(r, 'steps/20261019T000000Z')); write(r, 'steps/20261019T000000Z/step.json', stepJson({ version: FROZEN_VERSION, min_reader_version: FROZEN_VERSION })); }, 'must be above'],
    ['a folder not named by its version', (r) => { validStep(r); write(r, 'steps/20270110T000000Z/step.json', stepJson({ version: '2027-01-11T00:00:00Z', min_reader_version: '2027-01-11T00:00:00Z' })); }, 'the folder must be named 20270111T000000Z'],
    ['a version that is not ISO', (r) => { validStep(r); write(r, 'steps/20270110T000000Z/step.json', stepJson({ version: '2027-01-10' })); }, 'is not YYYY-MM-DDTHH:MM:SSZ'],
    ['a min_reader_version above the step', (r) => { validStep(r); write(r, 'steps/20270110T000000Z/step.json', stepJson({ min_reader_version: '2027-02-01T00:00:00Z' })); }, "above the step's own version"],
    ['a clock in up.sql', (r) => { validStep(r); write(r, 'steps/20270110T000000Z/up.sql', `UPDATE entries SET updated_at = datetime('now');\n`); }, 'clock or chance'],
    ['a PRAGMA in up.sql', (r) => { validStep(r); write(r, 'steps/20270110T000000Z/up.sql', `PRAGMA foreign_keys = OFF;\n${INDEX}`); }, 'PRAGMA lines are not allowed'],
    ['a pragma flag that is not a boolean', (r) => { validStep(r); write(r, 'steps/20270110T000000Z/step.json', stepJson({ foreign_keys_off: 'yes' })); }, 'foreign_keys_off must be true or false'],
    ['a paired step with no TypeScript half', (r) => { validStep(r); write(r, 'steps/20270110T000000Z/step.json', stepJson({ kind: 'paired' })); write(r, 'steps/20270110T000000Z/README.md', 'x'); write(r, 'steps/20270110T000000Z/fixture/before.sql', ''); }, 'no TypeScript half registered'],
    ['a changes_counts key that is not a §6.6 count', (r) => { validStep(r); write(r, 'steps/20270110T000000Z/step.json', stepJson({ changes_counts: ['tags', 'nonsense'] })); }, 'changes_counts must list keys from'],
    ['baseline_version set with no step', (r) => withoutB(r), 'has no step'],
    ['a first step that leaves the stamp nowhere to write', (r) => { withoutB(r); validStep(r); setVersions(r, { baseline_version: V1 }); }, 'no such column: contract_version'],
    ['baseline_version not the first step', (r) => { validStep(r); setVersions(r, { baseline_version: '2027-01-11T00:00:00Z' }); }, "must be the first step's version"],
    ['schema.sql that is not baseline plus the steps', (r) => { validStep(r); write(r, 'steps/20270110T000000Z/up.sql', 'CREATE INDEX idx_contract_other ON tags(color);\n'); }, 'does not give the shape'],
  ];
  test.each(refusals)('refuses %s', (_name, edit, message) => {
    const r = validate(edit);
    expect(r.code).toBe(1);
    expect(r.err).toContain(message);
  });
});
