// Rows only iOS writes, staged into a web DB the way iOS writes them. Used by
// the tests and by scripts/export-fixtures.ts; nothing in the app calls it.
//
// Two shapes (see locked-entries.ts):
//   - a transfer between two ledgers: one entry per ledger, `kind = 'interledger'`,
//     one account leg against that ledger's interledger equity category, the two
//     tied by `interledger_link_id`;
//   - a purchase split across cards (a grid purchase): one ordinary entry per
//     card, tied by `group_id`.
// Web-made files don't have the two columns, and the web's CHECKs don't admit
// `'interledger'` (entries.kind, categories.system), so the columns are added
// and the CHECKs relaxed just while staging, as iOS's widened schema allows.

import type { Exec } from './repo';
import { postSimple, recomputeAccountFromPostings, ensureSystemCategories } from './entries';

/** Add iOS's `entries.group_id` and `entries.interledger_link_id`, if missing. */
export async function addIosColumns(exec: Exec): Promise<void> {
  const cols = new Set((await exec('PRAGMA table_info(entries)', [])).map((c) => String(c.name)));
  if (!cols.has('group_id')) await exec('ALTER TABLE entries ADD COLUMN group_id TEXT');
  if (!cols.has('interledger_link_id')) await exec('ALTER TABLE entries ADD COLUMN interledger_link_id TEXT');
}

/** Run `fn` with SQLite's CHECK constraints off, restoring them after. */
async function withoutChecks(exec: Exec, fn: () => Promise<void>): Promise<void> {
  await exec('PRAGMA ignore_check_constraints = ON');
  try {
    await fn();
  } finally {
    await exec('PRAGMA ignore_check_constraints = OFF');
  }
}

/** The ledger's interledger equity category, as iOS creates it
 *  (`Entries.ensureInterledgerCategory`). */
export async function stageInterledgerCategory(exec: Exec, ledgerId: string, id: string): Promise<void> {
  await withoutChecks(exec, async () => {
    await exec(
      `INSERT INTO categories (id,ledger_id,parent_id,name,kind,icon,color,sort_order,system,created_at,updated_at)
       VALUES (?,?,NULL,'Between ledgers','equity',NULL,NULL,9003,'interledger',datetime('now'),datetime('now'))`,
      [id, ledgerId],
    );
  });
}

export interface StagedLeg {
  accountId?: string;
  categoryId?: string;
  /** Signed, in the ledger's base (every staged account is in its ledger's base). */
  amount: number;
}

export interface InterledgerHalf {
  id: string;
  ledgerId: string;
  date: string;
  time?: string | null;
  description: string;
  linkId: string | null;
  /** The account leg and the equity leg, in that order. Pass other legs to
   *  stage a malformed half (the audit fixture does). */
  legs: StagedLeg[];
}

/** One half of a cross-ledger transfer, sealed, with its account's balance
 *  recomputed. Its legs must balance: the seal trigger checks. */
export async function stageInterledgerHalf(exec: Exec, h: InterledgerHalf): Promise<void> {
  const [l] = await exec('SELECT base_currency FROM ledgers WHERE id = ?', [h.ledgerId]);
  const currency = String(l.base_currency);
  await withoutChecks(exec, async () => {
    await exec(
      `INSERT INTO entries (id,ledger_id,date,time,description,kind,status,confirmed_at,sealed,interledger_link_id,created_at,updated_at)
       VALUES (?,?,?,?,?,'interledger','confirmed',datetime('now'),0,?,datetime('now'),datetime('now'))`,
      [h.id, h.ledgerId, h.date, h.time ?? null, h.description, h.linkId],
    );
  });
  for (let i = 0; i < h.legs.length; i++) {
    const leg = h.legs[i];
    await exec(
      `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
       VALUES (?,?,?,?,?,?,?,1,?)`,
      [`${h.id}-p${i}`, h.id, leg.accountId ?? null, leg.categoryId ?? null, leg.amount, currency, leg.amount, i],
    );
  }
  await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [h.id]);
  for (const leg of h.legs) if (leg.accountId) await recomputeAccountFromPostings(exec, leg.accountId);
}

