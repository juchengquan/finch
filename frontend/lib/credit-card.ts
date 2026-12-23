// A credit card's payment day and limit, as the account's page says them.

import { roundToMinorUnits } from '@/shared/round';

const dayIn = (year: number, month: number, day: number): string => {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1, Math.min(day, last))).toISOString().slice(0, 10);
};

/** The next date with this day of the month, today included. In a month too short for it
 *  that is the month's last day, as on iOS. */
export function nextMonthDay(day: number, today: string): string {
  const [year, month] = today.split('-').map(Number);
  const here = dayIn(year, month, day);
  // Month 13 is January to Date.UTC.
  return here >= today ? here : dayIn(year, month + 1, day);
}

export type LimitUse =
  /** Up to the limit: this much can still be spent. */
  | { state: 'left'; amount: number }
  /** Past it, by this much. */
  | { state: 'over'; amount: number }
  /** Nothing is owed: the card holds this much of yours. */
  | { state: 'credit'; amount: number };

/** What is left of a card's limit. Its balance is negative when something is owed; what
 *  is still pending isn't in it. */
export function limitUse(balance: number, limit: number, currency: string): LimitUse {
  const left = roundToMinorUnits(limit + balance, currency);
  if (balance > 0) return { state: 'credit', amount: balance };
  return left < 0 ? { state: 'over', amount: -left } : { state: 'left', amount: left };
}
