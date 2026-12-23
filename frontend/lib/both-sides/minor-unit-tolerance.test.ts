// The split and reconcile tolerances follow the currency the amounts are in:
// half its smallest unit (ISO 4217 minor units), 0.5 for JPY, 0.005 for USD,
// 0.0005 for BHD (#758). They used to be a flat 0.005 — exact cent equality —
// which demanded sub-yen exactness in a yen ledger and let a dinar split be off
// by several fils. Mirrored in FinchCore's MinorUnitToleranceTests.
import { test, expect } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { freshDb } from '@/backend/db/core/test-utils';
import type { Exec } from '@/backend/db/core/repo';
import { I18nError } from '@/shared/i18n-error';
import { reconcileState } from '@/lib/reconcile';
import type { AccountRow } from '@/shared/types/accounts';

const N = "datetime('now')";

/** One ledger per precision: USD (2), JPY (0), BHD (3), each with two accounts
 *  in its own currency and a food category. `dinar` also holds two USD cards,
 *  for shares that have to be converted. */
async function db(): Promise<Exec> {
  const { exec } = await freshDb();
  const ledgers: [string, string][] = [['usd', 'USD'], ['yen', 'JPY'], ['dinar', 'BHD']];
  for (const [id, ccy] of ledgers) {
    await exec(`INSERT INTO ledgers (id,name,base_currency,is_default,created_at,updated_at) VALUES (?,?,?,?,${N},${N})`,
      [id, id, ccy, id === 'usd' ? 1 : 0]);
    await exec(`INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at) VALUES (?,?,NULL,'Food','expense',0,${N},${N})`,
      [`${id}-food`, id]);
    await exec(`INSERT INTO categories (id,ledger_id,parent_id,name,kind,sort_order,created_at,updated_at) VALUES (?,?,NULL,'Fun','expense',1,${N},${N})`,
      [`${id}-fun`, id]);
    for (const n of [1, 2]) await account(exec, `${id}-${n}`, id, ccy);
  }
  await account(exec, 'dinar-usd1', 'dinar', 'USD');
  await account(exec, 'dinar-usd2', 'dinar', 'USD');
  return exec;
}

async function account(exec: Exec, id: string, ledgerId: string, currency: string) {
  await exec(`INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at)
              VALUES (?,?,?,'cash',?,0,0,1,1,${N},${N})`, [id, ledgerId, id, currency]);
}

/** A one-category purchase, returning its account posting id (what
 *  setTransactionSplits takes). */
async function purchase(exec: Exec, ledgerId: string, amount: number, extra: Record<string, unknown> = {}) {
  await applyMutation(exec, 'addTransaction', {
    ledgerId, accountId: `${ledgerId}-1`, amount, merchant: 'Shop', categoryId: `${ledgerId}-food`,
    date: '2026-05-01', skipRules: true, ...extra,
  });
  const [r] = await exec('SELECT id FROM postings WHERE account_id IS NOT NULL ORDER BY rowid DESC LIMIT 1');
  return String(r.id);
}

const split = (exec: Exec, id: string, ledgerId: string, a: number, b: number) =>
  applyMutation(exec, 'setTransactionSplits', {
    id, splits: [{ categoryId: `${ledgerId}-food`, amount: a }, { categoryId: `${ledgerId}-fun`, amount: b }],
  });

async function errorOf(p: Promise<unknown>): Promise<I18nError | null> {
  try { await p; return null; } catch (e) { return e as I18nError; }
}

// --- setTransactionSplits: two splits, so the tolerance is half a unit × 2 ---

test('yen split: off by 0.4 is within half a yen per split, so it is accepted', async () => {
  const exec = await db();
  const id = await purchase(exec, 'yen', -1000);
  expect(await errorOf(split(exec, id, 'yen', -600, -399.6))).toBeNull();
});

