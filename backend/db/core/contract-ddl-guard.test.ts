// The web creates a new ledger from the contract's DDL, the same text FinchCore
// uses (plans/2026-12-15-contract-and-versions-design.md §4.4, §11 item 5: "the
// web builds from the contract"). Before the baseline upgrade the web kept its
// own SCHEMA under an allowlist; that copy is gone, so this guard now holds the
// web's fresh ledger to the contract exactly, and keeps the drift cases that
// prove the fingerprint sees what a column's pragma rows don't.
import { describe, expect, test } from 'bun:test';
import { SCHEMA } from './schema';
import { CONTRACT_SCHEMA_DDL, SCHEMA_VERSION } from './contract.generated';
import { fingerprintLines, fingerprintOfDdl, fingerprintSha256, fingerprint } from './contract-shape';
import { shapeAt } from './contract';
import { openDb, applyPragmaBootstrap } from './driver';
import { upgradeLedger } from './upgrade';

const decode = (line: string) =>
  line
    .split(' ')
    .map((f) => (/^S[0-9a-f]*$/.test(f) ? JSON.stringify(Buffer.from(f.slice(1), 'hex').toString('utf8')) : f))
    .join(' ');

describe("a new web ledger is the contract's", () => {
  test("the web's SCHEMA is contract/schema.sql, byte for byte", () => {
    expect(SCHEMA).toBe(CONTRACT_SCHEMA_DDL);
  });

  test('a new ledger the web makes has shapeAt(SCHEMA_VERSION), and is stamped at it', async () => {
    const db = await openDb(':memory:');
    try {
      applyPragmaBootstrap(db);
      await upgradeLedger(db, { fresh: true });
      expect(fingerprintSha256(fingerprint(db))).toBe(fingerprintSha256(await shapeAt(SCHEMA_VERSION)));
      const [row] = db.prepare('SELECT schema_version, contract_version, min_reader_version FROM db_metadata').all();
      expect(row).toMatchObject({ schema_version: SCHEMA_VERSION, contract_version: SCHEMA_VERSION });
    } finally {
      db.close();
    }
  });

  // What a column's pragma rows don't show (review round 1 of #913): each drift is one
  // edit of the DDL that must surface as exactly these lines.
  const drifts: [string, string, string, string[]][] = [
    ['a dropped COLLATE', '  name              TEXT NOT NULL COLLATE NOCASE,\n', '  name              TEXT NOT NULL,\n',
      ['web: C "counterparties" "name" "TEXT" I1 N I0 I0 "BINARY"', 'contract: C "counterparties" "name" "TEXT" I1 N I0 I0 "NOCASE"']],
    ['an inline UNIQUE (an automatic index)', '  tagline       TEXT,\n', '  tagline       TEXT UNIQUE,\n',
      ['web: A "ledgers" "u" I1 I0 I1 "tagline" "BINARY" I0']],
    ['a column made generated (hidden)', '  tagline       TEXT,\n', '  tagline       TEXT GENERATED ALWAYS AS (name) VIRTUAL,\n',
      ['web: C "ledgers" "tagline" "TEXT" I0 N I0 I2 "BINARY"', 'contract: C "ledgers" "tagline" "TEXT" I0 N I0 I0 "BINARY"']],
    ['a foreign key made DEFERRABLE', "CREATE TABLE IF NOT EXISTS tags (\n  id         TEXT PRIMARY KEY,\n  ledger_id  TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,",
      "CREATE TABLE IF NOT EXISTS tags (\n  id         TEXT PRIMARY KEY,\n  ledger_id  TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,",
      ['web: F "tags" "ledger_id" "ledgers" "id" "NO ACTION" "CASCADE" "NONE" I1', 'contract: F "tags" "ledger_id" "ledgers" "id" "NO ACTION" "CASCADE" "NONE" I0']],
  ];
  test.each(drifts)('the guard catches %s', async (_name, from, to, want) => {
    const drifted = SCHEMA.replace(from, to);
    expect(drifted).not.toBe(SCHEMA);
    const web = new Set(fingerprintLines(await fingerprintOfDdl(drifted)));
    const contract = new Set(fingerprintLines(await fingerprintOfDdl(CONTRACT_SCHEMA_DDL)));
    const got = [
      ...[...web].filter((l) => !contract.has(l)).map((l) => 'web: ' + decode(l)),
      ...[...contract].filter((l) => !web.has(l)).map((l) => 'contract: ' + decode(l)),
    ];
    expect(got.sort()).toEqual([...want].sort());
  });

  test('the guard catches any other drift', async () => {
    const drifted = SCHEMA.replace('  tagline       TEXT,\n', '  tagline       TEXT NOT NULL DEFAULT \'\',\n');
    expect(drifted).not.toBe(SCHEMA);
    const web = new Set(fingerprintLines(await fingerprintOfDdl(drifted)));
    const contract = new Set(fingerprintLines(await fingerprintOfDdl(CONTRACT_SCHEMA_DDL)));
    expect([...web].filter((l) => !contract.has(l)).map(decode)).toEqual([
      'C "ledgers" "tagline" "TEXT" I1 "\'\'" I0 I0 "BINARY"',
    ]);
  });
});
