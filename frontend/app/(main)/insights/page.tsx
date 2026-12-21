'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Money, BarChart, AreaChart, CalendarHeatmap, Sankey } from '@/components/primitives';
import { MobilePage } from '@/components/mobile-page';
import { PageHeader } from '@/components/ui/page-header';
import { PillGroup } from '@/components/ui/pill-group';
import { PageSkeleton } from '@/components/ui/skeleton';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SearchButton } from '@/components/command-palette';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { MOCK } from '@/lib/data';
import { InsightCard } from '@/components/ui/insight-card';
import { AprVsMay } from '@/components/ui/apr-vs-may';
import { WeeklyDigestCard } from '@/components/weekly-digest-card';
import { WhatIfCard } from '@/components/what-if-card';
import { NetWorthExplainedCard } from '@/components/net-worth-explained-card';
import { NetWorthByTypeCard } from '@/components/net-worth-by-type-card';
import { useLedger } from '@/components/ledger-provider';
import { useHydrated } from '@/components/use-hydrated';
import { useToday } from '@/components/use-today';
import { useMoney } from '@/components/use-money';
import { useBackup } from '@/components/sqlite-backup-provider';
import { useFinanceStore } from '@/lib/store';
import { generateInsights } from '@/lib/insights';
import { categorySpend, currentMonth, prevMonth, monthlySpending, monthlyCashflow, topCategoryDeltas, dailySpending, netWorthByMonth, monthForecast, incomeCategoryFlow, weeklyDigest, whatIfBaseline } from '@/lib/select';
import { cn } from '@/lib/utils';

import type { MonthForecast } from '@/lib/select';

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fullMonth = (ym: string) => (ym ? MONTH_LABELS[Number(ym.slice(5)) - 1] : '');
const formatMonth = (ym: string) => (ym ? `${MONTH_LABELS[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}` : '');

const VIEW_IDS = ['trends', 'breakdown'] as const;
type View = (typeof VIEW_IDS)[number];

// Stacked horizontal bar that visualises the four forecast components
// (mtd / unscheduled / scheduled) at their proportional widths.
function ForecastBar({ forecast }: { forecast: MonthForecast }) {
  const total = forecast.projected;
  if (total <= 0) return null;
  const segs = [
    { v: forecast.mtdSpent, color: 'var(--primary)' },
    { v: forecast.unscheduledRest, color: 'var(--muted-foreground)' },
    { v: forecast.scheduledRest, color: 'var(--warning)' },
  ];
  return (
    <div className="bg-secondary flex h-2.5 w-full overflow-hidden rounded-full">
      {segs.map((s, i) =>
        s.v > 0 ? <span key={i} style={{ width: `${(s.v / total) * 100}%`, background: s.color }} /> : null,
      )}
    </div>
  );
}

const METRIC_IDS = ['spending', 'income', 'cashflow', 'networth'] as const;
type Metric = (typeof METRIC_IDS)[number];

const RANGES = [
  { id: 3, label: '3M' },
  { id: 6, label: '6M' },
  { id: 12, label: '1Y' },
] as const;

