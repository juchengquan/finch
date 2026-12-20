// Cross-ledger transfers written by the web (#951): two complete entries, one
// per ledger, each balanced against its own ledger's interledger equity
// category and tied by one interledger_link_id. The native half of the same
// semantics is FinchCore's Store/Domain/Interledger.swift.

import { test, expect, describe } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyMutation } from '@/lib/db/mutate';
import { seededDb } from '@/lib/db/core/test-utils';
import { auditLedger, postEntry } from '@/lib/db/core/entries';
import { isEntryLocked } from '@/lib/db/core/locked-entries';
import { applySchema } from '@/lib/db/core/schema';
import { seedDatabase } from '@/lib/db/core/seed';
import { openDb, execFor, runOnce } from '@/lib/db/core/driver';
import { buildPack, parsePack, extractPack } from '@/lib/db/core/pack';
import type { Exec } from '@/lib/db/core/repo';

interface HalfRow {
  id: string;
  ledger_id: string;
  link: string | null;
  date: string;
  time: string | null;
  notes: string | null;
  pid: string;
  account_id: string | null;
  category_id: string | null;
  amount: number;
  amount_base: number;
  currency: string;
}

/** Every posting of every interledger half, half by half. */
async function halves(exec: Exec): Promise<HalfRow[]> {
  const rows = await exec(
    `SELECT e.id, e.ledger_id, e.interledger_link_id AS link, e.date, e.time, e.notes,
            p.id AS pid, p.account_id, p.category_id, p.amount, p.amount_base, p.currency
       FROM entries e JOIN postings p ON p.entry_id = e.id
      WHERE e.kind = 'interledger'
      ORDER BY e.id, p.sort_order`,
  );
  return rows as unknown as HalfRow[];
}

/** One entry's rows, and the interledger equity leg among them. */
const byEntry = (rows: HalfRow[]) => {
  const m = new Map<string, HalfRow[]>();
  for (const r of rows) m.set(r.id, [...(m.get(r.id) ?? []), r]);
  return m;
};

/** Only the account legs (the equity legs mirror them and would win a sign
 *  search). */
const accountLegs = (rows: HalfRow[]) => rows.filter((r) => r.account_id != null);

async function createPair(exec: Exec, extra: Record<string, unknown> = {}): Promise<void> {
  await applyMutation(exec, 'createInterledgerTransfer', {
    fromAccountId: 'chk',
    toAccountId: 'f-dbs',
    fromAmount: 100,
    date: '2026-05-27',
    time: '10:00',
    ...extra,
  });
}

describe('create', () => {
  test('writes two balanced entries sharing one link id, and the audit passes', async () => {
    const { exec } = await seededDb();
    await createPair(exec);
    const rows = await halves(exec);
    const entries = byEntry(rows);
    expect(entries.size).toBe(2);
    expect(new Set(rows.map((r) => r.link)).size).toBe(1);
    for (const legs of entries.values()) {
      expect(legs.filter((l) => l.account_id != null)).toHaveLength(1);
      expect(legs.filter((l) => l.category_id != null)).toHaveLength(1);
      expect(legs.reduce((s, l) => s + l.amount_base, 0)).toBeCloseTo(0, 6);
    }
    // 100 USD → SGD at the stored 0.7457 SGD-per-USD rate (134.10).
    const out = accountLegs(rows).find((r) => r.amount < 0)!;
    const inc = accountLegs(rows).find((r) => r.amount > 0)!;
    expect([out.ledger_id, out.account_id, out.amount]).toEqual(['personal', 'chk', -100]);
    expect([inc.ledger_id, inc.account_id, inc.amount]).toEqual(['family', 'f-dbs', 134.1]);
    expect(await auditLedger(exec)).toEqual([]);
  });

  test('a given received amount wins over the rate', async () => {
    const { exec } = await seededDb();
    await createPair(exec, { toAmount: 80 });
    expect(accountLegs(await halves(exec)).find((r) => r.amount > 0)!.amount).toBe(80);
    expect(await auditLedger(exec)).toEqual([]);
  });

  test('stamps each half with the partner ledger and account', async () => {
    const { exec } = await seededDb();
    await createPair(exec);
    const rows = await exec(
      "SELECT ledger_id, description FROM entries WHERE kind = 'interledger' ORDER BY ledger_id",
    );
    expect(rows.map((r) => [String(r.ledger_id), String(r.description)])).toEqual([
      ['family', 'Personal · Chase Checking'],
      ['personal', 'Family · DBS Joint'],
    ]);
  });

  test('refuses the same account, and two accounts in one ledger', async () => {
    const { exec } = await seededDb();
    await expect(
      applyMutation(exec, 'createInterledgerTransfer', {
        fromAccountId: 'chk', toAccountId: 'chk', fromAmount: 10, date: '2026-05-27',
      }),
    ).rejects.toMatchObject({ code: 'error.transfer.sameAccount' });
    await expect(
      applyMutation(exec, 'createInterledgerTransfer', {
        fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 10, date: '2026-05-27',
      }),
    ).rejects.toMatchObject({ code: 'error.interledger.sameLedger' });
  });

  test('refuses a zero sent amount and a zero given received amount', async () => {
    const { exec } = await seededDb();
    await expect(
      applyMutation(exec, 'createInterledgerTransfer', {
        fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 0, date: '2026-05-27',
      }),
    ).rejects.toMatchObject({ code: 'error.transfer.amountGt0' });
    await expect(
      applyMutation(exec, 'createInterledgerTransfer', {
        fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 10, toAmount: 0, date: '2026-05-27',
      }),
    ).rejects.toMatchObject({ code: 'error.transfer.receivedGt0' });
  });
});

