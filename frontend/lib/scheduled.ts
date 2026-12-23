// What the Scheduled pages say about an item and its dates: when it is next due, what
// state each date is in, and what a month adds up to. Pure, so the list, the calendar
// and an item's page can't disagree, and none of them works a date out itself.
//
// The dates are the engine's (shared/recurrence.ts) and the rules for what is still owed
// are the ones Post follows (shared/select.ts). Mirrors the native `ScheduledCaption`,
// `ScheduledListVC` and `ScheduledCalendarView`; differences are noted where they are.

import { convertAtDate } from '@/shared/fx';
import { occurrencesUpTo } from '@/shared/recurrence';
import { roundToMinorUnits } from '@/shared/round';
import { bookedShares } from '@/shared/scheduled-shares';
import {
  activeSkips, generatesItself, missedFloor, planComplete, remainingPlanSlots, resumeOccurrence, scheduledCurrencyLookup, skippedOn,
  type ScheduledFxOptions, type ScheduledFxSkip,
} from '@/shared/select';
import type { ScheduledTemplate } from '@/shared/types/scheduled';

/** What the dates are read against: what was posted (`scheduledPostedMap`), what was
 *  skipped, and the user's own day. */
export interface ScheduledContext {
  posted: Map<string, boolean>;
  skips: Record<string, string[]>;
  today: string;
}

const isPosted = (t: ScheduledTemplate, date: string, { posted }: ScheduledContext) => posted.get(`${t.id}|${date}`) !== undefined;

// ---- When an item is next due -----------------------------------------------------

export interface Due {
  date: string;
  /** Behind today, and neither posted nor skipped. */
  overdue: boolean;
}

/** Why nothing is next: the plan's payments are all booked; the last date has passed;
 *  or dates remain, but every one of them is skipped. */
export type Ended = { why: 'complete' } | { why: 'ended'; date: string } | { why: 'nothingLeft' };

/** One item with everything its row says. Exactly one of `due` and `ended` is set. */
export interface ScheduledItem {
  template: ScheduledTemplate;
  /** The date the row prints, sorts by and is grouped by; Post and Skip act on it. */
  due: Due | null;
  ended: Ended | null;
  /** Posted dates still waiting to be confirmed, oldest first. */
  pending: string[];
  /** Dates finch couldn't add, having no exchange rate, that still can be: posted by
   *  hand, or skipped. Oldest first. A later payment hides them from `due`. */
  refused: string[];
  /** Skipped dates from this cycle's on, oldest first. Older ones are history. */
  skipping: string[];
  /** The latest skip still in effect: what a bare Unskip undoes. */
  lastSkip: string | null;
}

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY;

/** The date the present belongs to, posted and skipped ones included: the nearer of the
 *  last one before today and the next, the next on a tie. Mirrors
 *  `Selectors.currentOccurrence`. */
function currentOccurrence(t: ScheduledTemplate, today: string): string | null {
  const ahead = new Date(Date.parse(today) + 400 * DAY).toISOString().slice(0, 10);
  const all = occurrencesUpTo(t, ahead);
  const next = all.find((d) => d >= today);
  const previous = all.filter((d) => d < today).at(-1);
  if (!previous || !next) return next ?? previous ?? null;
  return daysBetween(previous, today) < daysBetween(today, next) ? previous : next;
}

function refusedDates(t: ScheduledTemplate, ctx: ScheduledContext): string[] {
  if (!t.refused?.length || planComplete(t, ctx.posted)) return [];
  // A date the item no longer has (its day changed) is nowhere in the calendar to post.
  const still = new Set(occurrencesUpTo(t, ctx.today));
  return t.refused.filter((d) => still.has(d) && !isPosted(t, d, ctx) && !ctx.skips[t.id]?.includes(d));
}

function endedFor(t: ScheduledTemplate, ctx: ScheduledContext): Ended {
  if (planComplete(t, ctx.posted)) return { why: 'complete' };
  const last = (t.frequency === 'once' ? t.startDate : t.endDate)?.slice(0, 10);
  // A one-off posted early is over too; a skipped one can still be brought back.
  if (last && (last < ctx.today || (t.frequency === 'once' && isPosted(t, last, ctx)))) return { why: 'ended', date: last };
  return { why: 'nothingLeft' };
}

