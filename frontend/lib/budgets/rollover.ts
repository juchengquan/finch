// Automatic period rollover for budgets. Catches up missed period boundaries
// (rollover=on: leftover → carry_forward; either way: pending_amount → amount)
// and invalidates the rollover cache when a backdated transaction edit could
// have affected an already-rolled period.
//
// See plans/done/BUDGET_CYCLES_PLAN.md for the design.

import type { Exec } from '../db/core/repo';
import { periodOf, prevPeriod, nextPeriod, periodRange, type Frequency } from '@/shared/budgets/period';
import { roundToMinorUnits } from '@/shared/round';
import { minorUnits } from '@/shared/currency';
import { today as todayHere } from '../db/domain/_shared/clock';

interface BudgetRow {
  id: string;
  ledger_id: string;
  type: 'income' | 'expense';
  amount: number;
  carry_forward: number;
  frequency: Frequency;
  start_date: string;
  end_date: string | null;
  is_recurring: number;
  rollover: number;
  rollover_limit: number | null;
  pending_amount: number | null;
  last_rolled_period: string | null;
  account_ids: string[];
  category_ids: string[];
}

async function loadBudgets(exec: Exec, id?: string): Promise<BudgetRow[]> {
  const rows = await exec(
    `SELECT id, ledger_id, kind, amount, carry_forward, frequency, start_date, end_date,
            is_recurring, rollover, rollover_limit, pending_amount, last_rolled_period,
            account_ids, category_ids
       FROM budgets${id === undefined ? '' : ' WHERE id = ?'}`,
    id === undefined ? [] : [id],
  );
  return rows.map((r) => ({
    id: String(r.id),
    ledger_id: String(r.ledger_id),
    type: String(r.kind) as 'income' | 'expense',
    amount: Number(r.amount),
    carry_forward: Number(r.carry_forward ?? 0),
    frequency: String(r.frequency) as Frequency,
    start_date: String(r.start_date),
    end_date: r.end_date == null ? null : String(r.end_date),
    is_recurring: Number(r.is_recurring ?? 1),
    rollover: Number(r.rollover ?? 0),
    rollover_limit: r.rollover_limit == null ? null : Number(r.rollover_limit),
    pending_amount: r.pending_amount == null ? null : Number(r.pending_amount),
    last_rolled_period: r.last_rolled_period == null ? null : String(r.last_rolled_period),
    account_ids: r.account_ids ? (JSON.parse(String(r.account_ids)) as string[]) : [],
    category_ids: r.category_ids ? (JSON.parse(String(r.category_ids)) as string[]) : [],
  }));
}

// A budget on a category also covers its subcategories, as budgetProgress
// counts them (expandDescendants in shared/select.ts). Rollover used to count the
// listed categories only, so 90 spent in a child left a carry-forward of 100.
async function ledgerBase(exec: Exec, ledgerId: string): Promise<string> {
  const [row] = await exec('SELECT base_currency FROM ledgers WHERE id = ?', [ledgerId]);
  return String(row?.base_currency ?? 'USD');
}

const DESCENDANTS_SQL = (n: number) => `WITH RECURSIVE sub(id) AS (
    SELECT id FROM categories WHERE id IN (${Array(n).fill('?').join(',')})
    UNION SELECT c.id FROM categories c JOIN sub ON c.parent_id = sub.id
  ) SELECT id FROM sub`;

/** `ids` plus every category below them. Mirrored in FinchCore
 *  `Budgets.withDescendants`. */
export async function withDescendants(exec: Exec, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  return new Set((await exec(DESCENDANTS_SQL(ids.length), ids)).map((r) => String(r.id)));
}

/** Which category legs a budget counts from `from` to `to`, as a condition on
 *  `postings p` joined to `entries e`, and its values. */
function countedLegs(budget: BudgetRow, from: string, to: string): { where: string; bind: string[] } {
  // Query against plain category legs of expense/refund entries.
  // The transfers-kind gate replaces the legacy transfer_group_id IS NULL check.
  const where: string[] = [
    'e.ledger_id = ?',
    'e.date BETWEEN ? AND ?',
    "e.kind IN ('expense','refund')",
    "e.status = 'confirmed'",
    'p.account_id IS NULL',
    "(p.category_id IS NULL OR (SELECT c.kind FROM categories c WHERE c.id = p.category_id) != 'equity')",
  ];
  const bind = [budget.ledger_id, from, to];
  // category_ids = [] is treated as "matches every category".
  if (budget.category_ids.length) {
    where.push(`p.category_id IN (${DESCENDANTS_SQL(budget.category_ids.length)})`);
    bind.push(...budget.category_ids);
  }
  if (budget.account_ids.length) {
    where.push(`EXISTS (SELECT 1 FROM postings ap WHERE ap.entry_id = e.id AND ap.account_id IN (${budget.account_ids.map(() => '?').join(',')}))`);
    bind.push(...budget.account_ids);
  }
  return { where: where.join(' AND '), bind };
}

