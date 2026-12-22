// Automatic period rollover for budgets. Catches up missed period boundaries
// (rollover=on: leftover → carry_forward; either way: pending_amount → amount)
// and invalidates the rollover cache when a backdated transaction edit could
// have affected an already-rolled period.
//
// See plans/done/BUDGET_CYCLES_PLAN.md for the design.

import type { Exec } from '../db/core/repo';
import { periodOf, prevPeriod, nextPeriod, periodRange, type Frequency } from './period';
import { roundToMinorUnits } from '@/lib/round';
import { minorUnits } from '@/lib/currency';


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

async function loadBudgets(exec: Exec): Promise<BudgetRow[]> {
  const rows = await exec(
    `SELECT id, ledger_id, kind, amount, carry_forward, frequency, start_date, end_date,
            is_recurring, rollover, rollover_limit, pending_amount, last_rolled_period,
            account_ids, category_ids
       FROM budgets`,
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
// counts them (expandDescendants in lib/select.ts). Rollover used to count the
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

/** What a period's confirmed expenses, less refunds, come to under the budget's
 *  category and account filters, as `budgetProgress` (lib/select.ts) counts it: a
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
  const bind: (string | number)[] = [budget.ledger_id, from, to];
  const amountBind: string[] = [];
  let amount = 'p.amount_base';

  // category_ids = [] is treated as "matches every category".
  if (budget.category_ids.length) {
    where.push(`p.category_id IN (${DESCENDANTS_SQL(budget.category_ids.length)})`);
    bind.push(...budget.category_ids);
  }
  if (budget.account_ids.length) {
    const placeholders = budget.account_ids.map(() => '?').join(',');
    where.push(`EXISTS (SELECT 1 FROM postings ap WHERE ap.entry_id = e.id AND ap.account_id IN (${placeholders}))`);
    bind.push(...budget.account_ids);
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
      WHERE ${where.join(' AND ')}`,
    [...amountBind, Math.max(2, minorUnits(base)), ...bind],
  );
  // Posting sign: category leg for an expense is positive (no negation needed).
  return Number(rows[0]?.spent ?? 0);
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
    if (b.is_recurring !== 1) continue; // one-shot budgets never roll
    if (b.start_date > today) continue;  // dormant
    if (b.end_date && b.end_date < today) continue; // past end

    const firstPeriod = periodOf(b.start_date, b.frequency, b.start_date);
    const currentPeriod = periodOf(today, b.frequency, b.start_date);
    // Still in the first period — nothing has closed yet.
    if (currentPeriod === firstPeriod) continue;
    const target = prevPeriod(currentPeriod, b.frequency, b.start_date);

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

      if (b.rollover === 1 && b.type === 'expense') {
        const { from, to } = periodRange(rollFrom, b.frequency, b.start_date);
        base ??= await ledgerBase(exec, b.ledger_id);
        const spent = await spentInRange(exec, b, base, from, to);
        const effective = amount + carryForward;
        const leftover = Math.max(0, effective - spent);
        // Stored, in the ledger's base currency: to its own precision (#926).
        carryForward = roundToMinorUnits(
          b.rollover_limit == null ? leftover : Math.min(leftover, b.rollover_limit), base);
      }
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

/**
 * After a transaction edit / add / cancel, check whether any affected
 * categories/accounts live under a budget whose `last_rolled_period` covers
 * the affected date. If so, reset rollover state for that budget so the next
 * `rollBudgetsIfDue` replays from start_date forward.
 *
 * `affected` carries the union of every category + account touched by the
 * mutation (old + new). `earliestDate` is the earliest YYYY-MM-DD across
 * all involved transactions.
 *
 * A budget with empty `category_ids` (or `account_ids`) is treated as
 * "matches everything" — those filters mean "no restriction".
 */
export async function invalidateRollover(
  exec: Exec,
  affected: { categoryIds: string[]; accountIds: string[] },
  earliestDate: string,
): Promise<{ invalidated: number }> {
  if (!earliestDate) return { invalidated: 0 };
  const budgets = await loadBudgets(exec);
  let invalidated = 0;
  for (const b of budgets) {
    if (b.last_rolled_period == null) continue;

    let catOverlap = b.category_ids.length === 0;
    if (!catOverlap) {
      const covered = await withDescendants(exec, b.category_ids);
      catOverlap = affected.categoryIds.some((c) => covered.has(c));
    }
    const acctOverlap = b.account_ids.length === 0
      || affected.accountIds.some((a) => b.account_ids.includes(a));
    if (!catOverlap || !acctOverlap) continue;

    const affectedPeriod = periodOf(earliestDate, b.frequency, b.start_date);
    if (affectedPeriod > b.last_rolled_period) continue;

    await exec(
      `UPDATE budgets
         SET last_rolled_period = NULL, carry_forward = 0,
             updated_at = datetime('now')
       WHERE id = ?`,
      [b.id],
    );
    invalidated++;
  }
  return { invalidated };
}
