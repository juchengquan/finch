'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Amount } from '@/components/ui/amount';
import { SectionHeader } from '@/components/ui/section-header';
import { monthHeading, type MonthSection } from '@/lib/select';

/** The heading over a month of transactions: its name, then what came in and what
 *  went out. Pass `currency` when the totals are in an account's own currency;
 *  without it they are the ledger's, shown in the display currency (see
 *  `monthFeed`). Either way it is the currency of the rows below. */
export function MonthHeader({
  month,
  moneyIn,
  moneyOut,
  currency,
}: Omit<MonthSection, 'txns'> & { currency?: string }) {
  const t = useTranslations('monthHeader');
  const locale = useLocale();
  return (
    <SectionHeader
      // Where both don't fit, the figures go under the name rather than cut it.
      className="flex-wrap gap-y-0.5"
      title={monthHeading(month, locale)}
      figure={
        <span className="flex items-center gap-2.5 whitespace-nowrap">
          <span>
            <span className="sr-only">{t('in')} </span>
            <Amount value={moneyIn} currency={currency} kind={moneyIn ? 'income' : 'inherit'} signed />
          </span>
          <span>
            <span className="sr-only">{t('out')} </span>
            <Amount value={moneyOut} currency={currency} kind={moneyOut ? 'expense' : 'inherit'} />
          </span>
        </span>
      }
    />
  );
}