/** What a period's confirmed expenses, less refunds, come to under the budget's
 *  category and account filters, as `budgetProgress` (shared/select.ts) counts it: a
 *  budget on some of the accounts that paid for a purchase counts what those
 *  accounts paid, not the whole purchase (#1052). Tag and merchant filters and a
 *  turnover time are not applied here. */
async function spentInRange(
  exec: Exec,
  budget: BudgetRow,
  base: string,
  from: string,
  to: string,
): Promise<number> {
  const { where, bind } = countedLegs(budget, from, to);
  const amountBind: string[] = [];
  let amount = 'p.amount_base';
  if (budget.account_ids.length) {
    const placeholders = budget.account_ids.map(() => '?').join(',');
    // These accounts' part of what the entry's accounts paid: exactly 1 when one
    // account paid, so only a purchase or refund on several is scaled.
    amount = `p.amount_base * (
      SELECT SUM(CASE WHEN ap.account_id IN (${placeholders}) THEN ap.amount_base ELSE 0 END) / SUM(ap.amount_base)
        FROM postings ap WHERE ap.entry_id = e.id AND ap.account_id IS NOT NULL)`;
    amountBind.push(...budget.account_ids);
  }
  // A sum of stored base amounts: rounded to the base currency's digits, never
  // fewer than 2 (older rows were stored to the cent whatever the currency), so a
  // dinar ledger keeps its fils and every other ledger rounds as before (#926).
  const rows = await exec(
    `SELECT COALESCE(ROUND(SUM(${amount}), ?), 0) AS spent
       FROM postings p
       JOIN entries e ON e.id = p.entry_id
      WHERE ${where}`,
    [...amountBind, Math.max(2, minorUnits(base)), ...bind],
  );
  // Posting sign: category leg for an expense is positive (no negation needed).
  return Number(rows[0]?.spent ?? 0);
}

/** Whether `rollBudgetsIfDue` works on this budget: it repeats, has started and has
 *  not ended. Any other keeps the carry-over it has: nothing would work it out again
 *  after a reset (#1053). */
const rolls = (b: Pick<BudgetRow, 'is_recurring' | 'start_date' | 'end_date'>, today: string): boolean =>
  b.is_recurring === 1 && b.start_date <= today && !(b.end_date && b.end_date < today);

/** The latest period of a running budget to have closed by `today`: the marker of one
 *  that is up to date. Null while its first is open, and for a budget that isn't running. */
export function lastClosedPeriod(
  b: Pick<BudgetRow, 'is_recurring' | 'start_date' | 'end_date' | 'frequency'>,
  today: string,
): string | null {
  if (!rolls(b, today)) return null;
  const current = periodOf(today, b.frequency, b.start_date);
  if (current === periodOf(b.start_date, b.frequency, b.start_date)) return null;
  return prevPeriod(current, b.frequency, b.start_date);
}

/** The start date a running budget starts over from: that of the period in progress, so
 *  the closed ones are gone from every later count (#1053). A shortened one (Feb 28 for
 *  a cycle on the 31st) would move the cycle to the 28th for good, so then it is the last
 *  period before it to start on the cycle's own day. Any other budget keeps its own. */
export function restartDate(
  b: Pick<BudgetRow, 'is_recurring' | 'start_date' | 'end_date' | 'frequency'>,
  today: string,
): string {
  if (!rolls(b, today)) return b.start_date;
  const first = periodOf(b.start_date, b.frequency, b.start_date);
  let start = periodOf(today, b.frequency, b.start_date);
  if (b.frequency === 'monthly' || b.frequency === 'quarterly' || b.frequency === 'yearly') {
    while (start.slice(8) !== first.slice(8)) start = prevPeriod(start, b.frequency, b.start_date);
  }
  return start;
}

/** The carry-over once `period` has closed, when `carry` came into it: what is left
 *  of a spending budget that carries over, up to its limit; otherwise `carry`. */
