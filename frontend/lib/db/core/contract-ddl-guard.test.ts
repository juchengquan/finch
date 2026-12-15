// The web keeps its own canonical SCHEMA until the baseline upgrade, when it
// starts building from the contract (plans/2026-12-15-contract-and-versions-design.md
// §4.1, §11 item 3). Until then this guard holds the two to the same shape:
// a fresh web file and a fresh contract file may differ ONLY by what iOS has
// and the web doesn't write yet. Any other drift in schema.ts or
// entries-schema.ts fails here.
import { describe, expect, test } from 'bun:test';
import { SCHEMA } from './schema';
import { CONTRACT_SCHEMA_DDL } from './contract.generated';
import { fingerprintLines, fingerprintOfDdl } from './contract-shape';
import { hexUtf8 } from './contract-sql';

/** What the contract has that the web's SCHEMA doesn't, and nothing else. */
const ALLOWLIST = [
  { kind: 'column', table: 'entries', column: 'group_id' },
  { kind: 'column', table: 'entries', column: 'interledger_link_id' },
  { kind: 'column', table: 'scheduled_templates', column: 'start_time' },
  { kind: 'check', table: 'entries', column: 'kind' },
  { kind: 'check', table: 'categories', column: 'system' },
] as const;

type Allowed = (typeof ALLOWLIST)[number];

const S = (s: string) => 'S' + hexUtf8(s);

/** Whether one differing fingerprint line is the allowed difference `a`. */
function covers(a: Allowed, line: string): boolean {
  if (a.kind === 'column') return line.startsWith(`C ${S(a.table)} ${S(a.column)} `);
  // A CHECK on that column: the widened list on one side, the narrow one on the other.
  return line.startsWith(`K ${S(a.table)} ${S(`CHECK(${a.column} IN(`)}`);
}

async function difference(): Promise<{ webOnly: string[]; contractOnly: string[] }> {
  const web = new Set(fingerprintLines(await fingerprintOfDdl(SCHEMA)));
  const contract = new Set(fingerprintLines(await fingerprintOfDdl(CONTRACT_SCHEMA_DDL)));
  return {
    webOnly: [...web].filter((l) => !contract.has(l)),
    contractOnly: [...contract].filter((l) => !web.has(l)),
  };
}

function unexplained(lines: string[]): string[] {
  return lines.filter((l) => !ALLOWLIST.some((a) => covers(a, l)));
}

const decode = (line: string) =>
  line
    .split(' ')
    .map((f) => (/^S[0-9a-f]*$/.test(f) ? JSON.stringify(Buffer.from(f.slice(1), 'hex').toString('utf8')) : f))
    .join(' ');

describe("the web's SCHEMA against contract/schema.sql", () => {
  test('differs only by the three iOS-only columns and the two widened CHECKs', async () => {
    const { webOnly, contractOnly } = await difference();
    expect(unexplained(webOnly).map(decode)).toEqual([]);
    expect(unexplained(contractOnly).map(decode)).toEqual([]);
  });

  test('every allowlisted difference is still a difference (the list holds nothing stale)', async () => {
    const { webOnly, contractOnly } = await difference();
    for (const a of ALLOWLIST) {
      expect(`${a.table}.${a.column}: ${contractOnly.some((l) => covers(a, l))}`).toBe(`${a.table}.${a.column}: true`);
      if (a.kind === 'check') {
        expect(`${a.table}.${a.column} (web): ${webOnly.some((l) => covers(a, l))}`).toBe(`${a.table}.${a.column} (web): true`);
      }
    }
  });

  // What a column's pragma rows don't show (review round 1 of #913): each drift is one
  // edit of the web's SCHEMA that must surface as exactly these unexplained lines.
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
      ...unexplained([...web].filter((l) => !contract.has(l))).map((l) => 'web: ' + decode(l)),
      ...unexplained([...contract].filter((l) => !web.has(l))).map((l) => 'contract: ' + decode(l)),
    ];
    expect(got.sort()).toEqual([...want].sort());
  });

  test('the guard catches drift outside the allowlist', async () => {
    const drifted = SCHEMA.replace('  tagline       TEXT,\n', '  tagline       TEXT NOT NULL DEFAULT \'\',\n');
    expect(drifted).not.toBe(SCHEMA);
    const web = new Set(fingerprintLines(await fingerprintOfDdl(drifted)));
    const contract = new Set(fingerprintLines(await fingerprintOfDdl(CONTRACT_SCHEMA_DDL)));
    expect(unexplained([...web].filter((l) => !contract.has(l))).map(decode)).toEqual([
      'C "ledgers" "tagline" "TEXT" I1 "\'\'" I0 I0 "BINARY"',
    ]);
  });
});
