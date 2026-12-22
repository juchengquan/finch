'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Amount } from '@/components/ui/amount';
import { SectionHeader } from '@/components/ui/section-header';
import { monthHeading, type MonthSection } from '@/lib/select';

/** The heading over a month of transactions: its name, then what came in and what
 *  went out. The figures are the ledger's (see `monthFeed`), in the display
 *  currency, whatever currency the rows below are in. */
export function MonthHeader({ month, moneyIn, moneyOut }: Omit<MonthSection, 'txns'>) {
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
            <Amount value={moneyIn} kind={moneyIn ? 'income' : 'inherit'} signed />
          </span>
          <span>
            <span className="sr-only">{t('out')} </span>
            <Amount value={moneyOut} kind={moneyOut ? 'expense' : 'inherit'} />
          </span>
        </span>
      }
    />
  );
}
