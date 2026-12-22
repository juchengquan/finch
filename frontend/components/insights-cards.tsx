'use client';

import { useId, useMemo, type ComponentType } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowD, ArrowU, Calendar, Check, Chev, Doc, Fork, Sparkle, Tag } from '@/components/icons';
import { InsightsPanel, NothingToShow, useInsights, usePeriod, type InsightsCardProps } from '@/components/insights-panel';
import { NetWorthByTypeCard } from '@/components/net-worth-by-type-card';
import { NetWorthExplainedCard } from '@/components/net-worth-explained-card';
import { BarList, CalendarHeatmap, MoneyChart, Ring, Sankey, type BarListRow } from '@/components/primitives';
import { AprVsMay } from '@/components/ui/apr-vs-may';
import { Amount } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/list-card';
import { useLookups } from '@/components/use-lookups';
import { useMediaQuery } from '@/components/use-media-query';
import { NoRateNote } from '@/components/no-rate-note';
import { useMoney } from '@/components/use-money';
import { useStored } from '@/components/use-stored';
import { WeeklyDigestCard } from '@/components/weekly-digest-card';
import { WhatIfCard } from '@/components/what-if-card';
import { useFinanceStore } from '@/lib/store';
import { generateInsights, type Insight } from '@/lib/insights';
import { WIDE_QUERY, type InsightsCardId } from '@/lib/insights-layout';
import { dayName, monthRange, monthShort } from '@/lib/month-label';
import { roundTo } from '@/lib/round';
import {
  accountsWithoutRate, dailySpending, incomeCategoryFlow, monthForecast, monthlyCashflow, monthlySpending, netWorthByMonth, prevMonth,
  savingsRate, spendingByCategory, topCategoryDeltas, UNCATEGORIZED,
} from '@/lib/select';
import { cn } from '@/lib/utils';

const TONE: Record<Insight['tone'], string> = {
  pos: 'bg-success/10 text-success',
  warn: 'bg-warning/10 text-warning',
  neut: 'bg-primary/10 text-primary',
};
const TIP_ICON: Record<string, typeof ArrowD | undefined> = {
  'arrow-d': ArrowD, 'arrow-u': ArrowU, doc: Doc, fork: Fork, sparkle: Sparkle, calendar: Calendar, tag: Tag, check: Check,
};

