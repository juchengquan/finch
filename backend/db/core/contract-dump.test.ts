// The §5.3 dump format (plans/2026-12-15-contract-and-versions-design.md): the
// cells that broke a JSON or host-number dump, what is and isn't dumped, and
// the re-derive. The byte-for-byte cross-engine check is the shared vector
// (contract/fixtures/dump-vector.*, contract-eras.test.ts and FinchCore's
// ContractDumpTests).
import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { openDb, allOnce } from './driver';
import { contractDump, rederive, REDERIVE_SQL } from './contract-dump';
import { balanceDigitsSql } from '@/shared/currency';
import { dumpVector } from './contract-eras';
import { hexUtf8 } from './contract-sql';
import { CONTRACT_SCHEMA_DDL } from './contract.generated';

const S = (s: string) => 'S' + hexUtf8(s);

describe('the contract dump', () => {
  test('pins every storage class in the host, not in SQL', async () => {
    const dump = await dumpVector();
    const lines = dump.split('\n');
    // 2^53 + 1 and INT64_MIN, read losslessly.
    expect(lines).toContain(`R I-9223372036854775808 ${S('a0')} ${S('r')} N`);
    expect(lines).toContain(`R I9007199254740993 ${S('a1')} ${S('attachments/2026/a.jpg')} B00ff10`);
    // REALs as IEEE-754 bits: 0.1 + 0.2, 0.1, 1e300. A stored -0.0 reads back as
    // +0.0 (SQLite keeps an integral REAL as an integer in the record), on both engines.
    expect(lines).toContain(`R ${S('XTA')} ${S('1999-01-01')} F3fd3333333333334 N`);
    expect(lines).toContain(`R ${S('XTS')} ${S('1999-01-01')} F3fb999999999999a ${S('v')}`);
    expect(lines).toContain(`R ${S('XTS')} ${S('1999-01-02')} F0000000000000000 ${S('neg-zero')}`);
    expect(lines).toContain(`R ${S('XTS')} ${S('1999-01-03')} F7e37e43c8800759c ${S('large')}`);
    // Non-ASCII text as its UTF-8 bytes; '/' as itself.
    expect(lines).toContain(`R ${S('#fff')} ${S('t0')} ${S('l1')} ${S('plain')}`);
    expect(lines).toContain(`R N ${S('t1')} ${S('l1')} ${S('Café 東京')}`);
  });

  test('dumps only the shared data: listed db_metadata columns, FTS through its table, no grdb_migrations', async () => {
    const dump = await dumpVector();
    expect(dump).toContain(`T db_metadata\nR N N ${S('2026-10-19T00:00:00Z')}\n`);
    expect(dump).not.toContain(hexUtf8('not dumped'));
    expect(dump).toContain(`T entries_fts\nR ${S('Café')} ${S('e1')} ${S('attachments/2026/a.jpg')}\nR ${S('Lunch')} ${S('e2')} ${S('')}\n`);
    expect(dump).not.toContain('grdb_migrations');
    expect(dump).toContain('A entries\n'); // a dumped table the file doesn't have
    expect(dump).toMatch(/\nFP T S[0-9a-f]+\n/);
  });

  test('orders rows by primary key and columns by name, whatever order they were written in', async () => {
    const dump = await dumpVector();
    const ledgers = dump.split('T ledgers\n')[1].split('\n').slice(0, 2);
    expect(ledgers).toEqual([`R ${S('SGD')} ${S('l1')} ${S('Main')}`, `R ${S('EUR')} ${S('l2')} ${S('Travel ✈')}`]);
  });

  test('re-derive recomputes balances, the full-text index and pending_kind, with today from now', async () => {
    const db = await openDb(':memory:');
    try {
      db.exec(CONTRACT_SCHEMA_DDL);
      db.exec(`
        INSERT INTO ledgers (id, name, created_at, updated_at) VALUES ('l', 'L', 'c', 'u');
        INSERT INTO accounts (id, ledger_id, name, type, current_balance, created_at, updated_at) VALUES ('a', 'l', 'A', 'cash', 999, 'c', 'u');
        INSERT INTO categories (id, ledger_id, name, kind, created_at, updated_at) VALUES ('c', 'l', 'C', 'expense', 'c', 'u');
        INSERT INTO entries (id, ledger_id, date, kind, status, created_at, updated_at, description) VALUES
          ('e1', 'l', '2026-01-01', 'expense', 'confirmed', 'c', 'u', 'one'),
          ('e2', 'l', '2026-12-31', 'expense', 'pending', 'c', 'u', 'two'),
          ('e3', 'l', '2027-02-01', 'expense', 'pending', 'c', 'u', 'three');
        INSERT INTO postings (id, entry_id, account_id, amount, currency, amount_base, exchange_rate) VALUES ('p1', 'e1', 'a', -10.5, 'SGD', -10.5, 1);
        INSERT INTO postings (id, entry_id, category_id, amount, currency, amount_base, exchange_rate) VALUES ('p2', 'e1', 'c', 10.5, 'SGD', 10.5, 1);
        UPDATE entries SET pending_kind = NULL;
        UPDATE entries SET pending_kind = 'due' WHERE id = 'e1';
        DELETE FROM entries_fts;
      `);
      await rederive(db, '2027-01-01T00:00:00Z');
      expect(allOnce(db, 'SELECT current_balance AS b FROM accounts')).toEqual([{ b: -10.5 }]);
      expect(allOnce(db, 'SELECT id, pending_kind AS k FROM entries ORDER BY id')).toEqual([
        { id: 'e1', k: null },
        { id: 'e2', k: 'due' },
        { id: 'e3', k: 'upcoming' },
      ]);
      expect(allOnce(db, 'SELECT id FROM entries_fts ORDER BY id').map((r) => r.id)).toEqual(['e1', 'e2', 'e3']);
      const once = contractDump(db);
      await rederive(db, '2027-01-01T00:00:00Z');
      expect(contractDump(db)).toBe(once);
    } finally {
      db.close();
    }
  });
});

test('the re-derive keeps each balance to the digits the cache does (#926)', () => {
  // Written out in REDERIVE_SQL (FinchCore compares the committed fixture); this
  // pins the text to the minor-units table.
  expect(REDERIVE_SQL[0]).toContain(`, 0), ${balanceDigitsSql('accounts.currency')})`);
});

test('the committed re-derive fixture is REDERIVE_SQL', async () => {
  // ContractDumpTests (FinchCore) compares contract/fixtures/rederive-sql.json to
  // its own re-derive SQL; finch-ios has no web source to read it from.
  const file = path.join(import.meta.dir, '..', '..', '..', '..', 'contract/fixtures/rederive-sql.json');
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(REDERIVE_SQL);
});
