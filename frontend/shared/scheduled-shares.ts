import type { ScheduledTemplate } from '@/shared/types/scheduled';

/** What posting one date books: each account with its part, unsigned and in that
 *  account's currency. */
export interface BookedShare {
  accountId: string;
  amount: number;
  /** A split's own label. */
  label: string;
}

/**
 * The parts of an income or expense item. Income split across accounts books the sum of
 * its shares, which nothing makes add up to the item's amount: 60% and 30% of $1,000
 * book $900. The server posts from this (`postScheduled`), so a page that adds these up
 * says what will be booked. Empty when there is nothing to book.
 */
export function bookedShares(t: ScheduledTemplate): BookedShare[] {
  if (t.amount == null) return [];
  const amount = t.amount;
  if (t.type !== 'income' || !t.splits?.length) return [{ accountId: t.accountId, amount: Math.abs(amount), label: '' }];
  return t.splits
    .map((s) => ({ accountId: s.accountId, amount: s.abs ?? (amount * (s.pct ?? 0)) / 100, label: s.label }))
    .filter((s) => s.amount);
}
