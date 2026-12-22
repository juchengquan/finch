'use client';

import { useTranslations } from 'next-intl';
import { Alert } from '@/components/icons';
import { Amount } from '@/components/ui/amount';
import { BudgetBar } from '@/components/ui/budget-bar';
import { ListCard } from '@/components/ui/list-card';
import { useMoney } from '@/components/use-money';
import { budgetTone, type BudgetSummary } from '@/lib/budgets/summary';
import { cn } from '@/lib/utils';

/** The card over the budgets list: what is left, or how far over, across the budgets
 *  that can be added up; then income goals; then how many budgets it leaves out. */
export function BudgetSummaryCard({ summary }: { summary: BudgetSummary }) {
  const t = useTranslations('budgets.summary');
  const tCard = useTranslations('budgets.card');
  const { fmt } = useMoney();
  const { spending, income, leftOut } = summary;
  const over = spending !== null && spending.remaining < 0;
  const notes = [
    spending !== null && leftOut.spending > 0 &&
      t('otherSpending', { count: leftOut.spending, period: spending.period }) + (leftOut.spendingOver > 0 ? t('otherSpendingOver', { count: leftOut.spendingOver }) : ''),
    leftOut.income > 0 && t('otherIncome', { count: leftOut.income }),
    leftOut.notRunning > 0 && t('notRunning', { count: leftOut.notRunning }),
  ].filter((note) => note !== false);

  return (
    <ListCard data-slot="budget-summary">
      {spending && (
        <div className="px-4 py-3">
          <div className="flex items-center justify-between gap-3 text-[13px]">
            <h2 className="text-muted-foreground">{t(`title.${spending.period}`)}</h2>
            {spending.overCount > 0 && (
              <span className="text-destructive flex shrink-0 items-center gap-1 font-medium">
                <Alert size={14} aria-hidden />
                {t('overCount', { count: spending.overCount })}
              </span>
            )}
          </div>
          <p className={cn('mt-0.5 text-[15px]', over ? 'text-destructive' : 'text-muted-foreground')}>
            {t.rich(over ? 'over' : 'left', {
              amount: () => (
                <Amount value={Math.abs(spending.remaining)} kind="inherit" className={cn('text-[22px] leading-7 font-semibold', !over && 'text-foreground')} />
              ),
            })}
          </p>
          <BudgetBar used={spending.used} base={spending.base} over={over} tone={budgetTone('expense', { pct: spending.pct, over })} className="my-2" />
          <p className="text-muted-foreground text-[13px] tabular-nums">{t('spentOf', { used: fmt(spending.used), base: fmt(spending.base) })}</p>
        </div>
      )}
      {income && (
        <div className="text-muted-foreground flex flex-wrap justify-between gap-x-3 px-4 py-2.5 text-[13px] tabular-nums">
          <h2>{income.period === 'once' ? t('income') : tCard('incomeEvery', { period: tCard(`periods.${income.period}`) })}</h2>
          <p>{t('savedOf', { used: fmt(income.used), base: fmt(income.base) })}</p>
        </div>
      )}
      {notes.length > 0 && (
        <div className="text-muted-foreground px-4 py-2.5 text-[13px]">
          {notes.map((note) => <p key={note}>{note}</p>)}
        </div>
      )}
    </ListCard>
  );
}