export function scheduledItem(template: ScheduledTemplate, ctx: ScheduledContext): ScheduledItem {
  const date = resumeOccurrence(template, ctx.posted, ctx.skips[template.id], ctx.today);
  const active = activeSkips(template, ctx.posted, ctx.skips[template.id]);
  const from = active.length ? currentOccurrence(template, ctx.today) ?? ctx.today : '';
  const prefix = `${template.id}|`;
  return {
    template,
    due: date ? { date, overdue: date < ctx.today } : null,
    ended: date ? null : endedFor(template, ctx),
    pending: [...ctx.posted].filter(([key, pending]) => pending && key.startsWith(prefix)).map(([key]) => key.slice(prefix.length)).sort(),
    refused: refusedDates(template, ctx),
    skipping: active.filter((d) => d >= from),
    lastSkip: active.at(-1) ?? null,
  };
}

export interface ScheduledGroup {
  /** 'YYYY-MM', or null for the items that have ended. */
  month: string | null;
  items: ScheduledItem[];
}

/** The list: soonest first, under the month each is next due in, and last the ones with
 *  nothing left. An overdue item stays in the month it was due. */
export function scheduledGroups(items: readonly ScheduledItem[]): ScheduledGroup[] {
  const sorted = [...items].sort((a, b) =>
    (a.due?.date ?? '9999').localeCompare(b.due?.date ?? '9999') || a.template.name.localeCompare(b.template.name));
  const groups: ScheduledGroup[] = [];
  for (const item of sorted) {
    const month = item.due?.date.slice(0, 7) ?? null;
    if (groups.at(-1)?.month === month) groups.at(-1)!.items.push(item);
    else groups.push({ month, items: [item] });
  }
  return groups;
}

// ---- The dates of a month ----------------------------------------------------------

/**
 *   upcoming – today or later, not posted
 *   overdue  – behind today, and still owed
 *   lapsed   – behind today and before the last date posted or skipped, or before the
 *              day auto-post began: nobody owes it any more, but it can still be posted
 *              from its own day (`missedFloor`)
 *   pending  – posted, waiting to be confirmed
 *   done     – posted
 *   skipped  – the user called it off, and can take that back
 */
export type OccurrenceState = 'upcoming' | 'overdue' | 'lapsed' | 'pending' | 'done' | 'skipped';

export interface Occurrence {
  template: ScheduledTemplate;
  date: string;
  state: OccurrenceState;
}

/** Whether a date still takes a Post or a Skip. */
export const isOpen = (state: OccurrenceState) => state === 'upcoming' || state === 'overdue' || state === 'lapsed';

/** Every date of `templates` in `month` ('YYYY-MM'), by day and then as the templates
 *  come. A plan's dates stop when its payments run out, which the native calendar does
 *  not do: it goes on showing them. */
