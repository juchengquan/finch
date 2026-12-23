// Confirming a transfer between two ledgers (#1044). It is stored as two linked
// halves; confirming either one, through any confirming action, confirms both,
// so money never leaves one ledger without arriving in the other. The native
// half is FinchCore's ConfirmInterledgerTests.

import { describe, expect, test } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { seededDb } from '@/backend/db/core/test-utils';
import { auditLedger } from '@/backend/db/core/entries';
import type { Exec } from '@/backend/db/core/repo';

interface Half {
  entryId: string;
  /** The account-leg posting: the id the app sends. */
  id: string;
  status: string;
  confirmedAt: string | null;
  description: string;
  counterpartyId: string | null;
}
type Side = 'out' | 'in';

const SENT = 100; // USD, out of personal's chk
const RECEIVED = 134.1; // SGD, into family's f-dbs

/** A pending transfer from `personal` (USD) to `family` (SGD). */
async function pendingPair(exec: Exec, extra: Record<string, unknown> = {}): Promise<Record<Side, Half>> {
  await applyMutation(exec, 'createInterledgerTransfer', {
    fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: SENT, toAmount: RECEIVED,
    date: '2026-05-20', time: '10:00', status: 'pending', ...extra,
  });
  const [last] = await exec(
    'SELECT interledger_link_id AS link FROM entries WHERE interledger_link_id IS NOT NULL ORDER BY rowid DESC LIMIT 1',
  );
  return pairOf(exec, String(last.link));
}

async function pairOf(exec: Exec, link: string): Promise<Record<Side, Half>> {
  const rows = await exec(
    `SELECT e.id AS "entryId", p.id, p.amount, e.status, e.confirmed_at AS "confirmedAt", e.description,
            e.counterparty_id AS "counterpartyId"
       FROM entries e JOIN postings p ON p.entry_id = e.id AND p.account_id IS NOT NULL
      WHERE e.interledger_link_id = ?`,
    [link],
  );
  const side = (out: boolean) => rows.find((r) => Number(r.amount) < 0 === out) as unknown as Half;
  return { out: side(true), in: side(false) };
}
const linkOf = async (exec: Exec, half: Half) =>
  String((await exec('SELECT interledger_link_id AS link FROM entries WHERE id = ?', [half.entryId]))[0].link);
const reread = async (exec: Exec, pair: Record<Side, Half>) => pairOf(exec, await linkOf(exec, pair.out));

const statusOf = async (exec: Exec, entryId: string) =>
  String((await exec('SELECT status FROM entries WHERE id = ?', [entryId]))[0].status);
const balance = async (exec: Exec, id: string) =>
  Number((await exec('SELECT current_balance AS b FROM accounts WHERE id = ?', [id]))[0].b);
const balances = async (exec: Exec) => ({ chk: await balance(exec, 'chk'), dbs: await balance(exec, 'f-dbs') });

async function expectAuditClean(exec: Exec) {
  for (const ledger of ['personal', 'family']) {
    expect(await auditLedger(exec, ledger, { checkBalances: true })).toEqual([]);
  }
}

/** Both halves confirmed, and each account moved by exactly its own amount. */
async function expectBothMoved(exec: Exec, pair: Record<Side, Half>, before: { chk: number; dbs: number }) {
  const now = await reread(exec, pair);
  expect([now.out.status, now.in.status]).toEqual(['confirmed', 'confirmed']);
  expect(now.out.confirmedAt).toBeTruthy();
  expect(now.in.confirmedAt).toBeTruthy();
  const after = await balances(exec);
  expect(after.chk).toBeCloseTo(before.chk - SENT, 6);
  expect(after.dbs).toBeCloseTo(before.dbs + RECEIVED, 6);
  await expectAuditClean(exec);
}

const LEDGER: Record<Side, string> = { out: 'personal', in: 'family' };
const OTHER: Record<Side, Side> = { out: 'in', in: 'out' };

