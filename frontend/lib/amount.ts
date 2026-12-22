// The amount grammar shared by every place that prints a figure. Kept free of
// React so the rules are testable; components/ui/amount.tsx renders them.

import { minorUnits } from '@/lib/currency';
import { CURRENCIES, fmtNative } from '@/lib/data';
import { MONEY_MASK } from '@/lib/money-mask';
import { roundToMinorUnits } from '@/lib/round';

/**
 * What a figure means, not which colour happens to be nearby:
 *   expense    – money out                  (negative red)
 *   income     – money in                   (success green)
 *   refund     – money back, not income     (chart-5 purple)
 *   transfer   – a movement between own accounts (chart-4 blue)
 *   adjustment – a correction              (muted grey)
 *   neutral    – a plain balance            (foreground)
 *   inherit    – the caller's own text colour (white on a coloured hero card)
 */
export type AmountKind =
  | 'expense'
  | 'income'
  | 'refund'
  | 'transfer'
  | 'adjustment'
  | 'neutral'
  | 'inherit';

/** Text colour per kind. Semantic Tailwind tokens only, no hexes. */
export const AMOUNT_KIND_CLASS: Record<AmountKind, string> = {
  expense: 'text-negative',
  income: 'text-success',
  refund: 'text-chart-5',
  transfer: 'text-chart-4',
  adjustment: 'text-muted-foreground',
  neutral: 'text-foreground',
  inherit: '',
};

export function amountKindClass(kind: AmountKind = 'neutral'): string {
  return AMOUNT_KIND_CLASS[kind];
}

/**
 * The stripe at the right edge of a money row, per kind. A row's amount is plain
 * text; this is where its type shows. Refunds keep their own purple, as on iOS:
 * money back is not income.
 */
export const STRIPE_CLASS: Record<AmountKind, string> = {
  expense: 'bg-negative',
  income: 'bg-success',
  refund: 'bg-chart-5',
  transfer: 'bg-chart-4',
  adjustment: 'bg-muted-foreground',
  neutral: 'bg-border',
  inherit: 'bg-border',
};

/**
 * A stored transaction kind → the grammar above. Unknown or missing kinds
 * (legacy rows, pre-hydration seeds) fall back to the value's sign.
 */
export function amountKindFor(kind: string | null | undefined, value: number): AmountKind {
  switch (kind) {
    case 'expense':
      return 'expense';
    case 'income':
      return 'income';
    case 'refund':
      return 'refund';
    case 'transfer':
    case 'interledger':
      return 'transfer';
    case 'adjustment':
      return 'adjustment';
    default:
      return value < 0 ? 'expense' : value > 0 ? 'income' : 'neutral';
  }
}

/**
 * The sign a figure shows: '−' for a negative value always, '+' for a
 * positive only when `signed`, and nothing for zero (zero is never signed).
 */
export function amountSign(value: number, signed = false): '' | '+' | '−' {
  if (value < 0) return '−';
  if (value > 0 && signed) return '+';
  return '';
}

/**
 * Whether a positive figure should carry '+': only when the caller asked and
 * the value is not zero. Amount uses this, so the zero rule is the tested one.
 */
export function wantsSigned(value: number, signed = false): boolean {
  return amountSign(value, signed) === '+';
}

export interface FormatAmountOptions {
  /** The amount's own currency — no conversion happens here. */
  currency: string;
  signed?: boolean;
  privacy?: boolean;
}

/**
 * Format an amount already denominated in `currency`, masked in privacy mode.
 * The currency formatter carries the sign (see fmtNative), so callers must not
 * prepend one as well.
 */
export function formatAmount(value: number, { currency, signed, privacy }: FormatAmountOptions): string {
  if (privacy) return MONEY_MASK;
  // Zero is never signed, even when the caller asks for signs: fmtNative only
  // special-cases negatives, so it would otherwise print "+$0.00".
  return fmtNative(value, currency, { signed: signed && value !== 0 });
}

/**
 * A figure for a calendar's small cell: no symbol, no sign, and cents only when there
 * are any ("1,850", "9.99"). Exact, as on iOS (`displayExactBase`).
 */
export function plainAmount(value: number, currency: string): string {
  const { locale } = CURRENCIES[currency as keyof typeof CURRENCIES] ?? CURRENCIES.USD;
  const exact = roundToMinorUnits(Math.abs(value), currency);
  const digits = Number.isInteger(exact) ? 0 : minorUnits(currency);
  return exact.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** The same to three figures ("1.85K"), where the cell has no room for all of it. */
export function plainAmountShort(value: number): string {
  return Math.abs(value).toLocaleString('en-US', { notation: 'compact', maximumSignificantDigits: 3 });
}
