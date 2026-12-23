// What the Budgets list shows beyond one budget's own figures: how long a budget
// still runs, what a group adds up to, and the summary card. Pure functions.
//
// Everything is worked out from the same `BudgetFigures` the rows print
// (`budgetFigures`), so the card and the list can't disagree.

import type { Tx } from '@/shared/types/transactions';
import type { BudgetRow } from '@/shared/types/budgets';
import { budgetProgress, type BudgetProgress, type CycleWindow } from '@/shared/select';
import { roundSum, roundTo, roundToMinorUnits } from '@/shared/round';

/** The periods a budget repeats over, in the order a tie is decided: monthly, then
 *  the shorter one. */
export const BUDGET_PERIODS = ['monthly', 'daily', 'weekly', 'biweekly', 'quarterly', 'yearly'] as const;
/** `once`: one window and no repeat, as every savings goal has. */
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number] | 'once';

export function budgetPeriod(b: Pick<BudgetRow, 'isRecurring' | 'frequency'>): BudgetPeriod {
  if (!b.isRecurring) return 'once';
  // An unknown one steps by month (`cycleWindow`).
  return BUDGET_PERIODS.find((p) => p === b.frequency) ?? 'monthly';
}

/** Whether the budget covers today: its start and end days both count, as in the
 *  rollover (`rollBudgetsIfDue`). */
export function budgetPhase(b: Pick<BudgetRow, 'startDate' | 'endDate'>, today: string): 'upcoming' | 'running' | 'ended' {
  const day = today.slice(0, 10);
  if (b.startDate.slice(0, 10) > day) return 'upcoming';
  if (b.endDate && b.endDate.slice(0, 10) < day) return 'ended';
  return 'running';
}

const dayNumber = (ymd: string) => Date.parse(`${ymd.slice(0, 10)}T00:00:00Z`) / 86_400_000;

/** The day a budget's figures are worked out for: today, or once it has ended its last
 *  day, so it keeps the figures it ended with instead of a later period's. */
export const budgetDay = (b: Pick<BudgetRow, 'startDate' | 'endDate'>, today: string) =>
  budgetPhase(b, today) === 'ended' ? b.endDate!.slice(0, 10) : today;

/** Whether the budget ends before the period it is in does. */
export const endsBefore = (b: Pick<BudgetRow, 'endDate'>, window: Pick<CycleWindow, 'to'>) =>
  b.endDate != null && b.endDate.slice(0, 10) < window.to;

/**
 * Days left to use the budget, today included, as on iOS (`FinchStore.daysLeft`):
 * the 1st of a 31-day month has 31, the last day has 1, and 0 means it is over.
 *
 * A window with a turnover time stops during its last day, which is the next one's
 * first, so that day isn't a day more: such a month has 31 days left at most too. On
 * that day it has 1 until the time comes, then 0. `now` is `YYYY-MM-DD HH:MM`.
 */
export function budgetDaysLeft(window: Pick<CycleWindow, 'to' | 'toTime'>, now: string): number {
  const after = dayNumber(window.to) - dayNumber(now);
  if (after < 0) return 0;
  if (!window.toTime) return after + 1;
  return after > 0 ? after : now.slice(11) < window.toTime ? 1 : 0;
}

export type BudgetTone = 'success' | 'warning' | 'destructive';

/** The bar's colour, banded as on iOS: under 70% green, up to 90% amber, then red.
 *  More of an income goal is only better, so that is always green. */
export function budgetTone(type: BudgetRow['type'], { pct, over }: { pct: number; over: boolean }): BudgetTone {
  if (type === 'income') return 'success';
  return over || pct > 90 ? 'destructive' : pct >= 70 ? 'warning' : 'success';
}

export interface BudgetFigures {
  budget: BudgetRow;
  progress: BudgetProgress;
}

/** Each budget with the figures its row prints (see `budgetDay` for one that ended). */
export function budgetFigures(
  budgets: BudgetRow[],
  txns: Tx[],
  today: string,
  categories: { id: string; parentId: string | null }[],
  currency: string,
): BudgetFigures[] {
  return budgets.map((budget) => ({ budget, progress: budgetProgress(budget, txns, budgetDay(budget, today), categories, currency) }));
}

const isRunning = (today: string) => (r: BudgetFigures) => budgetPhase(r.budget, today) === 'running';

