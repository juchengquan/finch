// What a calendar of transactions says about a month (components/transactions-calendar.tsx).

import { roundSum } from '@/shared/round';
import type { DayCash } from '@/lib/scheduled';
import { monthFeed } from '@/shared/select';

interface Row { date: string; pending?: boolean }

export interface TransactionMonth {
  /** `count` is the day's rows. */
  days: Map<string, DayCash & { count: number }>;
  /** The month's, both unsigned: exactly what the list's month header says. */
  moneyIn: number;
  moneyOut: number;
  /** Pending rows of the month. The days count them, the two totals don't. */
  pending: number;
}

/**
 * Money in and out per day and over the month, from the rows a list shows; `amountOf`
 * is what the list totals them by (`monthFeed`).
 *
 * A day follows iOS's `dailyIncomeExpense`: split by direction, not by kind, so a refund
 * counts as money in; pending rows count; a row that adds nothing (a transfer drawn
 * whole) has no figure, and is in `others` here. The month's totals are the list's own,
 * where pending rows have moved nothing yet.
 */
export function transactionMonth<T extends Row>(rows: readonly T[], month: string, amountOf: (row: T) => number): TransactionMonth {
  const inMonth = rows.filter((row) => row.date.startsWith(month));
  const days: TransactionMonth['days'] = new Map();
  for (const row of inMonth) {
    const day = days.get(row.date) ?? { moneyIn: 0, moneyOut: 0, others: 0, count: 0 };
    days.set(row.date, day);
    day.count++;
    const amount = amountOf(row);
    if (amount > 0) day.moneyIn = roundSum(day.moneyIn + amount);
    else if (amount < 0) day.moneyOut = roundSum(day.moneyOut - amount);
    else day.others++;
  }
  const posted = inMonth.filter((row) => !row.pending);
  const [total] = monthFeed(posted, amountOf).sections;
  return { days, moneyIn: total?.moneyIn ?? 0, moneyOut: total ? -total.moneyOut : 0, pending: inMonth.length - posted.length };
}

/** The rows under the calendar: the picked day's, or the whole month's. */
export const rowsAt = <T extends Row>(rows: readonly T[], { month, day }: { month: string; day: string | null }): T[] =>
  rows.filter((row) => (day ? row.date === day : row.date.startsWith(month)));