/** Tie entries into one grid purchase, as iOS's saveTransaction does. */
export async function stageGroup(exec: Exec, groupId: string, entryIds: string[]): Promise<void> {
  await exec(
    `UPDATE entries SET group_id = ? WHERE id IN (${entryIds.map(() => '?').join(',')})`,
    [groupId, ...entryIds],
  );
}

/** Interledger halves that break iOS's shape rule (`Audit.swift`), one per
 *  clause, so each clause has a row that only it catches. Ledger `l1` of the
 *  scenario below. Returns the ids, which the audit must flag.
 *
 *  | id               | acct | plain | eqInter | eqOpen+eqAdj | clause      |
 *  |------------------|------|-------|---------|--------------|-------------|
 *  | il-bad-accounts  | 2    | 0     | 1       | 0            | acct != 1   |
 *  | il-bad-plain     | 1    | 1     | 1       | 0            | plain > 0   |
 *  | il-bad-fx        | 1    | 0     | 0       | 0            | eqInter != 1 (the leg is FX) |
 *  | il-bad-two-il    | 1    | 0     | 2       | 0            | eqInter != 1 |
 *  | il-bad-opening   | 1    | 0     | 1       | 1            | eqOpen+eqAdj > 0 |
 *
 *  Each row fails exactly one clause, so dropping any one clause turns the
 *  audit fixture red. */
export async function stageMalformedInterledgerHalves(exec: Exec): Promise<string[]> {
  const sys = await ensureSystemCategories(exec, 'l1');
  const half = (id: string, date: string, legs: StagedLeg[]) => stageInterledgerHalf(exec, {
    id, ledgerId: 'l1', date, time: '10:00', description: 'Travel · Travel Card', linkId: `link-${id}`, legs,
  });
  // A valid interledger leg plus an ordinary category leg (spending inside a
  // transfer).
  await half('il-bad-plain', '2026-05-06', [
    { accountId: 'a1', amount: -5 }, { categoryId: 'c1', amount: 1 }, { categoryId: 'il-cat-l1', amount: 4 },
  ]);
  // A valid interledger leg plus a second account leg.
  await half('il-bad-accounts', '2026-05-07', [
    { accountId: 'a1', amount: -7 }, { accountId: 'a2', amount: 3 }, { categoryId: 'il-cat-l1', amount: 4 },
  ]);
  // The right shape against the wrong equity category (FX, which no other
  // clause counts).
  await half('il-bad-fx', '2026-05-08', [{ accountId: 'a1', amount: -6 }, { categoryId: sys.fx, amount: 6 }]);
  // Two interledger equity legs.
  await half('il-bad-two-il', '2026-05-09', [
    { accountId: 'a1', amount: -8 }, { categoryId: 'il-cat-l1', amount: 4 }, { categoryId: 'il-cat-l1', amount: 4 },
  ]);
  // One interledger equity leg, plus an opening-balance leg.
  await half('il-bad-opening', '2026-05-10', [
    { accountId: 'a1', amount: -9 }, { categoryId: 'il-cat-l1', amount: 4 }, { categoryId: sys.opening, amount: 5 },
  ]);
  return ['il-bad-accounts', 'il-bad-fx', 'il-bad-opening', 'il-bad-plain', 'il-bad-two-il'];
}

/** Ids in the scenario below. */
export const IOS_ROWS = {
  ledgers: { home: 'l1', travel: 'l2' },
  link: 'link-1',
  group: 'grp-1',
  halves: { out: 'il-out', in: 'il-in' },
  grid: ['g-a', 'g-b'],
  plain: 'e-plain',
} as const;

