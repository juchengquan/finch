// The overwrite warning's model (plans/2026-12-15-contract-and-versions-design.md
// §7.1, §7.4): the verdict, and how a timeline is counted, ended and renewed.
// The examples are contract/fixtures/overwrite-examples.json, which FinchCore's
// TimelineTests run with its own code: both must give the same verdicts.
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDb, execFor, allOnce, type SqliteDriver } from './driver';
import type { Exec } from './repo';
import {
  SENTINEL,
  endTimeline,
  noteUserChange,
  readTimeline,
  startImportedTimeline,
  verdict,
  vecOf,
  type Verdict,
} from './timeline';
import { step as timelineStep } from '../contract-steps/20261217T000000Z';

const EXAMPLES = path.join(import.meta.dir, '../../../../contract/fixtures/overwrite-examples.json');

type Op =
  | { op: 'new' | 'existing'; file: string }
  | { op: 'edit'; file: string; n: number }
  | { op: 'export'; file: string; pack: string }
  | { op: 'legacyPack'; pack: string }
  | { op: 'import'; pack: string; file: string; expect: 'ok' | 'warn' | number }
  | { op: 'visit'; file: string }
  | { op: 'lineageEntries'; file: string; n: number }
  | { op: 'repeat'; times: number; ops: Op[] };

const META_DDL = `CREATE TABLE db_metadata (id INTEGER PRIMARY KEY CHECK (id = 1), app_name TEXT NOT NULL)`;
const TIMELINE_COLUMNS = `
  ALTER TABLE db_metadata ADD COLUMN instance_id TEXT NOT NULL DEFAULT '';
  ALTER TABLE db_metadata ADD COLUMN change_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE db_metadata ADD COLUMN lineage TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE db_metadata ADD COLUMN history_unknown INTEGER NOT NULL DEFAULT 0;`;

/** A ledger's db_metadata row, in memory. */
async function file(kind: 'new' | 'existing' | 'bare'): Promise<SqliteDriver> {
  const db = await openDb(':memory:');
  db.exec(META_DDL);
  db.exec(`INSERT INTO db_metadata (id, app_name) VALUES (1, 'finch')`);
  if (kind === 'new') {
    db.exec(TIMELINE_COLUMNS);
    db.prepare('UPDATE db_metadata SET instance_id = ?').run(randomUUID());
  } else if (kind === 'existing') {
    // The step itself, as it runs on a ledger from before it.
    await timelineStep(execFor(db), { now: '2027-01-01T00:00:00Z', instanceId: randomUUID(), db, contract: null });
  }
  return db;
}

/** A copy of a file's row: an export (the pack's database is the live file's clone). */
async function copyOf(src: SqliteDriver): Promise<SqliteDriver> {
  const db = await file('new');
  const row = allOnce(src, 'SELECT instance_id, change_count, lineage, history_unknown FROM db_metadata')[0];
  db.prepare('UPDATE db_metadata SET instance_id = ?, change_count = ?, lineage = ?, history_unknown = ?').run(
    row.instance_id as string, row.change_count as number, row.lineage as string, row.history_unknown as number,
  );
  return db;
}

const label = (v: Verdict) => (v.kind === 'ok' ? 'ok' : v.count === null ? 'warn' : v.count);

async function runScript(ops: Op[], files: Map<string, SqliteDriver>, packs: Map<string, SqliteDriver>, verdicts: unknown[]): Promise<void> {
  const ex = (name: string): Exec => execFor(files.get(name)!);
  for (const o of ops) {
    switch (o.op) {
      case 'new':
      case 'existing':
        files.set(o.file, await file(o.op));
        break;
      case 'edit':
        for (let i = 0; i < o.n; i++) await noteUserChange(ex(o.file));
        break;
      case 'export':
        packs.set(o.pack, await copyOf(files.get(o.file)!));
        break;
      case 'legacyPack':
        packs.set(o.pack, await file('existing'));
        break;
      case 'import': {
        const pack = packs.get(o.pack)!;
        const live = await readTimeline(ex(o.file));
        const packVec = vecOf(await readTimeline(execFor(pack)));
        const v = verdict(live, packVec);
        verdicts.push(label(v));
        expect(label(v)).toEqual(o.expect);
        // Confirmed: the staged copy gets a new timeline holding the pack's, and goes live.
        const staged = await copyOf(pack);
        await startImportedTimeline(execFor(staged), randomUUID(), packVec);
        files.set(o.file, staged);
        break;
      }
      case 'visit':
        await endTimeline(ex(o.file), randomUUID());
        break;
      case 'lineageEntries': {
        const t = await readTimeline(ex(o.file));
        expect(t === 'unreadable' || t === null ? -1 : Object.keys(t.lineage).length).toBe(o.n);
        break;
      }
      case 'repeat':
        for (let i = 0; i < o.times; i++) await runScript(o.ops, files, packs, verdicts);
        break;
    }
  }
}