describe('update', () => {
  test('re-amounts both halves, keeping the entry ids', async () => {
    const { exec } = await seededDb();
    await createPair(exec);
    const before = await halves(exec);
    const out = accountLegs(before).find((r) => r.amount < 0)!;

    await applyMutation(exec, 'updateInterledgerTransfer', {
      id: out.id,
      patch: { fromAmount: 200, toAmount: 150 },
    });

    const after = await halves(exec);
    // Entry ids survive (attachments and selections point at entries); the
    // postings themselves are rebuilt, as the native update does.
    expect([...new Set(after.map((r) => r.id))]).toEqual([...new Set(before.map((r) => r.id))]);
    expect(accountLegs(after).find((r) => r.amount < 0)!.amount).toBe(-200);
    expect(accountLegs(after).find((r) => r.amount > 0)!.amount).toBe(150);
    // Each half still balances, with the equity leg restated from the account leg.
    for (const legs of byEntry(after).values()) {
      expect(legs.reduce((s, l) => s + l.amount_base, 0)).toBeCloseTo(0, 6);
    }
    expect(await auditLedger(exec)).toEqual([]);
  });

  test('addresses the pair by a posting id, and derives the received side from the implied rate', async () => {
    const { exec } = await seededDb();
    await createPair(exec, { toAmount: 150 });
    const inc = accountLegs(await halves(exec)).find((r) => r.amount > 0)!;
    await applyMutation(exec, 'updateInterledgerTransfer', {
      id: inc.pid,
      patch: { fromAmount: 300 },
    });
    const rows = await halves(exec);
    expect(accountLegs(rows).find((r) => r.amount < 0)!.amount).toBe(-300);
    expect(accountLegs(rows).find((r) => r.amount > 0)!.amount).toBe(450); // 150 × 300/100
    expect(await auditLedger(exec)).toEqual([]);
  });

  test('a note-only edit leaves every posting alone', async () => {
    const { exec } = await seededDb();
    await createPair(exec);
    const postings = (rows: HalfRow[]) =>
      rows.map((r) => [r.pid, r.account_id, r.category_id, r.amount, r.amount_base, r.currency]);
    const before = postings(await halves(exec));
    await applyMutation(exec, 'updateInterledgerTransfer', { id: (await halves(exec))[0].id, patch: { note: 'hello' } });
    expect(postings(await halves(exec))).toEqual(before);
    const notes = await exec("SELECT notes FROM entries WHERE kind = 'interledger'");
    expect(notes.map((r) => String(r.notes))).toEqual(['hello', 'hello']);
  });

  test('a date-only edit keeps the legs and their amounts', async () => {
    const { exec } = await seededDb();
    await createPair(exec);
    const before = await halves(exec);
    await applyMutation(exec, 'updateInterledgerTransfer', { id: before[0].id, patch: { date: '2026-06-01' } });
    const after = await halves(exec);
    expect(after.map((r) => [r.id, r.pid, r.amount])).toEqual(before.map((r) => [r.id, r.pid, r.amount]));
    expect(after.every((r) => r.date === '2026-06-01')).toBe(true);
    expect(await auditLedger(exec)).toEqual([]);
  });

  test('a runtime null time/note/date is treated as absent, never stored as "null"', async () => {
    const { exec } = await seededDb();
    await createPair(exec, { time: '10:00', note: 'kept' });
    const before = await halves(exec);
    await applyMutation(exec, 'updateInterledgerTransfer', {
      id: before[0].id,
      patch: { time: null, note: null, date: null },
    });
    const after = await halves(exec);
    expect(after.map((r) => [r.date, r.time, r.notes])).toEqual(before.map((r) => [r.date, r.time, r.notes]));
    expect(after.every((r) => r.time === '10:00' && r.notes === 'kept')).toBe(true);
  });

  test('refuses an id that is not half of a cross-ledger transfer', async () => {
    const { exec } = await seededDb();
    await expect(
      applyMutation(exec, 'updateInterledgerTransfer', { id: 'chk', patch: { fromAmount: 1 } }),
    ).rejects.toMatchObject({ code: 'error.notFound.transaction' });
  });
});

