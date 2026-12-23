'use client';

import type { ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Amount } from '@/components/ui/amount';
import { SectionHeader } from '@/components/ui/section-header';
import { roundSum } from '@/shared/round';
import { monthHeading, type MonthSection } from '@/shared/select';

interface MonthTotals extends Omit<MonthSection, 'txns' | 'month'> {
  currency?: string;
  /** Put what is left of the two before them, for a list of every account. */
  net?: boolean;
}

/** What came in over a month and what went out. */
export function MonthFigures({ moneyIn, moneyOut, currency, net }: MonthTotals) {
  const t = useTranslations('monthHeader');
  const total = roundSum(moneyIn + moneyOut);
  const figure = (name: string, amount: ReactNode) => (
    <span>
      <span className="sr-only">{name} </span>
      {amount}
    </span>
  );
  return (
    <span className="flex items-center gap-2.5 whitespace-nowrap tabular-nums">
      {net && figure(t('net'), <Amount value={total} currency={currency} kind="inherit" signed />)}
      {figure(t('in'), <Amount value={moneyIn} currency={currency} kind={moneyIn ? 'income' : 'inherit'} signed />)}
      {figure(t('out'), <Amount value={moneyOut} currency={currency} kind={moneyOut ? 'expense' : 'inherit'} />)}
    </span>
  );
}

/** The heading over a month of transactions: its name, then what came in and what
 *  went out. Pass `currency` when the totals are in an account's own currency;
 *  without it they are the ledger's, shown in the display currency (see
 *  `monthFeed`). Either way it is the currency of the rows below. */
export function MonthHeader({ month, ...totals }: { month: string } & MonthTotals) {
  const locale = useLocale();
  return (
    <SectionHeader
      // Where both don't fit, the figures go under the name rather than cut it.
      className="flex-wrap gap-y-0.5"
      title={monthHeading(month, locale)}
      figure={<MonthFigures {...totals} />}
    />
  );
}
