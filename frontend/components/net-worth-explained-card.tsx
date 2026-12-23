'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { InsightsPanel, NothingToShow, useInsights, usePeriod, type InsightsCardProps } from '@/components/insights-panel';
import { MoneyChart } from '@/components/primitives';
import { NoRateNote } from '@/components/no-rate-note';
import { useMoney } from '@/components/use-money';
import { accountsWithoutRate, netWorthExplained } from '@/shared/select';

/** DE §10.7: what moved net worth, month by month. Each month of the page's period is
 *  split by {@link netWorthExplained} into income, spending, single-sided transfers,
 *  adjustments, money moved to or from another ledger (#904), and what exchange rates
 *  left over; what added to net worth stands above zero, what took from it below. Income and spending
 *  are always named, the rest only when the period has some. */
export function NetWorthExplainedCard({ months }: InsightsCardProps) {
  const t = useTranslations('insights');
  const { transactions, accounts, ledgerId, base, month } = useInsights();
  const { toBase, hasRate } = useMoney();
  const { points, period } = usePeriod(months);
  const rows = useMemo(() => {
    // An account the total can't value is left out with its transactions.
    const unrated = new Set(accountsWithoutRate(accounts, ledgerId, hasRate));
    return netWorthExplained(transactions, accounts.filter((a) => !unrated.has(a)), ledgerId, month, months, toBase, base);
  }, [transactions, accounts, ledgerId, month, months, toBase, hasRate, base]);
  // The colours of lib/amount.ts, where a kind has one.
  const all = [
    { key: 'income', color: 'var(--success)', values: rows.map((r) => r.income) },
    { key: 'expense', color: 'var(--negative)', values: rows.map((r) => -r.expense) },
    { key: 'transfer', color: 'var(--chart-4)', values: rows.map((r) => r.transfer ?? 0) },
    { key: 'adjustment', color: 'var(--muted-foreground)', values: rows.map((r) => r.adjustment) },
    { key: 'fx', color: 'var(--chart-3)', values: rows.map((r) => r.fx) },
    { key: 'interledger', color: 'var(--chart-5)', values: rows.map((r) => r.interledger) },
  ];
  const moved = all.some((s) => s.values.some((v) => v !== 0));
  return (
    <InsightsPanel id="netWorthExplained" period={period}>
      {moved ? (
        <MoneyChart
          kind="stacked"
          label={t('cards.netWorthExplained')}
          points={points}
          series={all
            .filter((s) => s.key === 'income' || s.key === 'expense' || s.values.some((v) => v !== 0))
            .map((s) => ({ ...s, label: t(`netWorthExplained.${s.key}`) }))}
          total={{ label: t('net'), values: rows.map((r) => r.net) }}
        />
      ) : <NothingToShow>{t('nothingInOrOut', { period })}</NothingToShow>}
      <NoRateNote ledgerId={ledgerId} base={base} className="mt-3" />
    </InsightsPanel>
  );
}
