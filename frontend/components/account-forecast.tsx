'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Sparkline } from '@/components/primitives';
import { Amount } from '@/components/ui/amount';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Card, ListCard } from '@/components/ui/list-card';
import { MoneyRow } from '@/components/ui/money-row';
import { PillGroup } from '@/components/ui/pill-group';
import { SectionHeader } from '@/components/ui/section-header';
import { Chev } from '@/components/icons';
import { useFinanceStore } from '@/lib/store';
import { useMoney } from '@/components/use-money';
import { accountForecast, type AccountForecast as Forecast, type ForecastActivityFilter, type ForecastEvent } from '@/lib/select';
import type { AccountRow } from '@/lib/db/domain/accounts/types';
import { cn } from '@/lib/utils';
import { localToday } from '@/lib/local-today';
import { amountKindFor, type AmountKind } from '@/lib/amount';
import { rowDateLabel } from '@/lib/transaction-row';

const today = () => localToday();
const HORIZONS = [30, 60, 90] as const;
type Horizon = (typeof HORIZONS)[number];
/** The window of the card on the account page. */
const CARD_DAYS = 30;
const EVERYTHING: ForecastActivityFilter = {};

const ACTIVITY_KINDS = ['posted', 'pending', 'skipped'] as const;

function useAccountForecast(account: AccountRow, horizon: number, include: ForecastActivityFilter) {
  const scheduled = useFinanceStore((s) => s.scheduled);
  const txns = useFinanceStore((s) => s.transactions);
  const skips = useFinanceStore((s) => s.scheduledSkips);
  return useMemo(
    () => accountForecast(account, scheduled, today(), horizon, { txns, skips, include }),
    [account, scheduled, horizon, txns, skips, include],
  );
}

const dips = (f: Forecast) => f.trough.balance < f.startingBalance;
/** A balance below zero is trouble, except on a card, where it is the debt it
 *  normally carries (the native app's `watchesOverdraft`). */
const overdraws = (f: Forecast, account: AccountRow) => account.type !== 'credit_card' && f.trough.balance < 0;

function ForecastLine({ forecast, warns, height }: { forecast: Forecast; warns: boolean; height: number }) {
  return (
    <Sparkline
      values={forecast.series.map((s) => s.balance)}
      height={height}
      step
      zeroLine={warns}
      mark={dips(forecast) ? forecast.series.findIndex((s) => s.date === forecast.trough.date) : undefined}
    />
  );
}

/**
 * Where the account's balance is heading, from the scheduled items that touch it:
 * a card with the next 30 days, and the whole panel (60 and 90 days, what is
 * coming up, which activity counts) opened from it. Nothing is drawn when nothing
 * is scheduled in the longest horizon, as on iOS.
 */
