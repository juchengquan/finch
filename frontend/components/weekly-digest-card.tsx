'use client';

import { useTranslations } from 'next-intl';
import { InsightsPanel, NothingToShow, useInsights } from '@/components/insights-panel';
import { useLookups } from '@/components/use-lookups';
import { cn } from '@/lib/utils';
import { useMoney } from '@/components/use-money';
import { dayRange } from '@/lib/month-label';
import { weeklyDigest } from '@/lib/select';

/** Sunday-night recap: the last full week's spending against the week before and a
 *  typical one, its top categories, and the biggest single hit. */
export function WeeklyDigestCard() {
  const { transactions, ledgerId, today, locale } = useInsights();
  const { catById } = useLookups();
  const { fmt, short } = useMoney();
  const t = useTranslations('weeklyDigest');
  const digest = weeklyDigest(transactions, ledgerId, today);
  if (!digest) return <InsightsPanel id="weeklyDigest" period=""><NothingToShow>{t('empty')}</NothingToShow></InsightsPanel>;

  const { spent, income, net, vsPrevPct, vsAvgPct, avgSpent, topCategories, biggestExpense, txCount } = digest;
  const pctChip = (pct: number, label: string) => {
    const up = pct > 0;
    return (
      <span
        className={cn(
          'rounded-full px-2 py-0.5 text-xs font-medium',
          up ? 'bg-negative/10 text-negative' : 'bg-success/10 text-success',
        )}
      >
        {up ? '↑' : '↓'} {Math.abs(Math.round(pct * 100))}% {label}
      </span>
    );
  };

  return (
    <InsightsPanel id="weeklyDigest" period={dayRange(digest.weekStart, digest.weekEnd, locale)}>
      <div className="mb-3 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span className="text-2xl font-semibold tracking-tight tabular-nums">{fmt(spent)}</span>
        <span className="text-muted-foreground text-[13px]">{t('spent')}</span>
        {vsPrevPct != null && pctChip(vsPrevPct, t('vsLastWeek'))}
      </div>

      <div className="text-muted-foreground mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span>{t('txnsCount', { count: txCount })}</span>
        {income > 0 && <span className="text-success">{t('incomeChip', { amount: short(income) })}</span>}
        <span className={cn(net >= 0 ? 'text-success' : 'text-warning')}>
          {net >= 0 ? t('netPositive', { amount: short(Math.abs(net)) }) : t('netNegative', { amount: short(Math.abs(net)) })}
        </span>
        {vsAvgPct != null && <span>{t('vsTypical', { amount: short(avgSpent) })}</span>}
      </div>

      {topCategories.length > 0 && (
        <div className="border-border border-t pt-3">
          <div className="text-muted-foreground mb-2 text-[13px] font-medium">{t('topCategories')}</div>
          <div className="space-y-1.5">
            {topCategories.map((c) => {
              const cat = catById(c.categoryId);
              const color = cat.color ?? 'var(--muted-foreground)';
              return (
                <div key={c.categoryId} className="flex items-baseline gap-2">
                  <span aria-hidden className="size-2 shrink-0 self-center rounded-full" style={{ background: color }} />
                  <span className="flex-1 truncate text-sm">{cat.name}</span>
                  <span className="text-sm tabular-nums">{short(c.amount)}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {biggestExpense && (
        <div className="border-border mt-3 flex items-baseline gap-1.5 border-t pt-3 text-[13px]">
          <span className="text-muted-foreground">{t('biggestHit')}</span>
          <span className="flex-1 truncate">{biggestExpense.merchant}</span>
          <span className="tabular-nums">{short(biggestExpense.amount)}</span>
        </div>
      )}
    </InsightsPanel>
  );
}