describe('the examples (§7.4), shared with FinchCore', () => {
  const { examples } = JSON.parse(fs.readFileSync(EXAMPLES, 'utf8')) as { examples: { name: string; ops: Op[] }[] };
  test.each(examples.map((e) => [e.name, e] as const))('%s', async (_name, e) => {
    await runScript(e.ops, new Map(), new Map(), []);
  });

  test('400 round trips with an edit on each side give no verdict but OK', async () => {
    const e = examples.find((x) => x.name === '400 round trips')!;
    const verdicts: unknown[] = [];
    await runScript(e.ops, new Map(), new Map(), verdicts);
    expect(verdicts.length).toBe(800);
    expect(verdicts.filter((v) => v !== 'ok')).toEqual([]);
  });
});

describe('the verdict (§7.4)', () => {
  const t = (over: Partial<{ instanceId: string; changeCount: number; lineage: Record<string, number>; historyUnknown: boolean }> = {}) => ({
    instanceId: 'live',
    changeCount: 0,
    lineage: {},
    historyUnknown: false,
    ...over,
  });

  test('rule 1: a ledger that was never opened (refused or held) is OK, since a copy of it is kept', () => {
    expect(verdict('unopened', {})).toEqual({ kind: 'ok' });
  });
  test('rule 2: a ledger from before the timeline step warns, without a count', () => {
    expect(verdict(t({ historyUnknown: true }), { live: 99 })).toEqual({ kind: 'warn', count: null });
  });
  test('rule 4: nothing on the ledger is OK', () => {
    expect(verdict(t(), {})).toEqual({ kind: 'ok' });
  });
  test('rule 5: an ended timeline the pack does not fully hold warns, without a count', () => {
    expect(verdict(t({ lineage: { p1: SENTINEL } }), { p1: 5 })).toEqual({ kind: 'warn', count: null });
    expect(verdict(t({ lineage: { p1: SENTINEL } }), { p1: SENTINEL })).toEqual({ kind: 'ok' });
  });
  test('rules 6–7: the count is what the pack lacks, summed over timelines', () => {
    expect(verdict(t({ changeCount: 3, lineage: { a: 2, b: 5 } }), { a: 1, b: 9 })).toEqual({ kind: 'warn', count: 4 });
  });
  test('a lineage that cannot be read on the ledger warns, without a count', () => {
    expect(verdict('unreadable', {})).toEqual({ kind: 'warn', count: null });
  });
});

describe('reading a timeline', () => {
  test('a pack from before the timeline step holds nothing it can vouch for', async () => {
    const db = await file('bare');
    expect(await readTimeline(execFor(db))).toBeNull();
    expect(vecOf(null)).toEqual({});
  });
  test('vec is the lineage plus this timeline when its count is not 0', async () => {
    const db = await file('new');
    const exec = execFor(db);
    const id = (await readTimeline(exec) as { instanceId: string }).instanceId;
    expect(vecOf(await readTimeline(exec))).toEqual({});
    await noteUserChange(exec);
    expect(vecOf(await readTimeline(exec))).toEqual({ [id]: 1 });
  });
  test('a lineage that is not an object of whole counts is unreadable', async () => {
    for (const bad of ['nope', '[]', '{"a":-1}', '{"a":1.5}', '{"a":"1"}', `{"a":${2 ** 53 + 2}}`]) {
      const db = await file('new');
      db.prepare('UPDATE db_metadata SET lineage = ?').run(bad);
      expect(await readTimeline(execFor(db))).toBe('unreadable');
    }
  });
});

describe('a ledger without the columns', () => {
  test('counts nothing and renews nothing, without failing the write', async () => {
    const db = await file('bare');
    const exec = execFor(db);
    await noteUserChange(exec);
    await startImportedTimeline(exec, 'x', { a: 1 });
    await endTimeline(exec, 'y');
    expect(await readTimeline(exec)).toBeNull();
  });
});

describe('ending and renewing a timeline', () => {
  test('ending (§2.6.2 step 0) records the old timeline at the sentinel and starts a new one at 0', async () => {
    const db = await file('new');
    const exec = execFor(db);
    await noteUserChange(exec);
    const before = (await readTimeline(exec)) as { instanceId: string };
    await endTimeline(exec, 'next');
    const after = await readTimeline(exec);
    expect(after).toEqual({ instanceId: 'next', changeCount: 0, lineage: { [before.instanceId]: SENTINEL }, historyUnknown: false });
    expect(allOnce(db, 'SELECT lineage FROM db_metadata')[0]).toEqual({ lineage: `{"${before.instanceId}":9007199254740992}` });
  });

  test('an ended timeline stays at the sentinel when it was already there (no lowering)', async () => {
    const db = await file('new');
    const exec = execFor(db);
    await endTimeline(exec, 'second');
    await startImportedTimeline(exec, 'third', { second: SENTINEL, first: 4 });
    await endTimeline(exec, 'fourth');
    expect(((await readTimeline(exec)) as { lineage: Record<string, number> }).lineage).toEqual({ first: 4, second: SENTINEL, third: SENTINEL });
  });

  test('an import gives the staged copy a new timeline holding the pack\'s, with no history to warn about', async () => {
    const db = await file('existing');
    const exec = execFor(db);
    await startImportedTimeline(exec, 'fresh-id', { b: 2, a: 1 });
    expect(await readTimeline(exec)).toEqual({ instanceId: 'fresh-id', changeCount: 0, lineage: { a: 1, b: 2 }, historyUnknown: false });
    expect(allOnce(db, 'SELECT lineage FROM db_metadata')[0]).toEqual({ lineage: '{"a":1,"b":2}' });
  });
});