const ACTIONS: [string, (exec: Exec, pair: Record<Side, Half>, side: Side) => Promise<unknown>][] = [
  ['confirmTransaction', (exec, pair, side) => applyMutation(exec, 'confirmTransaction', { id: pair[side].id })],
  ['confirmTransaction by entry id', (exec, pair, side) =>
    applyMutation(exec, 'confirmTransaction', { id: pair[side].entryId })],
  ['confirmPendingWithMerchant', (exec, pair, side) =>
    applyMutation(exec, 'confirmPendingWithMerchant', { id: pair[side].id })],
  ['confirmAllPending', (exec, _pair, side) =>
    applyMutation(exec, 'confirmAllPending', { ledgerId: LEDGER[side] })],
  ['confirmAllPending with dueAsOf', (exec, _pair, side) =>
    applyMutation(exec, 'confirmAllPending', { ledgerId: LEDGER[side], dueAsOf: '2026-05-20' })],
];

for (const [name, confirm] of ACTIONS) {
  describe(name, () => {
    for (const side of ['out', 'in'] as const) {
      test(`from the ${side === 'out' ? 'sending' : 'receiving'} side confirms both halves`, async () => {
        const { exec } = await seededDb();
        await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' }); // the seed's own pending rows
        const before = await balances(exec);
        const pair = await pendingPair(exec);
        expect(await balances(exec)).toEqual(before);

        await confirm(exec, pair, side);

        await expectBothMoved(exec, pair, before);
      });

      test(`from the ${side === 'out' ? 'sending' : 'receiving'} side, a half already confirmed is left as it was`, async () => {
        const { exec } = await seededDb();
        await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });
        const before = await balances(exec);
        const pair = await pendingPair(exec);
        // What confirming one half used to leave behind.
        const other = pair[OTHER[side]];
        await exec("UPDATE entries SET status = 'confirmed', confirmed_at = '2026-05-21T00:00:00.000Z' WHERE id = ?", [other.entryId]);
        await exec('UPDATE accounts SET current_balance = current_balance + ? WHERE id = ?',
          side === 'out' ? [RECEIVED, 'f-dbs'] : [-SENT, 'chk']);

        await confirm(exec, pair, side);

        await expectBothMoved(exec, pair, before);
        expect((await reread(exec, pair))[OTHER[side]].confirmedAt).toBe('2026-05-21T00:00:00.000Z');
      });

      test(`from the ${side === 'out' ? 'sending' : 'receiving'} side, a missing other half is no error`, async () => {
        const { exec } = await seededDb();
        await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });
        const before = await balances(exec);
        const pair = await pendingPair(exec);
        await exec('DELETE FROM entries WHERE id = ?', [pair[OTHER[side]].entryId]);

        await confirm(exec, pair, side);

        expect(await statusOf(exec, pair[side].entryId)).toBe('confirmed');
        const after = await balances(exec);
        expect(after.chk).toBeCloseTo(before.chk - (side === 'out' ? SENT : 0), 6);
        expect(after.dbs).toBeCloseTo(before.dbs + (side === 'in' ? RECEIVED : 0), 6);
        await expectAuditClean(exec);
      });
    }
  });
}

test('an account whose currency is not its ledger base moves by its own amount', async () => {
  const { exec } = await seededDb();
  await exec(
    `INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
     VALUES ('f-jpy','family','Yen card','cash','JPY',0,90,1,1,datetime('now'),datetime('now'))`,
  );
  const chk = await balance(exec, 'chk');
  const pair = await pendingPair(exec, { toAccountId: 'f-jpy', toAmount: 15000 });

  await applyMutation(exec, 'confirmTransaction', { id: pair.out.id });

  expect(await balance(exec, 'chk')).toBeCloseTo(chk - SENT, 6);
  expect(await balance(exec, 'f-jpy')).toBe(15000);
  await expectAuditClean(exec);
});

describe('confirming a half that is already confirmed', () => {
  test('still confirms the other half when that one is pending', async () => {
    const { exec } = await seededDb();
    const before = await balances(exec);
    const pair = await pendingPair(exec);
    await exec("UPDATE entries SET status = 'confirmed', confirmed_at = '2026-05-21T00:00:00.000Z' WHERE id = ?", [pair.out.entryId]);

    await applyMutation(exec, 'confirmTransaction', { id: pair.out.id });

    await expectBothMoved(exec, pair, before);
    expect((await reread(exec, pair)).out.confirmedAt).toBe('2026-05-21T00:00:00.000Z');
  });

  test('twice changes nothing the second time', async () => {
    const { exec } = await seededDb();
    const before = await balances(exec);
    const pair = await pendingPair(exec);
    await applyMutation(exec, 'confirmTransaction', { id: pair.out.id });
    const first = await reread(exec, pair);

    await applyMutation(exec, 'confirmTransaction', { id: pair.in.id });

    expect(await reread(exec, pair)).toEqual(first);
    await expectBothMoved(exec, pair, before);
  });
});