async function carryAfter(exec: Exec, b: BudgetRow, base: string, period: string, carry: number): Promise<number> {
  if (b.rollover !== 1 || b.type !== 'expense') return carry;
  const { from, to } = periodRange(period, b.frequency, b.start_date);
  const leftover = Math.max(0, b.amount + carry - await spentInRange(exec, b, base, from, to));
  // Stored, in the ledger's base currency: to its own precision (#926).
  return roundToMinorUnits(b.rollover_limit == null ? leftover : Math.min(leftover, b.rollover_limit), base);
}

/**
 * Catch up rollover state for every recurring budget that has missed period
 * boundaries. Per missed period:
 *   - rollover=on AND type=expense: spent over the period → leftover → capped →
 *     new carry_forward
 *   - either way: any pending_amount → amount (commits the staged change at
 *     the boundary; matches the plan's §2)
 *   - last_rolled_period advances by one
 *
 * Idempotent: no-op when no budget has missed a boundary. Safe to call on every
 * request. Returns the count of period transitions applied across all budgets.
 *
 * `today` is the reference date (YYYY-MM-DD) used to pick the current period.
 */
export async function rollBudgetsIfDue(exec: Exec, today: string): Promise<{ rolled: number }> {
  const budgets = await loadBudgets(exec);
  let rolled = 0;
  for (const b of budgets) {
    const target = lastClosedPeriod(b, today);
    if (target == null) continue;

    let lastRolled = b.last_rolled_period;
    let base: string | undefined;
    let amount = b.amount;
    let carryForward = b.carry_forward;
    let pendingAmount = b.pending_amount;

    // Walk one period at a time until we've rolled everything that closed
    // before today's period began. `target` is the most-recent already-closed
    // period — anything past it is in-progress.
    while (lastRolled == null || lastRolled < target) {
      const rollFrom = lastRolled == null
        ? periodOf(b.start_date, b.frequency, b.start_date)
        : nextPeriod(lastRolled, b.frequency, b.start_date);
      if (rollFrom > target) break;

      base ??= await ledgerBase(exec, b.ledger_id);
      carryForward = await carryAfter(exec, { ...b, amount }, base, rollFrom, carryForward);
      lastRolled = rollFrom;

      // pending_amount activates as the NEW period (after rollFrom) begins.
      // Run this after computing rollover so the just-closed period used the
      // in-effect amount.
      if (pendingAmount != null) {
        amount = pendingAmount;
        pendingAmount = null;
      }
      rolled++;
    }

    // Only UPDATE when something actually advanced — keeps idempotent calls
    // cheap (no SQL noise on quiet ticks).
    if (lastRolled !== b.last_rolled_period) {
      await exec(
        `UPDATE budgets
           SET amount = ?, carry_forward = ?, pending_amount = ?, last_rolled_period = ?,
               updated_at = datetime('now')
         WHERE id = ?`,
        [amount, carryForward, pendingAmount, lastRolled, b.id],
      );
    }
  }
  return { rolled };
}

/** Work the carry-over out again for the periods already rolled, from the first one.
 *  Neither the marker nor a staged amount moves. */
async function recalculate(exec: Exec, b: BudgetRow, lastRolled: string): Promise<void> {
  const base = await ledgerBase(exec, b.ledger_id);
  let carry = 0;
  let period = periodOf(b.start_date, b.frequency, b.start_date);
  while (period <= lastRolled) {
    carry = await carryAfter(exec, b, base, period, carry);
    period = nextPeriod(period, b.frequency, b.start_date);
  }
  await exec("UPDATE budgets SET carry_forward = ?, updated_at = datetime('now') WHERE id = ?", [carry, b.id]);
}

/** Have a budget's closed periods counted again: now if an amount is staged, else by the
 *  next `rollBudgetsIfDue`. */
async function countAgain(exec: Exec, b: BudgetRow, lastRolled: string): Promise<void> {
  if (b.pending_amount != null) {
    // A replay would take the reset for missed boundaries and apply the staged
    // amount at the first of them, not when the period in progress ends.
    await recalculate(exec, b, lastRolled);
    return;
  }
  await exec(
    `UPDATE budgets
       SET last_rolled_period = NULL, carry_forward = 0,
           updated_at = datetime('now')
     WHERE id = ?`,
    [b.id],
  );
}

/** What one transaction touches. Of an edit, the one before and the one after both count. */
export interface Touched { date: string; categoryIds: string[]; accountIds: string[] }