test('yen split: off by 1.1 is past half a yen per split, so it is refused', async () => {
  const exec = await db();
  const id = await purchase(exec, 'yen', -1000);
  expect((await errorOf(split(exec, id, 'yen', -600, -398.9)))?.code).toBe('error.split.sumMismatch');
});

test('dinar split: off by 0.002 (two fils) is refused', async () => {
  const exec = await db();
  const id = await purchase(exec, 'dinar', -10);
  expect((await errorOf(split(exec, id, 'dinar', -6.002, -4)))?.code).toBe('error.split.sumMismatch');
});

test('dinar split: off by 0.0008, inside half a fils per split, is accepted', async () => {
  const exec = await db();
  const id = await purchase(exec, 'dinar', -10);
  expect(await errorOf(split(exec, id, 'dinar', -6.0008, -4))).toBeNull();
});

test('dollar split: unchanged — off by 0.009 passes, off by 0.011 is refused', async () => {
  const exec = await db();
  const id = await purchase(exec, 'usd', -100);
  expect((await errorOf(split(exec, id, 'usd', -60, -40.011)))?.code).toBe('error.split.sumMismatch');
  expect(await errorOf(split(exec, id, 'usd', -60, -40.009))).toBeNull();
});

// --- addTransaction with `accounts`: N shares + the stated total = N + 1 figures ---

const tender = (exec: Exec, ledgerId: string, amount: number, currency: string,
  shares: [string, number][]) =>
  applyMutation(exec, 'addTransaction', {
    ledgerId, amount, currency, merchant: 'Split tender', categoryId: `${ledgerId}-food`,
    date: '2026-05-01', skipRules: true,
    accounts: shares.map(([accountId, a]) => ({ accountId, amount: a })),
  });

test('yen accounts split: off by 0.4 is accepted', async () => {
  const exec = await db();
  expect(await errorOf(tender(exec, 'yen', -1000, 'JPY', [['yen-1', -600], ['yen-2', -400.4]]))).toBeNull();
});

test('yen accounts split: off by 1.6 (past half a yen × 3) is refused, and the message shows whole yen', async () => {
  const exec = await db();
  const e = await errorOf(tender(exec, 'yen', -1000, 'JPY', [['yen-1', -600], ['yen-2', -401.6]]));
  expect(e?.code).toBe('error.split.accountsMismatch');
  expect(e?.params).toEqual({ total: '-1002', amount: '-1000' });
});

test('dinar accounts split: off by 0.002 is refused, and the message shows all three decimals', async () => {
  const exec = await db();
  const e = await errorOf(tender(exec, 'dinar', -10, 'BHD', [['dinar-1', -6.002], ['dinar-2', -4]]));
  expect(e?.code).toBe('error.split.accountsMismatch');
  expect(e?.params).toEqual({ total: '-10.002', amount: '-10.000' });
});

test('dinar accounts split paid in dollars: conversion rounding is still accepted', async () => {
  // Each converted figure is rounded to the fils (#926), so the shares and the
  // stated total can disagree by a fils while both are right: $10.00 → 3.774 BHD
  // and $19.01 → 7.174 BHD make 10.948, but $29.01 → 10.947. Each figure is at
  // most half a fils out, so half a fils per figure accepts it.
  const exec = await db();
  await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: 'BHD', rate: 2.65 });
  const e = await errorOf(tender(exec, 'dinar', -29.01, 'USD', [['dinar-usd1', -10], ['dinar-usd2', -19.01]]));
  expect(e).toBeNull();
});

test('dinar accounts split with a dollar total: the converted total is held to the fils', async () => {
  // Both shares are dinar (not converted); only the stated $29.01 is, and it
  // converts to 10.947 BHD (#926; it used to round to 10.95, and a converted
  // figure kept a half-cent allowance, #758's decision 1). Shares of 10.945 are
  // two fils off, past half a fils × 3, and refused; shares of 10.947 pass.
  const exec = await db();
  await applyMutation(exec, 'setExchangeRate', { date: '2026-04-01', currency: 'BHD', rate: 2.65 });
  const e = await errorOf(tender(exec, 'dinar', -29.01, 'USD', [['dinar-1', -3.77], ['dinar-2', -7.175]]));
  expect(e?.code).toBe('error.split.accountsMismatch');
  expect(e?.params).toEqual({ total: '-10.945', amount: '-10.947' });
  expect(await errorOf(tender(exec, 'dinar', -29.01, 'USD', [['dinar-1', -3.772], ['dinar-2', -7.175]]))).toBeNull();
});

