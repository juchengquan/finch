'use client';

import { useMemo, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Card } from '@/components/ui/list-card';
import { useLedger } from '@/components/ledger-provider';
import { useToday } from '@/components/use-today';
import { useFinanceStore } from '@/lib/store';
import type { InsightsCardId } from '@/lib/insights-layout';
import { monthRange, monthShort, monthYear } from '@/lib/month-label';
import { currentMonth, monthsBack } from '@/shared/select';

export interface InsightsCardProps {
  /** The page's period, in months, this one included. A card that looks at something
   *  else says so in its `period`. */
  months: number;
  /** Go to the Breakdown view. */
  onBreakdown: () => void;
  /** What if…'s cuts, in percent by category. The page holds them: a card starts over
   *  when it changes columns, or while Breakdown is open. */
  cuts: Record<string, number>;
  onCuts: (cuts: Record<string, number>) => void;
}

/** One Insights card: its name, the time it covers, and its content. */
export function InsightsPanel({ id, period, children }: { id: InsightsCardId; period: ReactNode; children: ReactNode }) {
  const t = useTranslations('insights.cards');
  return (
    <Card data-card={id}>
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="text-[15px] font-semibold">{t(id)}</h2>
        <span className="text-muted-foreground text-right text-xs">{period}</span>
      </div>
      {children}
    </Card>
  );
}

/** What a card says when it has nothing to count. */
export function NothingToShow({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground py-2 text-[13px]">{children}</p>;
}

/** What every card reads: the ledger, and the month and day it is. */
export function useInsights() {
  const { active, activeId } = useLedger();
  const transactions = useFinanceStore((s) => s.transactions);
  const accounts = useFinanceStore((s) => s.accounts);
  const locale = useLocale();
  // The user's own day. Until it is known (hydration) the last recorded month stands in.
  const day = useToday();
  const month = day ? day.slice(0, 7) : currentMonth(transactions, activeId);
  return {
    transactions, accounts, ledgerId: activeId, base: active.base, locale, month,
    today: day ?? (month && `${month}-01`),
    monthName: month && monthYear(month, locale),
  };
}

/** The months of the page's period, ready for a MoneyChart, and their name. */
export function usePeriod(months: number) {
  const { month, locale } = useInsights();
  return useMemo(() => {
    const keys = monthsBack(month, months);
    return {
      points: keys.map((key) => ({ key, tick: monthShort(key, locale), name: monthYear(key, locale) })),
      period: keys.length ? monthRange(keys[0], keys[keys.length - 1], locale) : '',
    };
  }, [month, months, locale]);
}
