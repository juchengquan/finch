// Charges that repeat at a steady pace: the "Detected" part of the Scheduled list.
//
// A port of FinchCore's `Selectors.detectRecurring` (finch-ios,
// FinchCore/Sources/FinchCore/Selectors/Selectors.swift) with its tests
// (DetectRecurringTests.swift). Same thresholds, rounding and date rules: change both
// or neither. It has no shared parity fixture yet, so nothing else would notice.

import { r2 } from '@/shared/round';
import { accountAmountOf, byPurchase, kindOf, merchantKey } from '@/shared/select';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import type { Tx } from '@/shared/types/transactions';

export type Cadence = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly';

export interface RecurringCharge {
  /** The merchant's key (`merchantKey`). */
  id: string;
  merchantName: string;
  /** The typical charge in the ledger's base: what the list shows. */
  averageAmount: number;
  /** The typical charge on `accountId`, in that account's currency: what a scheduled
   *  item made from it posts. */
  averageAccountAmount: number | null;
  cadence: Cadence;
  /** What it comes to per month, in the ledger's base. */
  monthlyEstimate: number;
  occurrences: number;
  lastDate: string;
  /** The last charge plus the usual gap. Behind today when the charge is late. */
  nextEstimatedDate: string;
  /** It has a scheduled item already: one of that name, or one that posted a charge. */
  isScheduled: boolean;
  accountId: string | null;
  categoryId: string | null;
}

const DAY = 86_400_000;
const dayNumber = (ymd: string) => {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY;
};
const ymdOf = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

/** The commonest one; of several, the first by name. */
function mode(xs: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  let best: string | null = null;
  for (const [x, n] of counts) {
    const most = best === null ? 0 : counts.get(best)!;
    if (n > most || (n === most && x < best!)) best = x;
  }
  return best;
}

/** In whole days, as Swift divides integers. */
function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const half = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[half] : Math.floor((s[half - 1] + s[half]) / 2);
}

function cadenceForGap(days: number): Cadence | null {
  if (days >= 6 && days <= 8) return 'weekly';
  if (days >= 12 && days <= 16) return 'biweekly';
  if (days >= 26 && days <= 35) return 'monthly';
  if (days >= 80 && days <= 100) return 'quarterly';
  if (days >= 350 && days <= 380) return 'yearly';
  return null;
}

function monthlyFor(amount: number, cadence: Cadence): number {
  switch (cadence) {
    case 'weekly': return (amount * 30) / 7;
    case 'biweekly': return (amount * 30) / 14;
    case 'quarterly': return amount / 3;
    case 'yearly': return amount / 12;
    case 'monthly': return amount;
  }
}

/**
 * The merchants of a ledger that charge regularly, dearest per month first.
 *
 * Counted are confirmed expenses, one per purchase however many accounts paid for it
 * (`byPurchase`). Refunds, income, transfers and pending rows are not. A merchant is in
 * when it charged at least `minOccurrences` times, by amounts that vary little (deviation
 * under 35% of the mean, in the currency of the charge, so an exchange rate doesn't make
 * a steady price look unsteady), at gaps that are a known cadence and all within 40% of
 * the usual one, and the last charge is no older than 1.6 of those gaps.
 */
export function detectRecurring(
  txns: Tx[], ledgerId: string, today: string, scheduled: readonly ScheduledTemplate[] = [], minOccurrences = 3,
): RecurringCharge[] {
  const scheduledNames = new Set(scheduled.map((t) => t.name.trim().toLowerCase()));
  const groups = new Map<string, Tx[]>();
  for (const t of byPurchase(txns)) {
    if ((t.ledgerId ?? 'personal') !== ledgerId || t.pending || kindOf(t) !== 'expense') continue;
    const key = merchantKey(t);
    if (key === null) continue;
    const group = groups.get(key);
    if (group) group.push(t);
    else groups.set(key, [t]);
  }

  const out: RecurringCharge[] = [];
  for (const [key, group] of groups) {
    if (group.length < minOccurrences) continue;
    // As the transactions came, not by date.
    const merchantName = group.at(-1)!.merchant;
    const at = (t: Tx) => `${t.date} ${t.time ?? ''}`;
    const items = [...group].sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0));

    const charged = items.map((t) => Math.abs(t.nativeAmount ?? t.amount));
    const mean = sum(charged) / charged.length;
    if (!(mean > 0)) continue;
    const variance = sum(charged.map((c) => (c - mean) * (c - mean))) / charged.length;
    if (!(Math.sqrt(variance) / mean < 0.35)) continue;

    const days = items.map((t) => dayNumber(t.date));
    // Two charges on one day have no gap between them.
    const gaps = days.slice(1).map((day, i) => day - days[i]).filter((gap) => gap > 0);
    if (gaps.length === 0) continue;
    const usual = median(gaps);
    const cadence = cadenceForGap(usual);
    if (cadence === null || !gaps.every((gap) => Math.abs(gap - usual) <= 0.4 * usual)) continue;
    const last = days.at(-1)!;
    if (dayNumber(today) - last > Math.trunc(1.6 * usual)) continue;

    // Shown and added up in base, like the figures beside it.
    const meanBase = sum(items.map((t) => Math.abs(t.amount))) / items.length;
    const accountId = mode(items.map((t) => t.account));
    const onAccount = items.filter((t) => t.account === accountId);
    out.push({
      id: key,
      merchantName,
      averageAmount: r2(meanBase),
      averageAccountAmount: onAccount.length
        ? r2(sum(onAccount.map((t) => Math.abs(accountAmountOf(t)))) / onAccount.length)
        : null,
      cadence,
      monthlyEstimate: r2(monthlyFor(meanBase, cadence)),
      occurrences: items.length,
      lastDate: items.at(-1)!.date,
      nextEstimatedDate: ymdOf(last + usual),
      isScheduled: items.some((t) => !!t.sourceTemplateId) || scheduledNames.has(merchantName.trim().toLowerCase()),
      accountId,
      categoryId: mode(items.map((t) => t.category).filter((c) => c != null)),
    });
  }
  // The native order of equals is left to chance; here it is by name.
  return out.sort((a, b) => b.monthlyEstimate - a.monthlyEstimate || a.merchantName.localeCompare(b.merchantName));
}