export function AccountForecast({ account }: { account: AccountRow }) {
  const t = useTranslations('accountForecast');
  const { native } = useMoney();
  const dayLabel = useDayLabel();
  const [open, setOpen] = useState(false);
  // Shared by the card and the panel, so the same days never show two figures.
  const [include, setInclude] = useState<ForecastActivityFilter>({ posted: true, pending: true, skipped: true });
  const forecast = useAccountForecast(account, CARD_DAYS, include);
  const furthest = useAccountForecast(account, HORIZONS[HORIZONS.length - 1], EVERYTHING);
  if (furthest.events.length === 0) return null;

  const warns = overdraws(forecast, account);
  const below = forecast.startingBalance >= 0 ? forecast.series.find((s) => s.balance < 0) : null;
  return (
    <section>
      <SectionHeader title={t('nextDays', { days: CARD_DAYS })} />
      {/* The button's target is the whole card. */}
      <Card className="relative flex flex-col gap-3">
        {forecast.events.length > 0 ? (
          <>
            <div className="flex justify-between gap-4">
              <Stat label={t('inDays', { days: CARD_DAYS })} value={native(forecast.endingBalance, forecast.currency)} />
              <Stat
                className="text-right"
                label={t('lowPoint')}
                value={native(forecast.trough.balance, forecast.currency)}
                sub={dips(forecast) ? dayLabel(forecast.trough.date) : t('today')}
                accent={warns ? 'destructive' : undefined}
              />
            </div>
            <ForecastLine forecast={forecast} warns={warns} height={56} />
            {warns && (
              <p className="text-destructive text-[13px] font-semibold">
                {below ? t('dropsBelowZero', { date: dayLabel(below.date) }) : t('belowZero')}
              </p>
            )}
          </>
        ) : (
          <p className="text-muted-foreground text-[13px]">{t('noEvents', { days: CARD_DAYS })}</p>
        )}
        <div className="flex items-center justify-between gap-3">
          <p className="text-muted-foreground min-w-0 text-xs">{t('scheduledOnly')}</p>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="text-primary focus-visible:after:ring-ring/60 flex shrink-0 cursor-pointer items-center gap-0.5 text-[13px] font-medium outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2"
          >
            {t('more')}
            <Chev size={14} aria-hidden />
          </button>
        </div>
      </Card>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('title')}</DialogTitle>
            <DialogDescription>{account.name}</DialogDescription>
          </DialogHeader>
          <ForecastPanel account={account} include={include} onIncludeChange={setInclude} />
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** The forecast in full: projects the account's balance forward based on
 *  scheduled templates that touch it (income, expense, transfer legs). Shows
 *  a sparkline, a trough callout if the balance dips below today's, and the
 *  upcoming event list. Pure derived view — no mutations.
 *
 *  The activity toggles choose whether occurrences already posted/pending, or
 *  skipped, are counted. All three are on by default, the projection before
 *  the filter existed. Turning off posted and skipped matches iOS for
 *  occurrences after today; a pending row on or before today is not shown (the
 *  walk keeps its strictly-after-today window), it only spends a plan's caps. */
function ForecastPanel({
  account,
  include,
  onIncludeChange,
}: {
  account: AccountRow;
  include: ForecastActivityFilter;
  onIncludeChange: (next: ForecastActivityFilter) => void;
}) {
  const t = useTranslations('accountForecast');
  const { native } = useMoney();
  const dayLabel = useDayLabel();
  const scheduled = useFinanceStore((s) => s.scheduled);
  const [horizon, setHorizon] = useState<Horizon>(CARD_DAYS);
  const forecast = useAccountForecast(account, horizon, include);
  const warns = overdraws(forecast, account);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PillGroup
        aria-label={t('horizonAria')}
        items={HORIZONS.map((h) => ({ id: h, label: t('horizonLabel', { days: h }) }))}
        value={horizon}
        onChange={setHorizon}
        className="self-start p-0.5 text-xs"
        itemClassName="min-h-7 px-3 py-0.5"
      />

      <div className="grid grid-cols-3 gap-3">
        <Stat label={t('today')} value={native(forecast.startingBalance, forecast.currency)} />
        <Stat
          label={t('inDays', { days: horizon })}
          value={native(forecast.endingBalance, forecast.currency)}
          accent={forecast.endingBalance >= forecast.startingBalance ? 'success' : 'destructive'}
        />
        <Stat
          label={t('lowPoint')}
          value={native(forecast.trough.balance, forecast.currency)}
          sub={dips(forecast) ? dayLabel(forecast.trough.date) : '—'}
          accent={warns ? 'destructive' : dips(forecast) ? 'warning' : undefined}
        />
      </div>

      <ForecastLine forecast={forecast} warns={warns} height={64} />

      <div role="group" aria-label={t('activityAria')} className="flex flex-wrap items-center gap-1.5">
        <span className="text-muted-foreground mr-auto text-[13px]">{t('include')}</span>
        {ACTIVITY_KINDS.map((kind) => {
          const on = include[kind] !== false;
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={on}
              onClick={() => onIncludeChange({ ...include, [kind]: !on })}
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

      {forecast.events.length === 0 ? (
        <div className="text-center">
          <div className="text-muted-foreground text-[13px]">
            {t('noEvents', { days: horizon })}
          </div>
          <div className="text-muted-foreground mt-1 text-xs">
            {t.rich('addTemplate', {
              link: (chunks) => <Link href="/scheduled" className="underline">{chunks}</Link>,
            })}
          </div>
        </div>
      ) : (
        <div>
          <SectionHeader as="h3" title={t('upcoming', { count: forecast.events.length })} />
          <ListCard>
            {forecast.events.slice(0, 8).map((e, i) => (
              <EventRow
                key={`${e.templateId}-${e.date}-${i}`}
                event={e}
                kind={amountKindFor(scheduled.find((s) => s.id === e.templateId)?.type, e.amount)}
                currency={forecast.currency}
              />
            ))}
          </ListCard>
          {forecast.events.length > 8 && (
            <div className="text-muted-foreground px-4 pt-2 text-center text-xs">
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
  className,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: 'success' | 'destructive' | 'warning';
  className?: string;
}) {
  return (
    <div className={className}>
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

/** "Jan 1", with the year outside the current one, or Today. */
function useDayLabel(): (date: string) => string {
  const locale = useLocale();
  const t = useTranslations('transactionRow');
  return (date) => rowDateLabel(date, today(), locale, { today: t('today'), yesterday: t('yesterday') });
}

function EventRow({ event, kind, currency }: { event: ForecastEvent; kind: AmountKind; currency: string }) {
  const dayLabel = useDayLabel();
  return (
    <MoneyRow
      title={event.description}
      subtitle={dayLabel(event.date)}
      amount={<Amount value={event.amount} currency={currency} />}
      stripe={kind}
    />
  );
}