/** A small ledger pair holding one of each iOS-only shape, beside an ordinary
 *  web row. Expects the schema applied and nothing else.
 *
 *  - `l1` Home (SGD): a1 Checking, a2 Card; categories c1 Food, c2 Transport
 *  - `l2` Travel (USD): b1 Travel Card
 *  - `e-plain`: Coffee, a1 −25 (Food), 2026-05-01
 *  - `il-out` (l1, a1 −100) / `il-in` (l2, b1 +74): one transfer, 2026-05-02
 *  - `g-a` (a1 −30 Food) / `g-b` (a2 −20 Transport): one grid purchase, 2026-05-04
 *
 *  Every row has its own date and time, so the projection's and the CSV's
 *  ORDER BY never ties: SQLite is free to order ties differently, and the
 *  two engines run different SQLite builds. */
export async function stageIosRowsScenario(exec: Exec): Promise<void> {
  const stamp = "datetime('now')";
  for (const [id, name, base] of [['l1', 'Home', 'SGD'], ['l2', 'Travel', 'USD']]) {
    await exec(
      `INSERT INTO ledgers (id,name,base_currency,is_default,created_at,updated_at) VALUES (?,?,?,?,${stamp},${stamp})`,
      [id, name, base, id === 'l1' ? 1 : 0],
    );
  }
  for (const [id, ledgerId, name, currency] of [
    ['a1', 'l1', 'Checking', 'SGD'], ['a2', 'l1', 'Card', 'SGD'], ['b1', 'l2', 'Travel Card', 'USD'],
  ]) {
    await exec(
      `INSERT INTO accounts (id,ledger_id,group_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
       VALUES (?,?,NULL,?,'cash',?,0,0,1,1,${stamp},${stamp})`,
      [id, ledgerId, name, currency],
    );
  }
  for (const [id, name] of [['c1', 'Food'], ['c2', 'Transport']]) {
    await exec(
      `INSERT INTO categories (id,ledger_id,parent_id,name,kind,icon,color,sort_order,system,created_at,updated_at)
       VALUES (?,'l1',NULL,?,'expense',NULL,NULL,0,NULL,${stamp},${stamp})`,
      [id, name],
    );
  }
  await addIosColumns(exec);
  await stageInterledgerCategory(exec, 'l1', 'il-cat-l1');
  await stageInterledgerCategory(exec, 'l2', 'il-cat-l2');

  await postSimple(exec, {
    id: IOS_ROWS.plain, ledgerId: 'l1', accountId: 'a1', amount: -25, date: '2026-05-01', time: '08:00',
    description: 'Coffee', categoryId: 'c1', skipRules: true,
  });
  // iOS stamps the same date and time on both halves; the minute apart is only
  // for the ORDER BY (see above).
  await stageInterledgerHalf(exec, {
    id: IOS_ROWS.halves.out, ledgerId: 'l1', date: '2026-05-02', time: '09:00',
    description: 'Travel · Travel Card', linkId: IOS_ROWS.link,
    legs: [{ accountId: 'a1', amount: -100 }, { categoryId: 'il-cat-l1', amount: 100 }],
  });
  await stageInterledgerHalf(exec, {
    id: IOS_ROWS.halves.in, ledgerId: 'l2', date: '2026-05-02', time: '09:01',
    description: 'Home · Checking', linkId: IOS_ROWS.link,
    legs: [{ accountId: 'b1', amount: 74 }, { categoryId: 'il-cat-l2', amount: -74 }],
  });
  await postSimple(exec, {
    id: 'g-a', ledgerId: 'l1', accountId: 'a1', amount: -30, date: '2026-05-04', time: '12:00',
    description: 'Market', categoryId: 'c1', skipRules: true,
  });
  await postSimple(exec, {
    id: 'g-b', ledgerId: 'l1', accountId: 'a2', amount: -20, date: '2026-05-04', time: '12:01',
    description: 'Market', categoryId: 'c2', skipRules: true,
  });
  await stageGroup(exec, IOS_ROWS.group, [...IOS_ROWS.grid]);
}
