import { expect, test } from 'bun:test';
import { freshDb } from './test-utils';
import { migrate } from './schema';

const versionOf = async (exec: Awaited<ReturnType<typeof freshDb>>['exec']) =>
  String((await exec('SELECT schema_version FROM db_metadata WHERE id = 1'))[0].schema_version);

test('a migration that fails half-way is rolled back, and the file stays at the last complete version', async () => {
  const { exec } = await freshDb();
  await migrate(exec, { fresh: true }); // writes the metadata row
  // A ledger from before the contract: the frozen list runs only on those.
  await exec(
    "UPDATE db_metadata SET schema_version = '2000-01-01T00:00:00Z', contract_version = NULL, min_reader_version = NULL WHERE id = 1",
  );
  const err = await migrate(exec, { fresh: false }, {
    '2000-01-02T00:00:00Z': ['CREATE TABLE step_one (id TEXT)'],
    '2000-01-03T00:00:00Z': ['CREATE TABLE step_two (id TEXT NOT NULL)', 'INSERT INTO step_two (id) VALUES (NULL)'],
  }).then(() => null, (e) => e);
  expect(err).toBeTruthy();
  const tables = (await exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'step_%'")).map((r) => String(r.name));
  // Step one landed and is recorded; step two's first statement was rolled back with it.
  expect(tables).toEqual(['step_one']);
  expect(await versionOf(exec)).toBe('2000-01-02T00:00:00Z');
});

test('a table rebuild runs with foreign keys off, so dropping the old table cascades nothing', async () => {
  const { exec } = await freshDb();
  await migrate(exec, { fresh: true }); // writes the metadata row
  // A ledger from before the contract: the frozen list runs only on those.
  await exec(
    "UPDATE db_metadata SET schema_version = '2000-01-01T00:00:00Z', contract_version = NULL, min_reader_version = NULL WHERE id = 1",
  );
  await exec('CREATE TABLE parent_t (id TEXT PRIMARY KEY)');
  await exec('CREATE TABLE child_t (id TEXT, parent_id TEXT REFERENCES parent_t(id) ON DELETE CASCADE)');
  await exec("INSERT INTO parent_t VALUES ('p1')");
  await exec("INSERT INTO child_t VALUES ('c1', 'p1')");
  await migrate(exec, { fresh: false }, {
    '2000-01-02T00:00:00Z': [
      'PRAGMA foreign_keys = OFF',
      'CREATE TABLE parent_t_new (id TEXT PRIMARY KEY, note TEXT)',
      'INSERT INTO parent_t_new (id) SELECT id FROM parent_t',
      'DROP TABLE parent_t',
      'ALTER TABLE parent_t_new RENAME TO parent_t',
      'PRAGMA foreign_keys = ON',
    ],
  });
  expect((await exec('SELECT id FROM child_t')).length).toBe(1);
  expect(Number((await exec('PRAGMA foreign_keys'))[0].foreign_keys)).toBe(1);
});

test('a migration that swaps one foreign-key violation for another is refused', async () => {
  const { exec } = await freshDb();
  await migrate(exec, { fresh: true });
  await exec(
    "UPDATE db_metadata SET schema_version = '2000-01-01T00:00:00Z', contract_version = NULL, min_reader_version = NULL WHERE id = 1",
  );
  await exec('CREATE TABLE parent_t (id TEXT PRIMARY KEY)');
  await exec('CREATE TABLE child_t (id TEXT, parent_id TEXT REFERENCES parent_t(id))');
  await exec("INSERT INTO parent_t VALUES ('p1')");
  await exec("INSERT INTO child_t VALUES ('c1', 'p1')");
  // A violation that predates the migration: c2 points at a missing parent.
  await exec('PRAGMA foreign_keys = OFF');
  await exec("INSERT INTO child_t VALUES ('c2', 'ghost')");
  await exec('PRAGMA foreign_keys = ON');
  const err = await migrate(exec, { fresh: false }, {
    '2000-01-02T00:00:00Z': [
      'PRAGMA foreign_keys = OFF',
      // Fix the old violation and introduce a new one: the count stays 1.
      "DELETE FROM child_t WHERE id = 'c2'",
      "UPDATE child_t SET parent_id = 'ghost' WHERE id = 'c1'",
      'PRAGMA foreign_keys = ON',
    ],
  }).then(() => null, (e) => e);
  expect(err).toBeTruthy();
  expect(String((err as Error).message)).toMatch(/foreign key/i);
  // Rolled back: the old state is intact.
  expect((await exec("SELECT parent_id FROM child_t WHERE id = 'c1'"))[0].parent_id).toBe('p1');
  expect((await exec("SELECT id FROM child_t WHERE id = 'c2'")).length).toBe(1);
  expect(await versionOf(exec)).toBe('2000-01-01T00:00:00Z');
});

test('a migration that only repairs an old foreign-key violation still commits', async () => {
  const { exec } = await freshDb();
  await migrate(exec, { fresh: true });
  await exec(
    "UPDATE db_metadata SET schema_version = '2000-01-01T00:00:00Z', contract_version = NULL, min_reader_version = NULL WHERE id = 1",
  );
  await exec('CREATE TABLE parent_t (id TEXT PRIMARY KEY)');
  await exec('CREATE TABLE child_t (id TEXT, parent_id TEXT REFERENCES parent_t(id))');
  await exec("INSERT INTO parent_t VALUES ('p1')");
  await exec("INSERT INTO child_t VALUES ('c1', 'p1')");
  await exec('PRAGMA foreign_keys = OFF');
  await exec("INSERT INTO child_t VALUES ('c2', 'ghost')");
  await exec('PRAGMA foreign_keys = ON');
  await migrate(exec, { fresh: false }, {
    '2000-01-02T00:00:00Z': [
      'PRAGMA foreign_keys = OFF',
      "DELETE FROM child_t WHERE id = 'c2'",
      'PRAGMA foreign_keys = ON',
    ],
  });
  expect((await exec('SELECT id FROM child_t')).map((r) => String(r.id))).toEqual(['c1']);
  expect(await versionOf(exec)).not.toBe('2000-01-01T00:00:00Z');
});

test('FK comparison tells WITHOUT ROWID violations apart by their FK values', async () => {
  const { exec } = await freshDb();
  await migrate(exec, { fresh: true });
  await exec(
    "UPDATE db_metadata SET schema_version = '2000-01-01T00:00:00Z', contract_version = NULL, min_reader_version = NULL WHERE id = 1",
  );
  await exec('CREATE TABLE parent_w (id TEXT PRIMARY KEY) WITHOUT ROWID');
  await exec('CREATE TABLE child_w (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES parent_w(id)) WITHOUT ROWID');
  await exec("INSERT INTO parent_w VALUES ('p1')");
  await exec('PRAGMA foreign_keys = OFF');
  await exec("INSERT INTO child_w VALUES ('c1', 'ghost1')");
  await exec('PRAGMA foreign_keys = ON');
  const err = await migrate(exec, { fresh: false }, {
    '2000-01-02T00:00:00Z': [
      'PRAGMA foreign_keys = OFF',
      // rowid is NULL before and after, and the violation count stays 1;
      // only the offending FK value changes.
      "UPDATE child_w SET parent_id = 'ghost2' WHERE id = 'c1'",
      'PRAGMA foreign_keys = ON',
    ],
  }).then(() => null, (e) => e);
  expect(err).toBeTruthy();
  expect(String((err as Error).message)).toMatch(/foreign key/i);
  // Rolled back.
  expect((await exec("SELECT parent_id FROM child_w WHERE id = 'c1'"))[0].parent_id).toBe('ghost1');
});
