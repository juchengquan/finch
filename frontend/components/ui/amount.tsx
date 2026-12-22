'use client';

import type { CSSProperties } from 'react';
import { useMoney } from '@/components/use-money';
import { amountKindClass, formatAmount, wantsSigned, type AmountKind } from '@/lib/amount';
import { cn } from '@/lib/utils';

export interface AmountProps {
  /**
   * An amount in the active ledger's base currency. It is converted to the
   * display currency and formatted through useMoney, so privacy mode masks it.
   */
  value: number;
  /**
   * What the figure means (expense / income / refund / transfer / adjustment /
   * neutral / inherit). Defaults to neutral. `inherit` adds no colour, for a
   * hero card that supplies its own text colour.
   */
  kind?: AmountKind;
  /** Show '+' on positive figures. Negatives always show '−'; zero never signs. */
  signed?: boolean;
  /**
   * Format in this currency instead of converting to the display currency
   * (e.g. an FX row or an account's own-currency balance).
   */
  currency?: string;
  className?: string;
  style?: CSSProperties;
}

/**
 * The one way to print a money figure: sign from the value, colour from the
 * kind's meaning, digits of equal width so columns line up, privacy masking at
 * the formatter. In a row leave it neutral and let MoneyRow's stripe say the
 * type; colour is for totals (money in, money out).
 * `Money` in components/primitives.tsx stays for existing callers; new and
 * migrated call sites use `Amount`.
 *
 * The sign and currency rules are the pure, tested helpers in lib/amount.ts
 * (wantsSigned / formatAmount); this component only supplies the context.
 */
export function Amount({
  value,
  kind = 'neutral',
  signed,
  currency,
  className,
  style,
}: AmountProps) {
  const { fmt, privacy } = useMoney();
  const sign = wantsSigned(value, signed);
  const text = currency
    ? formatAmount(value, { currency, signed: sign, privacy })
    : fmt(value, { signed: sign });

  return (
    <span
      className={cn('tabular-nums', amountKindClass(kind), className)}
      style={style}
    >
      {text}
    </span>
  );
}