describe('merchant matching', () => {
  for (const side of ['out', 'in'] as const) {
    test(`from the ${side === 'out' ? 'sending' : 'receiving'} side names only the half it was asked about`, async () => {
      const { exec } = await seededDb();
      const pair = await pendingPair(exec);

      await applyMutation(exec, 'confirmPendingWithMerchant', { id: pair[side].id, counterpartyId: 'cp-05' });

      const now = await reread(exec, pair);
      const [cp] = await exec("SELECT name FROM counterparties WHERE id = 'cp-05'");
      expect(now[side]).toMatchObject({ status: 'confirmed', counterpartyId: 'cp-05', description: String(cp.name) });
      expect(now[OTHER[side]]).toMatchObject({
        status: 'confirmed', counterpartyId: null, description: pair[OTHER[side]].description,
      });
    });
  }

  test('a new merchant is not put on the other half either', async () => {
    const { exec } = await seededDb();
    const pair = await pendingPair(exec);

    await applyMutation(exec, 'confirmPendingWithMerchant', { id: pair.out.id, newCounterpartyName: 'Wise' });

    const now = await reread(exec, pair);
    expect(now.out.description).toBe('Wise');
    expect(now.in).toMatchObject({ status: 'confirmed', counterpartyId: null, description: pair.in.description });
  });
});

describe('confirmAllPending reaches the other ledger only for linked halves', () => {
  /** An ordinary pending row in the ledger nobody asked to confirm. */
  async function theirs(exec: Exec): Promise<string> {
    await applyMutation(exec, 'addTransaction', {
      ledgerId: 'family', accountId: 'f-visa', amount: -10, merchant: 'Theirs', date: '2026-05-20', status: 'pending', skipRules: true,
    });
    return String((await exec("SELECT id FROM entries WHERE description = 'Theirs'"))[0].id);
  }

  test('an ordinary pending row of the other ledger stays pending', async () => {
    const { exec } = await seededDb();
    await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });
    const before = await balances(exec);
    const visa = await balance(exec, 'f-visa');
    const ordinary = await theirs(exec);
    const pair = await pendingPair(exec);

    await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });

    await expectBothMoved(exec, pair, before);
    expect(await statusOf(exec, ordinary)).toBe('pending');
    expect(await balance(exec, 'f-visa')).toBeCloseTo(visa, 6);
  });

  test('with dueAsOf, a pair dated later stays pending on both sides', async () => {
    const { exec } = await seededDb();
    await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });
    const before = await balances(exec);
    const later = await pendingPair(exec, { date: '2026-06-20' });

    await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal', dueAsOf: '2026-05-25' });

    const now = await reread(exec, later);
    expect([now.out.status, now.in.status]).toEqual(['pending', 'pending']);
    expect(await balances(exec)).toEqual(before);
  });

  test('with dueAsOf, the row being confirmed decides, not the other half\'s date', async () => {
    const { exec } = await seededDb();
    await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });
    const before = await balances(exec);
    // Halves carry one date; two can only differ in a file written elsewhere.
    const pair = await pendingPair(exec);
    await exec("UPDATE entries SET date = '2026-06-20' WHERE id = ?", [pair.in.entryId]);

    await applyMutation(exec, 'confirmAllPending', { ledgerId: 'family', dueAsOf: '2026-05-25' });
    const still = await reread(exec, pair);
    expect([still.out.status, still.in.status]).toEqual(['pending', 'pending']);

    await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal', dueAsOf: '2026-05-25' });
    await expectBothMoved(exec, pair, before);
  });

  test('a half already confirmed here does not pull in its pending other half', async () => {
    const { exec } = await seededDb();
    await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });
    const pair = await pendingPair(exec);
    await exec("UPDATE entries SET status = 'confirmed' WHERE id = ?", [pair.out.entryId]);

    await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });

    expect(await statusOf(exec, pair.in.entryId)).toBe('pending');
  });
});

