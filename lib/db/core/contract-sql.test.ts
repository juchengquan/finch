import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkClauses, columnCollations, deferredForeignKeyColumns, normaliseSql } from './contract-sql';
import { canonicalJson } from './contract-dump';

const FIXTURES = path.join(import.meta.dir, '../../../../contract/fixtures');
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, f), 'utf8'));

describe('the contract SQL rules (shared vector, contract/fixtures/sql-normalise.json)', () => {
  const { cases } = load('sql-normalise.json') as { cases: { sql: string; normalised: string; checks: string[] }[] };
  test.each(cases.map((c, i) => [i, c] as const))('case %d', (_i, c) => {
    expect(normaliseSql(c.sql)).toBe(c.normalised);
    expect(checkClauses(c.sql)).toEqual(c.checks);
  });
});

describe('canonical JSON (shared vector, contract/fixtures/canonical-json.json)', () => {
  const { cases } = load('canonical-json.json') as { cases: { input: unknown; output: string }[] };
  test.each(cases.map((c, i) => [i, c] as const))('case %d', (_i, c) => {
    expect(canonicalJson(c.input)).toBe(c.output);
  });

  test('refuses a number that is not an integer', () => {
    expect(() => canonicalJson({ x: 0.5 })).toThrow();
  });

  test('holds the lineage sentinel 2^53, and refuses anything above it', () => {
    expect(canonicalJson({ x: 2 ** 53 })).toBe('{"x":9007199254740992}');
    expect(() => canonicalJson({ x: 2 ** 53 + 2 })).toThrow();
  });
});

describe('column collations and deferred foreign keys (shared vector, contract/fixtures/sql-columns.json)', () => {
  const { cases } = load('sql-columns.json') as { cases: { sql: string; collations: Record<string, string>; deferred: string[] }[] };
  test.each(cases.map((c, i) => [i, c] as const))('case %d', (_i, c) => {
    expect(Object.fromEntries(columnCollations(c.sql))).toEqual(c.collations);
    expect([...deferredForeignKeyColumns(c.sql)].sort()).toEqual([...c.deferred].sort());
  });
});
