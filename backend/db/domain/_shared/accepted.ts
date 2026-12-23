// What a write accepts as an amount, a day or a time. The forms check the same; this is
// the last guard, for a request that didn't come from one.
//
// Only what a request brings is judged. A ledger can hold what an older version or
// another app let in, and a form may send that back along with what was changed: a
// caller passes such a value as `stored`, and it is taken as it is.

import { I18nError } from '@/shared/i18n-error';
import { minorUnits } from '@/shared/currency';
import { roundToMinorUnits } from '@/shared/round';

/** The largest amount, in a currency's smallest unit: 1,000,000,000,000 dollars, a
 *  hundred times as many yen, a tenth as many dinars. A double holds whole numbers
 *  exactly up to 9 × 10^15, so ninety of these still add up to the cent. */
export const MAX_MINOR_UNITS = 1e14;

/** Refuses an amount in `currency` that isn't a number, that is too large, or that comes
 *  to nothing once stored. `zero`: nothing is fine, as for an opening balance. */
export function checkAmount(amount: unknown, currency: string, { zero = false }: { zero?: boolean } = {}): void {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    throw new I18nError('error.amount.invalid', {}, 'The amount is not a number');
  }
  const max = MAX_MINOR_UNITS / 10 ** minorUnits(currency);
  if (Math.abs(amount) > max) {
    throw new I18nError('error.amount.tooLarge', { max, currency }, `The amount is larger than ${max} ${currency}`);
  }
  if (!zero && roundToMinorUnits(amount, currency) === 0) {
    throw new I18nError('error.amount.zero', { currency }, `The amount comes to 0 ${currency}`);
  }
}

/** A real day written YYYY-MM-DD: '2026-02-30' and '9999-99-99' are not. */
export function isCalendarDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** 'HH:mm', or with seconds. */
export const isTimeOfDay = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(v);

/** Refuses anything but a real day. */
export function checkDate(date: unknown, stored?: unknown): void {
  if (isCalendarDate(date) || (date != null && date === stored)) return;
  throw new I18nError('error.date.invalid', { date: String(date ?? '') }, `"${String(date ?? '')}" is not a date (YYYY-MM-DD)`);
}

/** Refuses anything but a time of day. None at all is fine. */
export function checkTime(time: unknown, stored?: unknown): void {
  if (time == null || isTimeOfDay(time) || time === stored) return;
  throw new I18nError('error.time.invalid', { time: String(time) }, `"${String(time)}" is not a time (HH:mm)`);
}