/**
 * After a transaction edit / add / confirm / cancel, check whether any affected
 * categories/accounts live under a budget whose closed periods, from `start_date`
 * to `last_rolled_period`, cover the affected date. If so, reset rollover state for that budget so the next
 * `rollBudgetsIfDue` replays from start_date forward. A write to many rows
 * hands them all over at once, so that a budget is worked on once.
 *
 * A budget with empty `category_ids` (or `account_ids`) is treated as
 * "matches everything" — those filters mean "no restriction".
 *
 * A budget that isn't running keeps what it has (`rolls`).
 */
export async function invalidateRollover(
  exec: Exec,
  touches: (Touched | null)[],
  today: string = todayHere(),
): Promise<{ invalidated: number }> {
  const touched = touches.filter((t) => t !== null);
  if (!touched.length) return { invalidated: 0 };
  const budgets = await loadBudgets(exec);
  let invalidated = 0;
  for (const b of budgets) {
    if (b.last_rolled_period == null || !rolls(b, today)) continue;

    const { last_rolled_period: lastRolled, category_ids, account_ids } = b;
    const covered = await withDescendants(exec, category_ids);
    const affected = touched.some((t) =>
      (category_ids.length === 0 || t.categoryIds.some((c) => covered.has(c)))
      && (account_ids.length === 0 || t.accountIds.some((a) => account_ids.includes(a)))
      && t.date >= b.start_date && periodOf(t.date, b.frequency, b.start_date) <= lastRolled);
    if (!affected) continue;

    await countAgain(exec, b, lastRolled);
    invalidated++;
  }
  return { invalidated };
}

const sameIds = (a: string[], b: string[]): boolean => {
  const [x, y] = [new Set(a), new Set(b)];
  return x.size === y.size && [...x].every((id) => y.has(id));
};

/**
 * Run `edit` on a budget, then recalculate its carry-over if the budget now covers
 * other accounts or categories, or runs again after a time when `invalidateRollover`
 * passed it over. The closed periods are counted with the limit and the rollover setting
 * from before the edit: new ones saved with it count from the period in progress.
 */
export async function editBudgetWithRollover(
  exec: Exec,
  id: string,
  edit: () => Promise<void>,
  today: string = todayHere(),
): Promise<void> {
  const [before] = await loadBudgets(exec, id);
  await edit();
  const [after] = await loadBudgets(exec, id);
  if (!before?.last_rolled_period || !rolls(after, today)) return;
  const { account_ids, category_ids } = after;
  const sameFilters = sameIds(before.account_ids, account_ids) && sameIds(before.category_ids, category_ids);
  if (sameFilters && rolls(before, today)) return;
  await recalculate(exec, { ...before, account_ids, category_ids }, before.last_rolled_period);
}

/**
 * Run `edit`, which merges, moves or deletes categories, then have the closed periods
 * counted again for every budget on a category that now counts other spending in them
 * (#1063). It compares the category legs counted before and after, so a change that
 * stays inside a budget leaves its carry-over alone: a recount would apply today's
 * limit to every old period. A budget on every category is never affected.
 *
 * A budget left with no category that exists keeps what it has: it counts nothing any
 * more, and would carry a full limit over for every closed period. Giving it another
 * category recalculates it (`editBudgetWithRollover`).
 */
export async function editCategoriesWithRollover(
  exec: Exec,
  edit: () => Promise<void>,
  today: string = todayHere(),
): Promise<void> {
  const closedLegs = async (b: BudgetRow, lastRolled: string): Promise<string[]> => {
    const from = periodOf(b.start_date, b.frequency, b.start_date);
    const { to } = periodRange(lastRolled, b.frequency, b.start_date);
    const { where, bind } = countedLegs(b, from, to);
    const rows = await exec(`SELECT p.id FROM postings p JOIN entries e ON e.id = p.entry_id WHERE ${where}`, bind);
    return rows.map((r) => String(r.id));
  };
  const before = new Map<string, string[]>();
  for (const b of await loadBudgets(exec)) {
    if (b.last_rolled_period == null || !b.category_ids.length || !rolls(b, today)) continue;
    before.set(b.id, await closedLegs(b, b.last_rolled_period));
  }
  await edit();
  if (!before.size) return;
  for (const b of await loadBudgets(exec)) {
    const legs = before.get(b.id);
    if (!legs || b.last_rolled_period == null) continue;
    if (!(await withDescendants(exec, b.category_ids)).size) continue;
    if (!sameIds(legs, await closedLegs(b, b.last_rolled_period))) await countAgain(exec, b, b.last_rolled_period);
  }
}