describe('delete', () => {
  test('deleting either half removes both, and the audit passes', async () => {
    const { exec } = await seededDb();
    await createPair(exec);
    const inc = accountLegs(await halves(exec)).find((r) => r.amount > 0)!;
    await applyMutation(exec, 'deleteInterledgerTransfer', { id: inc.pid });
    expect(await halves(exec)).toHaveLength(0);
    expect(await auditLedger(exec)).toEqual([]);
  });

  test('the generic transaction delete takes the pair too', async () => {
    const { exec } = await seededDb();
    await createPair(exec);
    const out = accountLegs(await halves(exec)).find((r) => r.amount < 0)!;
    await applyMutation(exec, 'deleteTransaction', { id: out.pid });
    expect(await halves(exec)).toHaveLength(0);
    expect(await auditLedger(exec)).toEqual([]);
  });
});

describe('the generic editors refuse a half', () => {
  test('updateTransaction points at the pair action and changes nothing', async () => {
    const { exec } = await seededDb();
    await createPair(exec);
    const before = await halves(exec);
    const out = accountLegs(before).find((r) => r.amount < 0)!;
    await expect(
      applyMutation(exec, 'updateTransaction', { id: out.pid, patch: { note: 'one side only' } }),
    ).rejects.toMatchObject({ code: 'error.interledger.editAsPair' });
    expect(await halves(exec)).toEqual(before);
  });

  test('setTransactionSplits refuses too', async () => {
    const { exec } = await seededDb();
    await createPair(exec);
    const out = accountLegs(await halves(exec)).find((r) => r.amount < 0)!;
    await expect(
      applyMutation(exec, 'setTransactionSplits', { id: out.pid, splits: [] }),
    ).rejects.toMatchObject({ code: 'error.interledger.editAsPair' });
  });
});

describe('the lock', () => {
  test('no longer holds a cross-ledger half, still holds a split purchase', async () => {
    const { exec } = await seededDb();
    await createPair(exec);
    const ids = [...new Set((await halves(exec)).map((r) => r.id))];
    for (const id of ids) expect(await isEntryLocked(exec, id)).toBe(false);

    for (const id of ['grp-a', 'grp-b']) {
      await postEntry(exec, {
        id, ledgerId: 'personal', date: '2026-05-21', description: 'Dinner',
        kind: 'expense', legs: [{ accountId: 'chk', amount: -10 }],
        autoBalanceCategoryId: 'food', counterpartyId: null, skipRules: true,
      });
    }
    await exec("UPDATE entries SET group_id = 'grp-1' WHERE id IN ('grp-a','grp-b')");
    expect(await isEntryLocked(exec, 'grp-a')).toBe(true);
  });

  test('a ledger holding a half still refuses deletion and a base change', async () => {
    const { exec } = await seededDb();
    await createPair(exec);
    await expect(applyMutation(exec, 'deleteLedger', { id: 'personal' }))
      .rejects.toMatchObject({ code: 'error.locked.ledgerDelete' });
    await expect(applyMutation(exec, 'changeLedgerBase', { ledgerId: 'family', newBase: 'USD' }))
      .rejects.toMatchObject({ code: 'error.locked.ledgerBase' });
  });
});

// A web round-trip only: the pair survives export and reopen and still audits.
// Native acceptance (FinchCore's import gate) is finch-ios's check, on the same
// shared contract.
test('a .finch pack of a web-created pair reopens in the web engine and audits clean', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'finch-il-'));
  const file = path.join(dir, 'live.sqlite3');
  const snapshot = path.join(dir, 'snapshot.sqlite3');
  const unpacked = path.join(dir, 'unpacked');
  const driver = await openDb(file);
  try {
    const exec = execFor(driver);
    await applySchema(exec);
    await seedDatabase(exec);
    await createPair(exec);

    runOnce(driver, 'VACUUM INTO ?', snapshot);
    const dbBytes = new Uint8Array(await readFile(snapshot));
    const { bytes } = await buildPack({
      dbBytes,
      attachmentFiles: [],
      meta: {
        appVersion: '0.1.0',
        schemaVersion: '2026-06-11T00:00:00Z',
        exportedAt: '2026-06-06T12:00:00.000Z',
        exportedFrom: { device: 'web', device_name: 'finch-web' },
        rowCounts: {},
      },
    });
    await extractPack(await parsePack(bytes), unpacked);

    const reopened = await openDb(path.join(unpacked, 'finch.sqlite3'));
    try {
      expect(await auditLedger(execFor(reopened))).toEqual([]);
      const links = await execFor(reopened)("SELECT DISTINCT interledger_link_id AS l FROM entries WHERE kind = 'interledger'");
      expect(links).toHaveLength(1);
    } finally {
      reopened.close();
    }
  } finally {
    driver.close();
    await rm(dir, { recursive: true, force: true });
  }
});