export default function InsightsPage() {
  const [view, setView] = useState<View>('trends');
  const [metric, setMetric] = useState<Metric>('spending');
  const [range, setRange] = useState<number>(12);
  const { active, activeId } = useLedger();
  const { fmt, toBase } = useMoney();
  const t = useTranslations('insights');
  const tWeekday = useTranslations('insightCards.weekdays');
  const { downloadCsv } = useBackup();
  const transactions = useFinanceStore((s) => s.transactions);
  const accounts = useFinanceStore((s) => s.accounts);
  const budgets = useFinanceStore((s) => s.budgets);
  const scheduled = useFinanceStore((s) => s.scheduled);
  const exchangeRates = useFinanceStore((s) => s.exchangeRates);
  const storeCategories = useFinanceStore((s) => s.categories);
  const today = useToday();
  const hydrated = useHydrated();

  // The ledger's own expense categories. They used to come from the demo seed,
  // so categories the user created were missing from Insights entirely; the seed
  // now only stands in before the store has loaded.
  const ledgerExpenseCats = useMemo(() => {
    const own = storeCategories
      .filter((c) => c.ledgerId === activeId && c.type === 'expense')
      .map((c) => ({ id: c.id, name: c.name, color: c.color ?? '#9ca3af' }));
    if (storeCategories.length) return own;
    return (MOCK.categories as { id: string; name: string; color?: string; ledger?: string }[])
      .filter((c) => (c.ledger ?? 'personal') === activeId)
      .map((c) => ({ id: c.id, name: c.name, color: c.color ?? '#9ca3af' }));
  }, [storeCategories, activeId]);

  // --- Breakdown view (formerly the Reports page): a month picker + the
  // per-category spend list for the chosen month. The picker is restricted to
  // months that actually have data in the active ledger. ---
  const breakdownMonths = useMemo(() => {
    const set = new Set<string>();
    for (const t of transactions) {
      if ((t.ledgerId ?? 'personal') === activeId) set.add(t.date.slice(0, 7));
    }
    return Array.from(set).sort().reverse();
  }, [transactions, activeId]);
  const [pickedMonth, setPickedMonth] = useState<string>(() => currentMonth(transactions, activeId));
  // The pick is the source of truth; if it falls out of range (ledger switch,
  // data prune) fall back to the latest month with data — at render, no effect.
  const breakdownMonth = breakdownMonths.includes(pickedMonth) ? pickedMonth : (breakdownMonths[0] ?? '');
  const breakdownSpentById = categorySpend(transactions, activeId, breakdownMonth);
  const breakdownCats = ledgerExpenseCats
    .map((c) => ({ ...c, spent: breakdownSpentById[c.id] ?? 0 }))
    .sort((a, b) => b.spent - a.spent);
  const breakdownTotal = breakdownCats.reduce((s, c) => s + c.spent, 0);

  const exportCsv = () => {
    void downloadCsv({ ledgerId: activeId, month: breakdownMonth || undefined })
      .then(() =>
        toast.success(t('breakdown.exportToast'), {
          description: breakdownMonth
            ? t('breakdown.exportDescription', { month: formatMonth(breakdownMonth) })
            : t('breakdown.exportDownloaded'),
        }),
      )
      .catch((err) => toast.error(t('breakdown.exportFailure'), { description: String((err as Error).message ?? err) }));
  };

  // Category reference for the deltas and the over-budget insight. A category's
  // budget is the user's monthly expense budget on that one category (it used to
  // be a static number from the demo seed).
  const ledgerCategories = ledgerExpenseCats.map((c) => ({
    ...c,
    budget: budgets
      .filter((b) => b.ledgerId === activeId && b.type === 'expense' && b.frequency === 'monthly'
        && b.categoryIds.length === 1 && b.categoryIds[0] === c.id)
      .reduce((sum, b) => sum + b.amount, 0),
  }));
  // "Now" is the user's local today; until it is known (server render,
  // hydration) the latest transaction date stands in, so both renders agree.
  const latestTxDate = transactions.reduce(
    (d, t) => ((t.ledgerId ?? 'personal') === activeId && t.date > d ? t.date : d),
    '',
  );
  const lastDate = today ?? latestTxDate;
  const month = today ? today.slice(0, 7) : currentMonth(transactions, activeId);
  const monthly = monthlySpending(transactions, activeId, month, range);
  const cashflow = monthlyCashflow(transactions, activeId, month, range);
  const networth = netWorthByMonth(transactions, accounts, activeId, month, range, toBase, active.base);
  const heatmap = dailySpending(transactions, activeId, lastDate, 12 * 7); // 12 weeks
  const categoryDeltas = topCategoryDeltas(transactions, activeId, month, ledgerCategories, 5);
  const insights = generateInsights({
    transactions,
    categories: ledgerCategories,
    // "Goals" insights now run off income budgets (Goals were merged into Budgets).
    goals: budgets
      .filter((b) => b.ledgerId === activeId && b.type === 'income')
      .map((b) => ({ id: b.id, name: b.name, target: b.amount, saved: b.saved })),
    accounts,
    ledgerId: activeId,
    month,
    fmt: (n) => fmt(n),
    weekdayName: (d) => tWeekday(String(d)),
  });

  // Month-over-month spending for the header (falls back to curated copy if there's
  // no prior-month data yet).
  const curSpend = Object.values(categorySpend(transactions, activeId, month)).reduce((s, v) => s + v, 0);
  const prevSpend = month
    ? Object.values(categorySpend(transactions, activeId, prevMonth(month))).reduce((s, v) => s + v, 0)
    : 0;
  const momPct = prevSpend > 0 ? Math.round(((curSpend - prevSpend) / prevSpend) * 100) : null;

  // Spending forecast: project the rest of the current month from run-rate +
  // upcoming scheduled items, as of `lastDate` (today; see above).
  const forecast = month ? monthForecast(transactions, scheduled, activeId, month, lastDate, active.base, { accounts, rates: exchangeRates }) : null;
  const forecastVsPrev =
    forecast && prevSpend > 0 ? Math.round(((forecast.projected - prevSpend) / prevSpend) * 100) : null;

  // Income → categories flow for the Sankey card.
  const flow = month ? incomeCategoryFlow(transactions, ledgerCategories, activeId, month, 6) : null;

  // Sunday-night recap card: most recently completed Mon-Sun before `lastDate`.
  const digest = lastDate ? weeklyDigest(transactions, activeId, lastDate) : null;

  // What-if sliders: average monthly spend per top category over the trailing
  // complete months; the card runs the cut hypotheticals client-side.
  const whatIf = month ? whatIfBaseline(transactions, activeId, month) : null;

  if (!hydrated) {
    return (
      <MobilePage header={<ScreenHeader title={t('title')} trailing={<SearchButton />} />}>
        <PageSkeleton rows={4} />
      </MobilePage>
    );
  }

  return (
    <MobilePage
      header={<ScreenHeader title={t('title')} trailing={<SearchButton />} />}
    >
      <PageHeader
        label={momPct == null ? t('headers.yourSpending') : momPct <= 0 ? t('headers.lessThanLast') : t('headers.moreThanLast')}
        value={
          <span className="font-sans text-[60px] leading-none -tracking-[2px]">
            {momPct == null ? fmt(curSpend) : `${momPct <= 0 ? '↓' : '↑'} ${Math.abs(momPct)}%`}
          </span>
        }
        sublabel={
          <span className="text-secondary-foreground font-sans text-base italic">
            {momPct == null ? t('headers.thisMonth') : t('headers.thanLastMonth')}
          </span>
        }
      />

      <div className="px-5 pb-[140px]">
        {/* Trends / Breakdown view toggle (Insights + the former Reports page). */}
        <PillGroup
          aria-label={t('viewToggleAria')}
          items={VIEW_IDS.map((v) => ({ id: v, label: t(`views.${v}`) }))}
          value={view}
          onChange={setView}
          semantics="tabs"
          stretch
          className="mb-4 flex gap-1 p-1"
          itemClassName="h-8 text-xs font-medium"
        />

        {view === 'breakdown' ? (
          // Desktop: a summary rail (picker + total + export) beside the
          // category list. Mobile: the two stack in the same source order.
          <div className="md:grid md:grid-cols-[1fr_1.7fr] md:items-start md:gap-8">
            <div className="md:bg-card md:border-border md:rounded-xl md:border md:p-4">
              <div className="mb-2 flex items-center justify-between">
                <div className="text-muted-foreground text-[10px] tracking-wider uppercase">{t('breakdown.monthLabel')}</div>
                {breakdownMonths.length > 0 ? (
                  <Select
                    value={breakdownMonth}
                    onValueChange={setPickedMonth}
                    items={Object.fromEntries(breakdownMonths.map((m) => [m, formatMonth(m)]))}
                  >
                    <SelectTrigger className="border-border bg-card h-7 w-auto min-w-[110px] gap-1.5 rounded-full px-3 text-xs font-medium">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {breakdownMonths.map((m) => (
                        <SelectItem key={m} value={m}>{formatMonth(m)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <span className="text-muted-foreground text-xs">—</span>
                )}
              </div>
              <div className="mb-4">
                <PageHeader
                  label={t('breakdown.spent')}
                  value={<Money value={breakdownTotal} mono={false} />}
                  sublabel={t('breakdown.categoriesCount', { count: breakdownCats.length })}
                />
              </div>
              <button
                type="button"
                onClick={exportCsv}
                disabled={!breakdownMonth}
                className="bg-secondary text-secondary-foreground flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-medium disabled:opacity-50"
              >
                {breakdownMonth ? t('breakdown.exportMonth', { month: formatMonth(breakdownMonth) }) : t('breakdown.exportGeneric')}
              </button>
            </div>
            {breakdownTotal === 0 ? (
              <div className="text-muted-foreground border-border mt-4 rounded-xl border border-dashed py-10 text-center text-sm md:mt-0">
                {t('breakdown.noSpending', { scope: formatMonth(breakdownMonth) || t('breakdown.scopeFallback') })}
              </div>
            ) : (
              <div className="md:bg-card md:border-border md:rounded-xl md:border md:px-4">
                {breakdownCats.filter((c) => c.spent > 0).map((c) => {
                  const pct = breakdownTotal ? Math.round((c.spent / breakdownTotal) * 100) : 0;
                  return (
                    <div key={c.id} className="border-border flex items-center gap-3 border-t py-3 first:border-t-0">
                      <span className="size-2.5 shrink-0 rounded-full" style={{ background: c.color }} />
                      <div className="flex-1 truncate text-sm">{c.name}</div>
                      <div className="text-muted-foreground w-9 text-right font-mono text-xs">{pct}%</div>
                      <Money value={c.spent} className="w-20 text-right text-sm" />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
        <>
        <WeeklyDigestCard digest={digest} />
        <div className="bg-card border-border mb-4 rounded-xl border p-3.5">
          {/* Phones: the four metrics sit in a deliberate 2×2 grid across the
              card with the range toggle beneath; from `sm` up the grid opens to
              one row with the toggle beside it. Keeps every label readable and
              the 3M/6M/1Y control inside the card at any width. */}
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <PillGroup
              items={METRIC_IDS.map((m) => ({ id: m, label: t(`metrics.${m}`) }))}
              value={metric}
              onChange={setMetric}
              semantics="buttons"
              columns={2}
              className="gap-1 p-1"
              itemClassName="h-7 px-2 text-xs font-medium"
            />
            <div className="flex shrink-0 gap-1 self-end sm:self-auto sm:pt-1">
              {RANGES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setRange(r.id)}
                  className={cn(
                    'rounded-full px-2 py-1 font-mono text-[10px] tracking-wide whitespace-nowrap transition-colors',
                    range === r.id ? 'bg-foreground text-background' : 'text-muted-foreground',
                  )}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>

          {metric === 'spending' && (
            <BarChart
              values={monthly.map((m) => m.v)}
              labels={monthly.map((m) => m.m[0])}
              width={600}
              height={150}
              className="h-40 w-full"
              color="var(--muted-foreground)"
              highlight="var(--primary)"
              muted="var(--secondary)"
            />
          )}
          {metric === 'income' && (
            <BarChart
              values={cashflow.map((c) => c.inc)}
              labels={cashflow.map((c) => c.m[0])}
              width={600}
              height={150}
              className="h-40 w-full"
              color="var(--muted-foreground)"
              highlight="var(--success)"
              muted="var(--secondary)"
            />
          )}
          {metric === 'cashflow' && (
            <>
              <AreaChart
                series={[
                  { values: cashflow.map((c) => c.inc), color: 'var(--success)' },
                  { values: cashflow.map((c) => c.exp), color: 'var(--destructive)' },
                ]}
                labels={cashflow.map((c) => c.m)}
                width={600}
                height={150}
                className="h-40 w-full"
              />
              <div className="text-muted-foreground mt-2 flex gap-4 text-[11px]">
                <span className="flex items-center gap-1.5">
                  <span className="bg-success size-2 rounded-full" />
                  {t('chartLegend.income')}
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="bg-destructive size-2 rounded-full" />
                  {t('chartLegend.expense')}
                </span>
              </div>
            </>
          )}
          {metric === 'networth' && (
            <>
              <AreaChart
                series={[{ values: networth.map((n) => n.v), color: 'var(--primary)' }]}
                labels={networth.map((n) => n.m)}
                width={600}
                height={150}
                className="h-40 w-full"
              />
              <div className="text-muted-foreground mt-2 flex items-baseline justify-between text-[11px]">
                <span>
                  {networth[0] && `${networth[0].m}: ${fmt(networth[0].v)}`}
                </span>
                <span>
                  {networth[networth.length - 1] &&
                    `${networth[networth.length - 1].m}: ${fmt(networth[networth.length - 1].v)}`}
                </span>
              </div>
            </>
          )}
        </div>

        {forecast && forecast.daysRemaining > 0 && (
          <div className="bg-card border-border mb-4 rounded-xl border p-3.5">
            <div className="mb-2 flex items-baseline justify-between">
              <div className="text-sm font-semibold">{t('forecast.title')}</div>
              <span className="text-muted-foreground text-[11px]">
                {t('forecast.dayOf', { elapsed: forecast.daysElapsed, total: forecast.daysInMonth })}
              </span>
            </div>
            <div className="mb-3 flex items-baseline gap-3">
              <span className="font-sans text-3xl -tracking-[0.5px]">{fmt(forecast.projected)}</span>
              <span className="text-muted-foreground text-xs">{t('forecast.projected')}</span>
              {forecastVsPrev != null && (
                <span
                  className={cn(
                    'rounded-md px-1.5 py-0.5 text-[11px] font-medium',
                    forecastVsPrev > 0 ? 'bg-destructive/10 text-destructive' : 'bg-success/10 text-success',
                  )}
                >
                  {t('forecast.vsPrev', { dir: forecastVsPrev > 0 ? '↑' : '↓', pct: Math.abs(forecastVsPrev), month: fullMonth(prevMonth(month)) })}
                </span>
              )}
            </div>
            <ForecastBar forecast={forecast} />
            <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px]">
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <span className="bg-primary size-2 rounded-full" />
                {t('forecast.spentSoFar', { amount: fmt(forecast.mtdSpent) })}
              </span>
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <span className="bg-muted-foreground size-2 rounded-full" />
                {t('forecast.runRateRest', { amount: fmt(forecast.unscheduledRest) })}
              </span>
              {forecast.scheduledRest > 0 && (
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <span className="bg-warning size-2 rounded-full" />
                  {t('forecast.scheduled', { amount: fmt(forecast.scheduledRest) })}
                </span>
              )}
            </div>
            {(forecast.skippedScheduled?.length ?? 0) > 0 && (
              <div className="text-warning mt-1.5 text-[11px]">
                {t('forecast.skippedScheduled', {
                  names: forecast.skippedScheduled!.map((s) => `${s.name} (${s.currency})`).join(', '),
                })}
              </div>
            )}
          </div>
        )}

        <WhatIfCard baseline={whatIf} categories={ledgerCategories} />

        <NetWorthExplainedCard />
        <NetWorthByTypeCard />

        {flow && flow.income > 0 && flow.categories.length > 0 && (
          <div className="bg-card border-border mb-4 rounded-xl border p-3.5">
            <div className="mb-2 flex items-baseline justify-between">
              <div className="text-sm font-semibold">{t('incomeFlow.title', { month: fullMonth(month) })}</div>
              <span className="text-muted-foreground text-[11px]">{t('incomeFlow.incomeIn', { amount: fmt(flow.income) })}</span>
            </div>
            <div className="overflow-hidden">
              <Sankey
                left={[{ name: t('incomeFlow.incomeLabel'), value: flow.income, color: 'var(--success)' }]}
                right={[
                  ...flow.categories.map((c) => ({
                    name: c.name,
                    value: c.spent,
                    color: c.color,
                  })),
                  ...(flow.saved > 0
                    ? [{ name: t('incomeFlow.savedLabel'), value: flow.saved, color: 'var(--primary)' }]
                    : []),
                ]}
                width={520}
                height={180}
                className="h-44 w-full"
              />
            </div>
            <div className="text-muted-foreground mt-3 flex flex-wrap gap-x-3 gap-y-1.5 text-[11px]">
              {flow.categories.map((c) => (
                <span key={c.id} className="flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ background: c.color }} />
                  {c.name} · {fmt(c.spent)}
                </span>
              ))}
              {flow.saved > 0 && (
                <span className="flex items-center gap-1.5">
                  <span className="bg-primary size-2 rounded-full" />
                  {t('incomeFlow.savedTotal', { amount: fmt(flow.saved) })}
                </span>
              )}
            </div>
          </div>
        )}

        {heatmap.some((d) => d.value > 0) && (
          <div className="bg-card border-border mb-4 rounded-xl border p-3.5">
            <div className="mb-2 flex items-baseline justify-between">
              <div className="text-sm font-semibold">{t('heatmap.title')}</div>
              <span className="text-muted-foreground text-[11px]">{t('heatmap.last12Weeks')}</span>
            </div>
            <div className="overflow-x-auto">
              <CalendarHeatmap values={heatmap} format={fmt} />
            </div>
          </div>
        )}

        {insights.length > 0 ? (
          <div className="md:grid md:grid-cols-3 md:gap-3">
            {insights.map((ins) => (
              <InsightCard key={ins.title.key} insight={ins} />
            ))}
          </div>
        ) : (
          <div className="text-muted-foreground rounded-xl border border-dashed border-border py-8 text-center text-sm">
            {t('insightsEmpty')}
          </div>
        )}

        {categoryDeltas.length > 0 && (
          <div className="mt-[22px]">
            <div className="mb-2.5 flex items-baseline justify-between">
              <div className="font-sans text-lg italic">{t('deltas.title', { prev: fullMonth(prevMonth(month)), cur: fullMonth(month) })}</div>
              <span className="text-muted-foreground text-[11px]">{t('deltas.topChanges')}</span>
            </div>
            <AprVsMay data={categoryDeltas} />
          </div>
        )}
        </>
        )}
      </div>
    </MobilePage>
  );
}
