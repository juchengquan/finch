'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Sparkline } from '@/components/primitives';
import { Amount } from '@/components/ui/amount';
import { Card } from '@/components/ui/list-card';
import { MoneyRow } from '@/components/ui/money-row';
import { PillGroup } from '@/components/ui/pill-group';
import { useFinanceStore } from '@/lib/store';
import { useMoney } from '@/components/use-money';
import { accountForecast, type ForecastActivityFilter, type ForecastEvent } from '@/lib/select';
import type { AccountRow } from '@/lib/db/domain/accounts/types';
import { cn } from '@/lib/utils';
import { localToday } from '@/lib/local-today';
import { amountKindFor, type AmountKind } from '@/lib/amount';
import { rowDateLabel } from '@/lib/transaction-row';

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
    <Card className="overflow-hidden p-0">
      <div className="border-border flex items-center justify-between border-b px-4 py-3">
        <div className="text-sm font-semibold">{t('title')}</div>
        <PillGroup
          aria-label={t('horizonAria')}
          items={HORIZONS.map((h) => ({ id: h, label: t('horizonLabel', { days: h }) }))}
          value={horizon}
          onChange={setHorizon}
          className="p-0.5 text-xs"
          itemClassName="min-h-6 px-2.5 py-0.5"
        />
      </div>

      <div
        role="group"
        aria-label={t('activityAria')}
        className="border-border flex flex-wrap items-center gap-1.5 border-b px-4 py-2"
      >
        <span className="text-muted-foreground mr-auto text-[13px]">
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
                'min-h-6 cursor-pointer rounded-full border px-2.5 py-0.5 text-xs transition-colors',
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

      <div className="grid grid-cols-3 gap-3 px-4 py-3 text-[13px]">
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
        <div className="px-4 pb-3.5">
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
        <div className="border-border border-t px-4 py-4 text-center">
          <div className="text-muted-foreground text-[13px]">
            {t('noEvents', { days: horizon })}
          </div>
          <div className="text-muted-foreground/70 mt-1 text-xs">
            {t.rich('addTemplate', {
              link: (chunks) => <Link href="/scheduled" className="underline">{chunks}</Link>,
            })}
          </div>
        </div>
      ) : (
        <div className="border-border border-t">
          <div className="text-muted-foreground px-4 pt-3 pb-1 text-[13px] font-semibold">
            {t('upcoming', { count: forecast.events.length })}
          </div>
          <div className="list-rows">
            {forecast.events.slice(0, 8).map((e, i) => (
              <EventRow
                key={`${e.templateId}-${e.date}-${i}`}
                event={e}
                kind={amountKindFor(scheduled.find((s) => s.id === e.templateId)?.type, e.amount)}
                currency={forecast.currency}
              />
            ))}
          </div>
          {forecast.events.length > 8 && (
            <div className="text-muted-foreground border-border border-t px-4 py-2 text-center text-xs">
              {t('moreInHorizon', { count: forecast.events.length - 8, days: horizon })}
            </div>
          )}
        </div>
      )}
    </Card>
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
      <div className="text-muted-foreground text-[13px]">{label}</div>
      <div
        className={cn(
          'mt-0.5 text-[13px] font-semibold whitespace-nowrap tabular-nums sm:text-[15px]',
          accent === 'success' && 'text-success',
          accent === 'destructive' && 'text-destructive',
          accent === 'warning' && 'text-warning',
        )}
      >
        {value}
      </div>
      {sub && <div className="text-muted-foreground mt-0.5 text-xs">{sub}</div>}
    </div>
  );
}

function EventRow({ event, kind, currency }: { event: ForecastEvent; kind: AmountKind; currency: string }) {
  const locale = useLocale();
  const t = useTranslations('transactionRow');
  return (
    <MoneyRow
      title={event.description}
      subtitle={rowDateLabel(event.date, today(), locale, { today: t('today'), yesterday: t('yesterday') })}
      amount={<Amount value={event.amount} currency={currency} />}
      stripe={kind}
    />
  );
}
