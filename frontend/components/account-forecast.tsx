'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ArrowR } from '@/components/icons';
import { Sparkline } from '@/components/primitives';
import { PillGroup } from '@/components/ui/pill-group';
import { useFinanceStore } from '@/lib/store';
import { useMoney } from '@/components/use-money';
import { accountForecast, type ForecastActivityFilter, type ForecastEvent } from '@/lib/select';
import type { AccountRow } from '@/lib/db/domain/accounts/types';
import { cn } from '@/lib/utils';
import { localToday } from '@/lib/local-today';

const today = () => localToday();
const HORIZONS = [30, 60, 90] as const;
type Horizon = (typeof HORIZONS)[number];

const ACTIVITY_KINDS = ['posted', 'pending', 'skipped'] as const;

/** Cashflow forecast panel: projects the account's balance forward based on
 *  scheduled templates that touch it (income, expense, transfer legs). Shows
 *  a sparkline, a trough callout if the balance dips below today's, and the
 *  upcoming event list. Pure derived view — no mutations.
 *
 *  The activity toggles choose whether occurrences already posted/pending, or
 *  skipped, are counted. All three are on by default, the projection before
 *  the filter existed. Turning off posted and skipped matches iOS for
 *  occurrences after today; a pending row on or before today is not shown (the
 *  walk keeps its strictly-after-today window), it only spends a plan's caps. */
export function AccountForecast({ account }: { account: AccountRow }) {
  const scheduled = useFinanceStore((s) => s.scheduled);
  const txns = useFinanceStore((s) => s.transactions);
  const skips = useFinanceStore((s) => s.scheduledSkips);
  const { native } = useMoney();
  const [horizon, setHorizon] = useState<Horizon>(30);
  const [include, setInclude] = useState<ForecastActivityFilter>({
    posted: true,
    pending: true,
    skipped: true,
  });
  const t = useTranslations('accountForecast');

  const forecast = useMemo(
    () => accountForecast(account, scheduled, today(), horizon, { txns, skips, include }),
    [account, scheduled, horizon, txns, skips, include],
  );

  const willDip = forecast.trough.balance < forecast.startingBalance;
  const balanceSeries = forecast.series.map((s) => s.balance);

  return (
    <div className="bg-card border-border overflow-hidden rounded-lg border">
      <div className="border-border flex items-center justify-between border-b px-[18px] py-3.5">
        <div className="text-sm font-semibold">{t('title')}</div>
        <PillGroup
          aria-label={t('horizonAria')}
          items={HORIZONS.map((h) => ({ id: h, label: t('horizonLabel', { days: h }) }))}
          value={horizon}
          onChange={setHorizon}
          className="p-0.5 text-[11px]"
          itemClassName="min-h-6 px-2.5 py-0.5"
        />
      </div>

      <div
        role="group"
        aria-label={t('activityAria')}
        className="border-border flex flex-wrap items-center gap-1.5 border-b px-[18px] py-2"
      >
        <span className="text-muted-foreground mr-auto font-mono text-[10px] tracking-[1.2px] uppercase">
          {t('include')}
        </span>
        {ACTIVITY_KINDS.map((kind) => {
          const on = include[kind] !== false;
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={on}
              onClick={() => setInclude((prev) => ({ ...prev, [kind]: !on }))}
              className={cn(
                'min-h-6 cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] transition-colors',
                on
                  ? 'border-primary/40 bg-primary/10 text-foreground'
                  : 'border-border text-muted-foreground hover:text-foreground',
              )}
            >
              {t(kind)}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-3 gap-3 px-[18px] py-3.5 text-[12px]">
        <Stat label={t('today')} value={native(forecast.startingBalance, forecast.currency)} />
        <Stat
          label={t('inDays', { days: horizon })}
          value={native(forecast.endingBalance, forecast.currency)}
          accent={forecast.endingBalance >= forecast.startingBalance ? 'success' : 'destructive'}
        />
        <Stat
          label={t('lowPoint')}
          value={native(forecast.trough.balance, forecast.currency)}
          sub={willDip ? forecast.trough.date.slice(5).replace('-', '/') : '—'}
          accent={forecast.trough.balance < 0 ? 'destructive' : willDip ? 'warning' : undefined}
        />
      </div>

      {forecast.series.length > 2 && (
        <div className="px-[18px] pb-3.5">
          <Sparkline
            values={balanceSeries}
            width={320}
            height={48}
            color="var(--color-primary)"
            fillOpacity={0.12}
          />
        </div>
      )}

      {forecast.events.length === 0 ? (
        <div className="border-border border-t px-[18px] py-4 text-center">
          <div className="text-muted-foreground text-[12px]">
            {t('noEvents', { days: horizon })}
          </div>
          <div className="text-muted-foreground/70 mt-1 text-[11px]">
            {t.rich('addTemplate', {
              link: (chunks) => <Link href="/scheduled" className="underline">{chunks}</Link>,
            })}
          </div>
        </div>
      ) : (
        <div className="border-border border-t">
          <div className="text-muted-foreground border-border bg-secondary/30 border-b px-[18px] py-2 font-mono text-[10px] tracking-[1.2px]">
            {t('upcoming', { count: forecast.events.length })}
          </div>
          {forecast.events.slice(0, 8).map((e, i) => (
            <EventRow key={`${e.templateId}-${e.date}-${i}`} event={e} currency={forecast.currency} />
          ))}
          {forecast.events.length > 8 && (
            <div className="text-muted-foreground border-border border-t px-[18px] py-2 text-center text-[11px]">
              {t('moreInHorizon', { count: forecast.events.length - 8, days: horizon })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: 'success' | 'destructive' | 'warning';
}) {
  return (
    <div>
      <div className="text-muted-foreground font-mono text-[10px] tracking-[1.2px] uppercase">{label}</div>
      <div
        className={cn(
          'mt-0.5 font-mono font-semibold tabular-nums',
          accent === 'success' && 'text-success',
          accent === 'destructive' && 'text-destructive',
          accent === 'warning' && 'text-warning',
        )}
      >
        {value}
      </div>
      {sub && <div className="text-muted-foreground mt-0.5 text-[10px]">{sub}</div>}
    </div>
  );
}

function EventRow({ event, currency }: { event: ForecastEvent; currency: string }) {
  const { native } = useMoney();
  const inflow = event.amount > 0;
  return (
    <div className="border-border flex items-center gap-3 border-t px-[18px] py-2.5">
      <div className="w-12 shrink-0 text-center">
        <div className="text-muted-foreground font-mono text-[9px] tracking-wide uppercase">
          {event.date.slice(5, 7)}/{event.date.slice(8, 10)}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px]">{event.description}</div>
      </div>
      <div
        className={cn(
          'shrink-0 font-mono text-[12px] font-semibold tabular-nums',
          inflow ? 'text-success' : 'text-foreground',
        )}
      >
        {inflow ? '+' : ''}{native(event.amount, currency)}
      </div>
      <ArrowR size={12} />
    </div>
  );
}