/** What a group's budgets add up to, or null when they don't: a weekly, a monthly
 *  and a yearly limit have no sum, and neither have a limit and a savings target.
 *  Like the card it counts the budgets running today; `notRunning` are the others. */
export function sharedLimit(rows: BudgetFigures[], today: string, currency: string): { limit: number; notRunning: number } | null {
  const running = rows.filter(isRunning(today));
  const [first] = running;
  if (!first) return null;
  const same = running.every(({ budget: b }) => b.type === first.budget.type && budgetPeriod(b) === budgetPeriod(first.budget));
  if (!same) return null;
  return {
    limit: roundToMinorUnits(roundSum(running.reduce((sum, r) => sum + r.progress.base, 0)), currency),
    notRunning: rows.length - running.length,
  };
}

export interface BudgetTotal {
  used: number;
  base: number;
  /** base − used: below zero when over. */
  remaining: number;
  pct: number;
}

export interface BudgetSummary {
  /** Spending budgets of one period; null when none is running. */
  spending: (BudgetTotal & {
    period: BudgetPeriod;
    /** How many of the counted budgets are over. */
    overCount: number;
  }) | null;
  /** Income budgets, `once` for goals; null when none is running. */
  income: (BudgetTotal & { period: BudgetPeriod }) | null;
  /** The budgets in neither figure. Never silent: the card says how many. */
  leftOut: {
    /** Running spending budgets of another period, or of none (one-time). */
    spending: number;
    /** How many of those are over. */
    spendingOver: number;
    /** Running income budgets the income figure isn't about. */
    income: number;
    /** Not started yet, or ended. */
    notRunning: number;
  };
}

function total(rows: BudgetFigures[], currency: string): BudgetTotal {
  const used = roundSum(rows.reduce((sum, r) => sum + r.progress.used, 0));
  const base = roundToMinorUnits(roundSum(rows.reduce((sum, r) => sum + r.progress.base, 0)), currency);
  return {
    used,
    base,
    remaining: roundToMinorUnits(base - used, currency),
    // As a row rounds it (`budgetProgress`), and iOS: half away from zero.
    pct: base > 0 ? roundTo((used / base) * 100, 0) : 0,
  };
}

/** The period most of these budgets share. A tie goes to monthly, then the shorter. */
function commonestPeriod(rows: BudgetFigures[]): BudgetPeriod | null {
  let best: BudgetPeriod | null = null;
  let most = 0;
  for (const period of BUDGET_PERIODS) {
    const count = rows.filter((r) => budgetPeriod(r.budget) === period).length;
    if (count > most) [best, most] = [period, count];
  }
  return best;
}

/**
 * The summary card over a ledger's budgets.
 *
 * Counted are the budgets running today. Spending budgets: those of the commonest
 * repeating period, and one-time ones only when none repeats. Income budgets: the
 * goals, which have one window each, and repeating ones only when there is no goal.
 *
 * Each counts in full, for the window it is in today: one that started or ends in
 * the middle of it isn't cut down, what rolled over is part of its limit, and a
 * staged amount waits for its period.
 */
export function summarizeBudgets(rows: BudgetFigures[], today: string, currency: string): BudgetSummary {
  const running = rows.filter(isRunning(today));
  const expense = running.filter((r) => r.budget.type === 'expense');
  const income = running.filter((r) => r.budget.type === 'income');
  const spendingPeriod = commonestPeriod(expense) ?? 'once';
  const incomePeriod = income.some((r) => budgetPeriod(r.budget) === 'once') ? 'once' : commonestPeriod(income) ?? 'once';

  const spent = expense.filter((r) => budgetPeriod(r.budget) === spendingPeriod);
  const saved = income.filter((r) => budgetPeriod(r.budget) === incomePeriod);
  const over = (list: BudgetFigures[]) => list.filter((r) => r.progress.over).length;
  return {
    spending: spent.length ? { ...total(spent, currency), period: spendingPeriod, overCount: over(spent) } : null,
    income: saved.length ? { ...total(saved, currency), period: incomePeriod } : null,
    leftOut: {
      spending: expense.length - spent.length,
      spendingOver: over(expense) - over(spent),
      income: income.length - saved.length,
      notRunning: rows.length - running.length,
    },
  };
}