// No app writes a link like these; a damaged or hand-made file could. Pinned as
// both engines behave today: everything pending that carries the link confirms.
describe('links no app writes', () => {
  const pending = async (exec: Exec, ledgerId: string, accountId: string, merchant: string, date: string) => {
    await applyMutation(exec, 'addTransaction', {
      ledgerId, accountId, amount: -10, merchant, date, status: 'pending', skipRules: true,
    });
    return String((await exec('SELECT id FROM entries WHERE description = ?', [merchant]))[0].id);
  };

  for (const [name, confirm] of ACTIONS) {
    test(`shared by more than two entries: ${name} confirms them all`, async () => {
      for (const side of ['out', 'in'] as const) {
        const { exec } = await seededDb();
        await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });
        const before = await balances(exec);
        const visa = await balance(exec, 'f-visa');
        const pair = await pendingPair(exec);
        const third = await pending(exec, 'family', 'f-visa', 'Third', '2026-06-20');
        const link = await linkOf(exec, pair.out);
        await exec('UPDATE entries SET interledger_link_id = ? WHERE id = ?', [link, third]);

        await confirm(exec, pair, side);

        const rows = await exec('SELECT status FROM entries WHERE interledger_link_id = ?', [link]);
        expect(rows.map((r) => r.status)).toEqual(['confirmed', 'confirmed', 'confirmed']);
        const after = await balances(exec);
        expect(after.chk).toBeCloseTo(before.chk - SENT, 6);
        expect(after.dbs).toBeCloseTo(before.dbs + RECEIVED, 6);
        expect(await balance(exec, 'f-visa')).toBeCloseTo(visa - 10, 6);
        await expectAuditClean(exec);
      }
    });
  }

  for (const [action, args] of [
    ['confirmTransaction', null],
    ['confirmPendingWithMerchant', null],
    ['confirmAllPending', { ledgerId: 'personal', dueAsOf: '2026-05-20' }],
  ] as const) {
    test(`inside a single ledger: ${action} confirms both, and no unlinked row`, async () => {
      const { exec } = await seededDb();
      await applyMutation(exec, 'confirmAllPending', { ledgerId: 'personal' });
      const [chk, sav] = [await balance(exec, 'chk'), await balance(exec, 'sav')];
      const one = await pending(exec, 'personal', 'chk', 'One', '2026-05-20');
      const two = await pending(exec, 'personal', 'sav', 'Two', '2026-06-20');
      const unlinked = await pending(exec, 'personal', 'sav', 'Unlinked', '2026-06-20');
      await exec("UPDATE entries SET interledger_link_id = 'same' WHERE id IN (?, ?)", [one, two]);

      await applyMutation(exec, action, args ?? { id: one });

      expect([await statusOf(exec, one), await statusOf(exec, two), await statusOf(exec, unlinked)])
        .toEqual(['confirmed', 'confirmed', 'pending']);
      expect(await balance(exec, 'chk')).toBeCloseTo(chk - 10, 6);
      expect(await balance(exec, 'sav')).toBeCloseTo(sav - 10, 6);
      await expectAuditClean(exec);
    });
  }
});

test('an ordinary transfer confirms its own two legs and nothing else', async () => {
  const { exec } = await seededDb();
  const [chk, sav, dbs] = [await balance(exec, 'chk'), await balance(exec, 'sav'), await balance(exec, 'f-dbs')];
  const pair = await pendingPair(exec);
  await applyMutation(exec, 'createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 40, date: '2026-05-20' });
  const [xfer] = await exec("SELECT id FROM entries WHERE kind = 'transfer' ORDER BY rowid DESC LIMIT 1");
  await applyMutation(exec, 'updateTransaction', { id: String(xfer.id), patch: { status: 'pending' } });
  expect(await balance(exec, 'sav')).toBeCloseTo(sav, 6);

  await applyMutation(exec, 'confirmTransaction', { id: String(xfer.id) });

  expect(await balance(exec, 'chk')).toBeCloseTo(chk - 40, 6);
  expect(await balance(exec, 'sav')).toBeCloseTo(sav + 40, 6);
  expect(await balance(exec, 'f-dbs')).toBeCloseTo(dbs, 6);
  const now = await reread(exec, pair);
  expect([now.out.status, now.in.status]).toEqual(['pending', 'pending']);
  await expectAuditClean(exec);
});
