'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useMoney } from '@/components/use-money';
import { budgetDaysLeft, budgetPeriod, budgetPhase } from '@/lib/budgets/summary';
import type { BudgetRow } from '@/lib/db/domain/budgets/types';
import type { BudgetProgress, CycleWindow } from '@/lib/select';

const day = (ymd: string, locale: string) =>
  new Date(`${ymd.slice(0, 10)}T12:00:00Z`).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

export const slashes = (ymd: string) => ymd.replace(/-/g, '/');

/** From when to when a period runs. One with a turnover time stops during its last
 *  day, so it is said with the time. */
export const windowLabel = ({ from, to, fromTime, toTime }: CycleWindow) =>
  [slashes(from), fromTime].filter(Boolean).join(' ') + ' – ' + [slashes(to), toTime].filter(Boolean).join(' ');

/** What the list, the budget page and its header all say about a budget. */
export function useBudgetWords() {
  const t = useTranslations('budgets.card');
  const locale = useLocale();
  const { fmt } = useMoney();
  return {
    /** What is left of it, or how far over it is. */
    left: (b: Pick<BudgetRow, 'type'>, p: Pick<BudgetProgress, 'remaining' | 'over'>) =>
      b.type === 'income'
        ? p.remaining > 0 ? t('toGo', { amount: fmt(p.remaining) }) : t('reached')
        : p.over
          ? t('over', { amount: fmt(-p.remaining) })
          : t('left', { amount: fmt(p.remaining) }),
    /** Monthly, One-time; for income, that it is an income goal. */
    period: (b: BudgetRow) => {
      const period = t(`periods.${budgetPeriod(b)}`);
      if (b.type !== 'income') return period;
      return b.isRecurring ? t('incomeEvery', { period }) : t('incomeGoal');
    },
    /** How long it still runs. Null for one that has no end. */
    time: (b: BudgetRow, window: CycleWindow, today: string) => {
      const phase = budgetPhase(b, today);
      if (phase === 'upcoming') return t('starts', { date: day(b.startDate, locale) });
      if (phase === 'ended') return t('ended', { date: day(b.endDate!, locale) });
      return b.isRecurring || b.endDate ? t('daysLeft', { days: budgetDaysLeft(window, today) }) : null;
    },
  };
}
