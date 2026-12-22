'use client';

import { useTranslations } from 'next-intl';
import { InsightsPanel, NothingToShow, useInsights, type InsightsCardProps } from '@/components/insights-panel';
import { useLookups } from '@/components/use-lookups';
import { useMoney } from '@/components/use-money';
import { monthRange } from '@/lib/month-label';
import { whatIfBaseline } from '@/lib/select';
import { cn } from '@/lib/utils';

/** Interactive hypotheticals over the trailing-months baseline: drag a
 *  category's slider to a % cut and see the monthly/annual savings plus the
 *  effect on the average monthly net. Nothing is saved. */
export function WhatIfCard({ cuts, onCuts }: InsightsCardProps) {
  const { transactions, ledgerId, month, locale } = useInsights();
  const { catById } = useLookups();
  const { fmt, short } = useMoney();
  const t = useTranslations('insights.whatIf');
  const baseline = whatIfBaseline(transactions, ledgerId, month);
  if (!baseline) return <InsightsPanel id="whatIf" period=""><NothingToShow>{t('empty')}</NothingToShow></InsightsPanel>;

  const rows = baseline.categories.map((c) => {
    const { name, color } = catById(c.categoryId);
    return { ...c, name, color: color ?? 'var(--muted-foreground)', pct: cuts[c.categoryId] ?? 0 };
  });
  const monthlySave = rows.reduce((s, r) => s + (r.avgMonthly * r.pct) / 100, 0);
  const hasCuts = monthlySave > 0;
  const netBefore = baseline.avgIncome - baseline.avgSpend;
  const netAfter = netBefore + monthlySave;

  return (
    <InsightsPanel id="whatIf" period={monthRange(baseline.months[0], baseline.months[baseline.months.length - 1], locale)}>
      <p className="text-muted-foreground mb-3 text-[13px]">{baseline.months[0] === month ? t('subtitleThisMonth') : t('subtitle', { count: baseline.months.length })}</p>

      <div className="space-y-2.5">
        {rows.map((r) => {
          const save = (r.avgMonthly * r.pct) / 100;
          return (
            <div key={r.categoryId}>
              <div className="mb-1 flex items-baseline gap-2 text-[13px]">
                <span aria-hidden className="size-2 shrink-0 self-center rounded-full" style={{ background: r.color }} />
                <span className="flex-1 truncate">{r.name}</span>
                <span className="text-muted-foreground text-xs tabular-nums">
                  {t('avgPerMonth', { amount: short(r.avgMonthly) })}
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={r.pct}
                  aria-label={t('sliderAria', { category: r.name })}
                  aria-valuetext={r.pct > 0 ? t('rowSaves', { pct: r.pct, amount: short(save) }) : '0%'}
                  onChange={(e) => onCuts({ ...cuts, [r.categoryId]: Number(e.target.value) })}
                  className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-secondary accent-[var(--primary)]"
                  style={{ accentColor: 'var(--primary)' }}
                />
                <span
                  className={cn(
                    'w-24 text-right text-xs tabular-nums',
                    r.pct > 0 ? 'text-success' : 'text-muted-foreground',
                  )}
                >
                  {r.pct > 0 ? t('rowSaves', { pct: r.pct, amount: short(save) }) : t('rowIdle')}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <div className="border-border mt-3 border-t pt-3">
        {hasCuts ? (
          <>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-2xl font-semibold tracking-tight">{fmt(monthlySave * 12)}</span>
              <span className="text-muted-foreground text-xs">{t('perYear')}</span>
              <span className="bg-success/10 text-success rounded-full px-2 py-0.5 text-xs font-medium">
                {t('perMonthChip', { amount: short(monthlySave) })}
              </span>
              <button
                type="button"
                onClick={() => onCuts({})}
                className="text-muted-foreground focus-ring ml-auto cursor-pointer text-xs underline-offset-2 outline-none hover:underline"
              >
                {t('reset')}
              </button>
            </div>
            {baseline.avgIncome > 0 && (
              <p className="text-muted-foreground mt-1.5 text-xs">
                {t('netChange', { before: fmt(netBefore), after: fmt(netAfter) })}
              </p>
            )}
          </>
        ) : (
          <p className="text-muted-foreground text-[13px]">{t('prompt')}</p>
        )}
      </div>
    </InsightsPanel>
  );
}