test('yen accounts split: a message figure on a half yen rounds away from zero', async () => {
  // 1.5 off is exactly half a yen × 3, so it is refused; the -998.5 total
  // prints as -999 on both engines (half away from zero, the engine's rule),
  // not -998 (round-half-even).
  const exec = await db();
  const e = await errorOf(tender(exec, 'yen', -1000, 'JPY', [['yen-1', -600], ['yen-2', -398.5]]));
  expect(e?.code).toBe('error.split.accountsMismatch');
  expect(e?.params).toEqual({ total: '-999', amount: '-1000' });
});

test('dollar accounts split: unchanged — the message keeps two decimals', async () => {
  const exec = await db();
  const e = await errorOf(tender(exec, 'usd', -100, 'USD', [['usd-1', -60], ['usd-2', -30]]));
  expect(e?.code).toBe('error.split.accountsMismatch');
  expect(e?.params).toEqual({ total: '-90.00', amount: '-100.00' });
  expect(await errorOf(tender(exec, 'usd', -100, 'USD', [['usd-1', -60], ['usd-2', -40.01]]))).toBeNull();
});

// --- reconcileAccount: the adjustment is in the account's currency ---

const adjustments = async (exec: Exec, accountId: string) => Number((await exec(
  "SELECT COUNT(*) AS n FROM postings p JOIN entries e ON e.id = p.entry_id WHERE p.account_id = ? AND e.kind = 'adjustment'",
  [accountId]))[0].n);

const reconcile = (exec: Exec, accountId: string, statementBalance: number) =>
  applyMutation(exec, 'reconcileAccount', { accountId, statementBalance, statementDate: '2026-05-31', postAdjustment: true });

test('yen reconcile: a gap under half a yen posts no adjustment', async () => {
  const exec = await db();
  await purchase(exec, 'yen', -1000.3, { cleared: true });
  await reconcile(exec, 'yen-1', -1000);
  expect(await adjustments(exec, 'yen-1')).toBe(0);
});

test('yen reconcile: a gap of a yen or more still posts one', async () => {
  const exec = await db();
  await purchase(exec, 'yen', -1000, { cleared: true });
  await reconcile(exec, 'yen-1', -1001);
  expect(await adjustments(exec, 'yen-1')).toBe(1);
});

test('dollar reconcile: unchanged — a one-cent gap posts an adjustment', async () => {
  const exec = await db();
  await purchase(exec, 'usd', -10, { cleared: true });
  await reconcile(exec, 'usd-1', -10.01);
  expect(await adjustments(exec, 'usd-1')).toBe(1);
});

// --- reconcileState: "balanced" agrees with the adjustment threshold ---

const acct = (currency: string): AccountRow => ({
  id: 'a', ledgerId: 'l', name: 'A', type: 'cash', currency, balance: 0, openingBalance: -1000.3,
  openingBalanceBase: -1000.3, groupId: null, groupName: null, includeInNetWorth: 1, isActive: true,
  color: null, sortOrder: 0, lastReconciledAt: null, lastReconciledBalance: null, archivedAt: null,
});

test('reconcileState: a yen account 0.3 off its statement is balanced; a dollar one is not', () => {
  expect(reconcileState(acct('JPY'), [], -1000).balanced).toBe(true);
  expect(reconcileState(acct('USD'), [], -1000).balanced).toBe(false);
  expect(reconcileState(acct('USD'), [], -1000.3).balanced).toBe(true);
});