export function monthOccurrences(templates: readonly ScheduledTemplate[], month: string, ctx: ScheduledContext): Occurrence[] {
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const out: Occurrence[] = [];
  for (const template of templates) {
    const floor = missedFloor(template, ctx.posted, new Set(ctx.skips[template.id]), ctx.today) ?? '';
    let slots = remainingPlanSlots(template, ctx.posted);
    for (const date of occurrencesUpTo(template, lastDay)) {
      const pending = ctx.posted.get(`${template.id}|${date}`);
      let state: OccurrenceState;
      if (pending !== undefined) state = pending ? 'pending' : 'done';
      else if (skippedOn(template.id, date, ctx.posted, ctx.skips)) state = 'skipped';
      else {
        if (slots <= 0) continue;
        const lapsed = date < ctx.today && date < floor;
        // The payments left go to the dates still owed, oldest first, as they are posted.
        if (!lapsed) slots--;
        state = lapsed ? 'lapsed' : date < ctx.today ? 'overdue' : 'upcoming';
      }
      if (date.startsWith(month)) out.push({ template, date, state });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// ---- What a month adds up to -------------------------------------------------------

export interface DayCash {
  /** Both unsigned, in the ledger's base. */
  moneyIn: number;
  moneyOut: number;
  /** Dates that are there but have no figure: a transfer, an amount that varies, a
   *  currency without a rate, or a lapsed date. */
  others: number;
}

export interface MonthCash {
  days: Map<string, DayCash>;
  /** The sum of the days. */
  moneyIn: number;
  moneyOut: number;
  /** Items left out because their account's currency has no rate to the base. */
  unrated: ScheduledFxSkip[];
}

/**
 * The money scheduled for each day, and for the month: what the plan says, whether or
 * not a date has been posted yet, as on iOS. So a posted date counts at what the item
 * books now, on the date it was due; what was really booked is in Activity. Split income
 * counts at the sum of its shares (`bookedShares`), where iOS counts its whole amount.
 * Left out: skipped dates, lapsed ones, which nobody owes (iOS counts them), amounts
 * that vary, and transfers, which are neither in nor out.
 *
 * Amounts are valued by the forecast's rules: in their account's currency, at the rate of
 * the date, which is also what posting books.
 */
export function monthCash(occurrences: readonly Occurrence[], base: string, fx: ScheduledFxOptions): MonthCash {
  const { currencyOfAccount, toBase } = scheduledCurrencyLookup(base, fx);
  const days = new Map<string, DayCash>();
  const unrated = new Map<string, ScheduledFxSkip>();
  let moneyIn = 0;
  let moneyOut = 0;
  for (const { template: t, date, state } of occurrences) {
    if (state === 'skipped') continue;
    const day = days.get(date) ?? { moneyIn: 0, moneyOut: 0, others: 0 };
    days.set(date, day);
    const parts = t.type === 'transfer' || state === 'lapsed' ? [] : bookedShares(t).map(({ accountId, amount }) => {
      const currency = currencyOfAccount(accountId);
      return { currency, value: toBase(amount, currency, date) };
    });
    const noRate = parts.find((part) => part.value == null);
    if (noRate) unrated.set(t.id, { id: t.id, name: t.name, currency: noRate.currency });
    const value = parts.reduce((sum, part) => sum + (part.value ?? 0), 0);
    if (noRate || parts.length === 0) {
      day.others++;
    } else if (t.type === 'income') {
      day.moneyIn = roundToMinorUnits(day.moneyIn + value, base);
      moneyIn += value;
    } else {
      day.moneyOut = roundToMinorUnits(day.moneyOut + value, base);
      moneyOut += value;
    }
  }
  return { days, moneyIn: roundToMinorUnits(moneyIn, base), moneyOut: roundToMinorUnits(moneyOut, base), unrated: [...unrated.values()] };
}

// ---- Post ----------------------------------------------------------------------------

/** Why Post can't be offered for an item, or null. An item without a rate isn't among
 *  them: only the server knows, and it says so. */
export type PostBlock = 'variableSplit' | 'missingAccount';

/** Income paid into several accounts, which the add form can't say. */
const splitIncome = (t: ScheduledTemplate) => t.type === 'income' && !!t.splits?.length;

export function postBlock(t: ScheduledTemplate): PostBlock | null {
  if (t.type === 'transfer' && !t.fromAccountId) return 'missingAccount';
  return t.amount == null && splitIncome(t) ? 'variableSplit' : null;
}

/** Whether a date can be posted from the add form, filled in from the item and open to
 *  change. An item without an amount can be posted in no other way. */
export const postsFromForm = (t: ScheduledTemplate) => !postBlock(t) && !splitIncome(t);

/** What posting `date` does to each account it touches, signed and in that account's
 *  currency. The amount arriving in another currency is worked out at the rate of the
 *  date, as posting does; null when there is no rate, which posting refuses. */
export function balanceChanges(t: ScheduledTemplate, date: string, fx: ScheduledFxOptions): { accountId: string; amount: number | null; currency: string }[] {
  const { currencyOfAccount } = scheduledCurrencyLookup('', fx);
  const change = (accountId: string, amount: number) => ({ accountId, amount, currency: currencyOfAccount(accountId) });
  if (t.type !== 'transfer') return bookedShares(t).map((s) => change(s.accountId, t.type === 'income' ? s.amount : -s.amount));
  if (t.amount == null || !t.fromAccountId) return [];
  const out = change(t.fromAccountId, -Math.abs(t.amount));
  const into = change(t.accountId, Math.abs(t.amount));
  const arriving = convertAtDate(into.amount, out.currency, into.currency, fx.rates ?? [], date);
  return [out, { ...into, amount: arriving == null ? null : roundToMinorUnits(arriving, into.currency) }];
}

/** What happens on a due date by itself, on the next load: it is posted, or put in To
 *  confirm, or nothing does (`generatesItself`). */
export function whenDue(t: ScheduledTemplate): 'auto' | 'confirm' | 'byHand' {
  if (!generatesItself(t)) return 'byHand';
  return t.autoPost ? 'auto' : 'confirm';
}

/** 'YYYY-MM' moved by whole months. */
export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}
