// A seeded ledger file of its own for every test, written the way /api/mutate writes it:
// `applyMutation` inside `withWrite`, so what surrounds an action (the rollback, closing
// budget periods, the undo offer, removing receipts) is under test with it. Every ledger
// is audited after each test.

import { afterEach, beforeEach } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _resetServerDbForTests, readState, withDb, withWrite } from './core/server';
import { auditLedger } from './core/entries';
import type { Row, SqlBind } from './core/repo';
import type { MutationOutcome } from './core/locked-entries';
import { applyMutation, type Origin } from './mutate';
import { insertAttachment } from './domain/attachments/queries';
import { newId } from './domain/_shared/ids';

/** Every table by name, its rows as text. */
export type Dump = Record<string, string[]>;

export function ledgerFile() {
  let dir = '';
  const before = process.env.FINCH_DB_DIR;

  const sql = (query: string, bind: SqlBind = []): Promise<Row[]> => withDb(({ exec }) => exec(query, bind));

  /** One user action, as a request makes it. */
  async function act(action: string, args: Record<string, unknown>, opts: { origin?: Origin } = {}): Promise<MutationOutcome> {
    let outcome: MutationOutcome | undefined;
    await withWrite(async (exec) => { outcome = await applyMutation(exec, action, args, opts); });
    return outcome!;
  }

  /** The error code of an action that has to be refused; 'done' when it wasn't. */
  const refusal = (action: string, args: Record<string, unknown>): Promise<string> =>
    act(action, args).then(() => 'done', (err: { code?: string; message?: string }) => err.code ?? `no code: ${err.message}`);

  /** Everything the ledger file holds, rowids too: the strictest "the same" there is.
   *  Left out are what moves with every write by design (`db_metadata`) and the search
   *  index's own bookkeeping; its texts are in. */
  async function dump(): Promise<Dump> {
    return withDb(async ({ exec }) => {
      const out: Dump = {};
      const tables = await exec(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'entries_fts%' AND name <> 'db_metadata' ORDER BY name",
      );
      for (const { name } of tables) {
        const rows = await exec(`SELECT rowid AS _rowid, * FROM "${String(name)}" ORDER BY rowid`);
        out[String(name)] = rows.map((r) => JSON.stringify(r));
      }
      out.entries_fts = (await exec('SELECT id, description, notes FROM entries_fts ORDER BY id')).map((r) => JSON.stringify(r));
      return out;
    });
  }

  async function open(): Promise<void> {
    process.env.FINCH_DB_DIR = dir;
    _resetServerDbForTests();
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-ledger-'));
    await open();
  });

  afterEach(async () => {
    try {
      const problems = await withDb(({ exec }) => auditLedger(exec, undefined, { checkBalances: true }));
      if (problems.length > 0) throw new Error(`the audit found ${JSON.stringify(problems.slice(0, 5))}`);
    } finally {
      _resetServerDbForTests();
      if (before === undefined) delete process.env.FINCH_DB_DIR;
      else process.env.FINCH_DB_DIR = before;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  /** A receipt of an entry: its file on disk and its row, as the upload route leaves
   *  them. Gives the file's path. */
  async function receipt(entryId: string, name: string): Promise<string> {
    const relPath = `attachments/${entryId}/${name}`;
    const file = path.join(dir, ...relPath.split('/'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `receipt ${name}`);
    await withWrite(async (exec) => {
      const [entry] = await exec('SELECT ledger_id FROM entries WHERE id = ?', [entryId]);
      await insertAttachment(exec, {
        id: `att-${name}`, ledgerId: String(entry.ledger_id), transactionId: entryId, kind: 'image', relPath,
        mimeType: 'image/jpeg', byteSize: 1, sha256: 'x', originalFilename: name,
      });
    });
    return file;
  }

  return {
    get dir() { return dir; },
    act,
    refusal,
    sql,
    dump,
    receipt,
    state: readState,
    /** Stop the server and start it again on the same file. */
    restart: open,
    balance: async (id: string) => Number((await sql('SELECT current_balance AS b FROM accounts WHERE id = ?', [id]))[0].b),
    /** An expense of the personal ledger, booked under an id of the caller's. */
    async add(over: Record<string, unknown> = {}): Promise<string> {
      const id = newId('e');
      await act('addTransaction', { ...EXPENSE, id, ...over });
      return id;
    },
  };
}

/** 30 dollars on checking in one category, long after the seed's last transaction. */
export const EXPENSE = {
  ledgerId: 'personal', accountId: 'chk', amount: -30, merchant: 'Corner Market', categoryId: 'food', date: '2026-07-10', time: '09:30',
} as const;

/** What changed between two dumps, as readable lines. */
export function changed(a: Dump, b: Dump): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap((table) => {
    const [x, y] = [new Set(a[table]), new Set(b[table])];
    return [
      ...(a[table] ?? []).filter((r) => !y.has(r)).map((r) => `- ${table} ${r}`),
      ...(b[table] ?? []).filter((r) => !x.has(r)).map((r) => `+ ${table} ${r}`),
    ];
  });
}