/** What stands out, most pressing first. Folded, it shows the first one. */
function HighlightsCard() {
  const t = useTranslations('insights');
  const tTip = useTranslations('insightCards');
  const { transactions, accounts, ledgerId, base, month, today, monthName } = useInsights();
  const categories = useFinanceStore((s) => s.categories);
  const budgets = useFinanceStore((s) => s.budgets);
  const { fmt } = useMoney();
  const listId = useId();
  const wide = useMediaQuery(WIDE_QUERY);
  const [stored, setStored] = useStored('localStorage', 'finch.insights.highlightsExpanded');
  const open = stored ? stored === '1' : !!wide;

  const tips = generateInsights({
    transactions, accounts, ledgerId, month, today, currency: base,
    categories: categories.filter((c) => c.ledgerId === ledgerId),
    budgets,
    goals: budgets
      .filter((b) => b.ledgerId === ledgerId && b.type === 'income')
      .map((b) => ({ id: b.id, name: b.name, target: b.amount, saved: b.saved })),
    fmt: (n) => fmt(n),
    weekdayName: (d) => tTip(`weekdays.${d}`),
  });
  const more = tips.length > 1;
  const title = <span className="text-[15px] font-semibold">{t('cards.tips')}</span>;

  return (
    <Card data-card="tips">
      <h2 className={cn(!more && 'mb-3')}>
        {more ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setStored(open ? '0' : '1')}
            className="focus-visible:ring-ring/60 -mx-2 -mt-2 mb-1 flex min-h-10 w-[calc(100%+1rem)] cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-2"
          >
            {title}
            <span className="bg-secondary text-muted-foreground rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums">{tips.length}</span>
            <Chev size={16} aria-hidden className={cn('text-muted-foreground ml-auto transition-transform duration-200', open && 'rotate-90')} />
          </button>
        ) : title}
      </h2>
      {tips.length === 0 ? (
        <NothingToShow>{t('insightsEmpty')}</NothingToShow>
      ) : (
        <ul id={listId} className="flex flex-col gap-3.5">
          {(open ? tips : tips.slice(0, 1)).map((tip) => {
            const Icon = TIP_ICON[tip.icon] ?? Doc;
            const span = tip.span === 'month' ? monthName : tip.span === 'all' ? t('allTime') : null;
            return (
              <li key={tip.title.key} className="flex gap-3">
                <span aria-hidden className={cn('flex size-8 shrink-0 items-center justify-center rounded-full', TONE[tip.tone])}>
                  <Icon size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm leading-5 font-medium">{tTip(tip.title.key, tip.title.params)}</div>
                  <div className="text-muted-foreground text-[13px] leading-5">
                    {span && `${span} · `}{tTip(tip.body.key, tip.body.params)}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function MonthlySpendingCard({ months }: InsightsCardProps) {
  const t = useTranslations('insights');
  const { transactions, ledgerId, month } = useInsights();
  const { points, period } = usePeriod(months);
  const values = monthlySpending(transactions, ledgerId, month, months).map((p) => p.v);
  return (
    <InsightsPanel id="monthlySpending" period={period}>
      {values.some((v) => v !== 0) ? (
        <MoneyChart label={t('cards.monthlySpending')} points={points} series={[{ key: 'spent', label: t('spent'), color: 'var(--primary)', values }]} />
      ) : <NothingToShow>{t('noSpending', { period })}</NothingToShow>}
    </InsightsPanel>
  );
}

function MonthlyIncomeCard({ months }: InsightsCardProps) {
  const t = useTranslations('insights');
  const { transactions, ledgerId, month } = useInsights();
  const { points, period } = usePeriod(months);
  const values = monthlyCashflow(transactions, ledgerId, month, months).map((p) => p.inc);
  return (
    <InsightsPanel id="monthlyIncome" period={period}>
      {values.some((v) => v !== 0) ? (
        <MoneyChart label={t('cards.monthlyIncome')} points={points} series={[{ key: 'income', label: t('income'), color: 'var(--success)', values }]} />
      ) : <NothingToShow>{t('noIncome', { period })}</NothingToShow>}
    </InsightsPanel>
  );
}

function CashflowCard({ months }: InsightsCardProps) {
  const t = useTranslations('insights');
  const { transactions, ledgerId, month } = useInsights();
  const { points, period } = usePeriod(months);
  const flow = monthlyCashflow(transactions, ledgerId, month, months);
  return (
    <InsightsPanel id="cashflow" period={period}>
      {flow.some((p) => p.inc !== 0 || p.exp !== 0) ? (
        <MoneyChart
          label={t('cards.cashflow')}
          points={points}
          series={[
            { key: 'income', label: t('income'), color: 'var(--success)', values: flow.map((p) => p.inc) },
            { key: 'spent', label: t('spent'), color: 'var(--negative)', values: flow.map((p) => p.exp) },
          ]}
          total={{ label: t('net'), values: flow.map((p) => p.inc - p.exp) }}
        />
      ) : <NothingToShow>{t('nothingInOrOut', { period })}</NothingToShow>}
    </InsightsPanel>
  );
}

function NetWorthCard({ months }: InsightsCardProps) {
  const t = useTranslations('insights');
  const { transactions, accounts, ledgerId, base, month } = useInsights();
  const { toBase, hasRate } = useMoney();
  const { points, period } = usePeriod(months);
  // An account the total can't value is left out with its transactions.
  const unrated = new Set(accountsWithoutRate(accounts, ledgerId, hasRate));
  const values = netWorthByMonth(transactions, accounts.filter((a) => !unrated.has(a)), ledgerId, month, months, toBase, base).map((p) => p.v);
  return (
    <InsightsPanel id="netWorth" period={period}>
      {values.some((v) => v !== 0) ? (
        <MoneyChart kind="line" label={t('cards.netWorth')} points={points} series={[{ key: 'netWorth', label: t('cards.netWorth'), color: 'var(--primary)', values }]} />
      ) : <NothingToShow>{t('noBalances')}</NothingToShow>}
      <NoRateNote ledgerId={ledgerId} base={base} className="mt-3" />
    </InsightsPanel>
  );
}

function SavingsRateCard() {
  const t = useTranslations('insights');
  const { transactions, ledgerId, month, monthName } = useInsights();
  const { income, spent, rate } = savingsRate(transactions, ledgerId, month);
  const pct = rate === null ? 0 : roundTo(rate * 100, 0);
  const kept = rate !== null && rate >= 0;
  return (
    <InsightsPanel id="savingsRate" period={monthName}>
      {rate === null ? (
        <NothingToShow>{t('noIncome', { period: monthName })}</NothingToShow>
      ) : (
        <div className="flex items-center gap-4">
          <Ring size={64} stroke={6} value={Math.max(0, rate * 100)} color={kept ? 'var(--success)' : 'var(--warning)'}>
            <span className="text-[13px] font-semibold tabular-nums">{pct < 0 ? `−${-pct}` : pct}%</span>
          </Ring>
          <div className="min-w-0">
            <div className="text-sm">{t(kept ? 'savingsRate.saved' : 'savingsRate.overspent', { month: monthName })}</div>
            <div className="text-muted-foreground mt-1 flex flex-wrap gap-x-3 text-[13px]">
              <span className="whitespace-nowrap">{t('income')} <Amount value={income} kind="inherit" /></span>
              <span className="whitespace-nowrap">{t('spent')} <Amount value={spent} kind="inherit" /></span>
            </div>
          </div>
        </div>
      )}
    </InsightsPanel>
  );
}

/** A share as people say it: a part too small to round to 1% is still something. */
export const sharePct = (share: number): string => (share > 0 && share < 0.005 ? '<1%' : `${Math.round(share * 100)}%`);

const TOP_CATEGORIES = 6;
/** For what is not a category of its own: a grey that stays behind the named ones. */
const REST = 'color-mix(in oklab, var(--muted-foreground) 55%, var(--card))';

function CategoryBreakdownCard({ onBreakdown }: InsightsCardProps) {
  const t = useTranslations('insights');
  const { transactions, ledgerId, month, monthName } = useInsights();
  const { catById } = useLookups();
  const { total, rows } = spendingByCategory(transactions, ledgerId, month);
  // One more is shown as itself: "1 other" would take the same room.
  const top = rows.length === TOP_CATEGORIES + 1 ? rows : rows.slice(0, TOP_CATEGORIES);
  const rest = rows.slice(top.length);
  const list: BarListRow[] = top.map((r) => {
    const { name, color } = catById(r.categoryId);
    return {
      key: r.categoryId ?? '', name, value: r.spent, color: color ?? REST,
      note: r.share === null ? t('refunded') : sharePct(r.share), figure: <Amount value={r.spent} />,
    };
  });
  if (rest.length) {
    const spent = rest.reduce((s, r) => s + r.spent, 0);
    const share = rest.reduce((s, r) => s + (r.share ?? 0), 0);
    list.push({
      key: 'rest', name: t('otherCategories', { count: rest.length }), value: spent, color: REST,
      note: sharePct(share), figure: <Amount value={spent} />,
    });
  }
  return (
    <InsightsPanel id="categoryBreakdown" period={monthName}>
      {rows.length === 0 ? (
        <NothingToShow>{t('noSpending', { period: monthName })}</NothingToShow>
      ) : (
        <>
          <div className="text-muted-foreground mb-3 text-[13px]">
            {t('spent')} <Amount value={total} className="text-foreground ml-1 text-[15px] font-semibold" />
          </div>
          <BarList rows={list} />
          <Button variant="ghost" size="sm" className="text-primary mt-3 -mb-1 -ml-3" onClick={onBreakdown}>
            {t('seeBreakdown')}
          </Button>
        </>
      )}
    </InsightsPanel>
  );
}

function ForecastCard() {
  const t = useTranslations('insights');
  const { transactions, accounts, ledgerId, base, month, today, locale, monthName } = useInsights();
  const scheduled = useFinanceStore((s) => s.scheduled);
  const rates = useFinanceStore((s) => s.exchangeRates);
  const { fmt } = useMoney();
  const f = monthForecast(transactions, scheduled, ledgerId, month, today, base, { accounts, rates });
  if (!f) return <InsightsPanel id="forecast" period=""><NothingToShow>{t('insightsEmpty')}</NothingToShow></InsightsPanel>;

  const previous = prevMonth(month);
  const before = monthlySpending(transactions, ledgerId, previous, 1)[0].v;
  const change = before > 0 ? roundTo(((f.projected - before) / before) * 100, 0) : null;
  const parts = [
    { key: 'spentSoFar', value: f.mtdSpent, color: 'var(--primary)' },
    { key: 'runRateRest', value: f.unscheduledRest, color: REST },
    { key: 'scheduled', value: f.scheduledRest, color: 'var(--warning)' },
  ];
  const whole = parts.reduce((s, p) => s + Math.max(0, p.value), 0);
  return (
    <InsightsPanel id="forecast" period={`${monthName} · ${t('forecast.daysLeft', { count: f.daysRemaining })}`}>
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span className="text-2xl font-semibold tracking-tight tabular-nums">{fmt(f.projected)}</span>
        <span className="text-muted-foreground text-[13px]">{t('forecast.projected')}</span>
        {change !== null && change !== 0 && (
          <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', change > 0 ? 'bg-negative/10 text-negative' : 'bg-success/10 text-success')}>
            {t('forecast.vsPrev', { dir: change > 0 ? '↑' : '↓', pct: Math.abs(change), month: monthShort(previous, locale) })}
          </span>
        )}
      </div>
      {whole > 0 && (
        <div aria-hidden className="mt-3 flex h-2.5 gap-0.5 overflow-hidden rounded-full">
          {parts.map((p) => p.value > 0 && (
            <span key={p.key} className="min-w-0.5" style={{ width: `${(p.value / whole) * 100}%`, background: p.color }} />
          ))}
        </div>
      )}
      <ul className="mt-3 flex flex-col gap-1.5 text-sm">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-2">
            <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: p.color }} />
            <span className="min-w-0 flex-1">{t(`forecast.${p.key}`)}</span>
            <span className="tabular-nums">{fmt(p.value)}</span>
          </li>
        ))}
      </ul>
      {f.skippedScheduled && (
        <p className="text-warning mt-2 text-xs">
          {t('forecast.skippedScheduled', { names: f.skippedScheduled.map((s) => `${s.name} (${s.currency})`).join(', ') })}
        </p>
      )}
    </InsightsPanel>
  );
}

/** Where the month's income went. */
function IncomeSankeyCard() {
  const t = useTranslations('insights');
  const tCommon = useTranslations('common');
  const { transactions, ledgerId, month, monthName } = useInsights();
  const { catById } = useLookups();
  const { fmt } = useMoney();
  const flow = incomeCategoryFlow(transactions, [], ledgerId, month, TOP_CATEGORIES);
  const parts = flow.categories.map((c) => {
    if (c.id === '__other__') return { id: c.id, name: t('other'), color: REST, value: c.spent };
    if (c.id === UNCATEGORIZED) return { id: c.id, name: tCommon('uncategorized'), color: REST, value: c.spent };
    const { name, color } = catById(c.id);
    return { id: c.id, name, color: color ?? REST, value: c.spent };
  });
  if (flow.saved > 0) parts.push({ id: '__saved__', name: t('incomeFlow.saved'), color: 'var(--success)', value: flow.saved });
  const refunded = (flow.refunded ?? []).map(({ id, back }) => {
    const { name, color } = catById(id === UNCATEGORIZED ? null : id);
    return { id, name, color: color ?? REST, value: back };
  });
  return (
    <InsightsPanel id="incomeSankey" period={monthName}>
      {flow.income <= 0 ? (
        <NothingToShow>{t('noIncome', { period: monthName })}</NothingToShow>
      ) : (
        <>
          <div className="text-muted-foreground mb-3 text-[13px]">
            {t('income')} <Amount value={flow.income} className="text-foreground ml-1 text-[15px] font-semibold" />
          </div>
          <Sankey
            left={[{ name: t('income'), value: flow.income, color: 'var(--success)' }, ...refunded]}
            right={parts}
            width={520}
            height={180}
            className="h-36 w-full"
          />
          <ul className="mt-3 flex flex-col gap-1.5 text-sm">
            {parts.map((p) => (
              <li key={p.id} className="flex items-center gap-2">
                <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: p.color }} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <span className="tabular-nums">{fmt(p.value)}</span>
              </li>
            ))}
            {refunded.map((p) => (
              <li key={p.id} className="flex items-center gap-2">
                <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: p.color }} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <span className="text-muted-foreground text-xs">{t('refunded')}</span>
                <span className="tabular-nums">{fmt(-p.value)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </InsightsPanel>
  );
}

function CategoryDeltasCard() {
  const t = useTranslations('insights');
  const tCommon = useTranslations('common');
  const { transactions, ledgerId, month, locale } = useInsights();
  const categories = useFinanceStore((s) => s.categories);
  const deltas = topCategoryDeltas(
    transactions, ledgerId, month, [...categories, { id: UNCATEGORIZED, name: tCommon('uncategorized') }], 5,
  );
  return (
    <InsightsPanel id="categoryDeltas" period={month && monthRange(prevMonth(month), month, locale)}>
      {deltas.length ? <AprVsMay data={deltas} /> : (
        <NothingToShow>{t('noSpending', { period: month && monthRange(prevMonth(month), month, locale) })}</NothingToShow>
      )}
    </InsightsPanel>
  );
}

const HEATMAP_WEEKS = 12;

function SpendingHeatmapCard() {
  const t = useTranslations('insights');
  const { transactions, ledgerId, today, locale } = useInsights();
  const days = useMemo(() => dailySpending(transactions, ledgerId, today, HEATMAP_WEEKS * 7), [transactions, ledgerId, today]);
  const period = t('lastWeeks', { count: HEATMAP_WEEKS });
  return (
    <InsightsPanel id="spendingHeatmap" period={period}>
      {days.some((d) => d.value > 0) ? (
        <CalendarHeatmap
          label={t('cards.spendingHeatmap')}
          values={days}
          dayName={(date) => dayName(date, locale)}
          monthName={(date) => monthShort(date.slice(0, 7), locale)}
        />
      ) : <NothingToShow>{t('noSpendingRecently', { period })}</NothingToShow>}
    </InsightsPanel>
  );
}

/** What draws each card. A new id in lib/insights-layout.ts doesn't build without one. */
export const INSIGHTS_CARD: Record<InsightsCardId, ComponentType<InsightsCardProps>> = {
  tips: HighlightsCard,
  monthlySpending: MonthlySpendingCard,
  savingsRate: SavingsRateCard,
  netWorth: NetWorthCard,
  categoryBreakdown: CategoryBreakdownCard,
  forecast: ForecastCard,
  cashflow: CashflowCard,
  weeklyDigest: WeeklyDigestCard,
  incomeSankey: IncomeSankeyCard,
  categoryDeltas: CategoryDeltasCard,
  monthlyIncome: MonthlyIncomeCard,
  netWorthExplained: NetWorthExplainedCard,
  netWorthByType: NetWorthByTypeCard,
  spendingHeatmap: SpendingHeatmapCard,
  whatIf: WhatIfCard,
};
