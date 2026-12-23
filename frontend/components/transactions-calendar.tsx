'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EmptyState } from '@/components/empty-state';
import { MonthCalendar, WholeMonthButton, type CalendarPlace } from '@/components/month-calendar';
import { Button } from '@/components/ui/button';
import { ListCard } from '@/components/ui/list-card';
import { PillGroup } from '@/components/ui/pill-group';
import { SectionHeader } from '@/components/ui/section-header';
import { useDayWords } from '@/components/use-day-words';
import { useToday } from '@/components/use-today';
import { transactionMonth } from '@/lib/month-cash';
import { monthHeading } from '@/shared/select';
import { cn } from '@/lib/utils';

const VIEWS = ['list', 'calendar'] as const;
type View = (typeof VIEWS)[number];

/** Rows of a month drawn at first, and added by each "Show more". */
const PAGE = 100;

/** List or calendar, and where the calendar is. For the page itself: it outlives opening
 *  a transaction. As on iOS nothing of it is remembered beyond that, and changing the
 *  view picks no day. */
export function useCalendarView() {
  const today = useToday();
  const [view, setView] = useState<View>('list');
  const [month, setMonth] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const place: CalendarPlace = {
    month: month ?? (today ?? '2026-01').slice(0, 7),
    setMonth: (next) => { setMonth(next); setDay(null); },
    day,
    setDay,
  };
  return { view, setView: (next: View) => { setView(next); setDay(null); }, place };
}

/** The List | Calendar switch: over the search box on a phone, before it from tablet
 *  width up. Put both in a `flex flex-wrap`. */
export function ViewSwitch({ value, onChange }: { value: View; onChange: (view: View) => void }) {
  const t = useTranslations('transactionsCalendar.views');
  return (
    <PillGroup
      aria-label={t('aria')}
      items={VIEWS.map((id) => ({ id, label: t(id) }))}
      value={value}
      onChange={onChange}
      stretch
      className="flex p-1 max-md:w-full md:shrink-0"
      itemClassName="h-9 px-4 text-[13px] font-medium md:h-7"
    />
  );
}

/** A month of transactions with money in and out per day, and the rows of the picked day,
 *  or of the whole month, under it or `beside` it. */
export function TransactionsCalendar<T extends { date: string; pending?: boolean }>({
  rows, listed, amountOf, currency, place, about, beside = false, empty, children,
}: {
  /** What the search and the filters leave. */
  rows: readonly T[];
  /** Those under the calendar (`rowsAt`), in the order to draw them. */
  listed: readonly T[];
  /** What the list's month headers total. */
  amountOf: (row: T) => number;
  /** The amounts' own currency, on one account's page. */
  currency?: string;
  place: CalendarPlace;
  /** What the month's two totals count, in words. */
  about: string;
  /** Rows to the right of the calendar from 1024px. */
  beside?: boolean;
  /** In place of the rows when there are none in any month. */
  empty: ReactNode;
  /** Draws one row. */
  children: (row: T) => ReactNode;
}) {
  const t = useTranslations('transactionsCalendar');
  const tMonth = useTranslations('monthHeader');
  const locale = useLocale();
  const words = useDayWords();
  const today = useToday();
  const { month, day, setDay } = place;
  const cash = useMemo(() => transactionMonth(rows, month, amountOf), [rows, month, amountOf]);

  const at = day ?? month;
  const [paging, setPaging] = useState({ at, limit: PAGE });
  const limit = paging.at === at ? paging.limit : PAGE;
  const remaining = listed.length - limit;

  return (
    <div data-slot="transactions-calendar" className={cn('flex flex-col gap-5', beside && 'lg:grid lg:grid-cols-2 lg:items-start xl:grid-cols-[28rem_minmax(0,1fr)]')}>
      <div className={cn('min-w-0', beside && 'lg:sticky lg:top-4')}>
        <MonthCalendar
          place={place}
          today={today}
          days={cash.days}
          moneyIn={cash.moneyIn}
          moneyOut={cash.moneyOut}
          labels={{ in: tMonth('in'), out: tMonth('out') }}
          about={(date) => ({ count: t('dayCount', { count: cash.days.get(date)?.count ?? 0 }) })}
          currency={currency}
          note={
            <p className="text-muted-foreground px-1.5 pb-3 text-[13px]">
              {about}{cash.pending > 0 && ` ${t('pending', { count: cash.pending })}`}
            </p>
          }
        />
      </div>
      {rows.length === 0 ? empty : (
        // One section for the pending rows in it: see `usePendingActions`.
        <section data-slot="calendar-rows" data-pending-section className="min-w-0">
          <SectionHeader title={day ? words.dayInMonth(day) : monthHeading(month, locale)} action={day && <WholeMonthButton onPress={() => setDay(null)} />} />
          {listed.length === 0
            ? <EmptyState size="sm" title={t(day ? 'nothingOnDay' : 'nothingInMonth')} />
            : <ListCard>{listed.slice(0, limit).map(children)}</ListCard>}
          {remaining > 0 && (
            <Button variant="secondary" className="mt-5 h-10 w-full rounded-xl" onClick={() => setPaging({ at, limit: limit + PAGE })}>
              {t('showMore', { total: remaining })}
            </Button>
          )}
        </section>
      )}
    </div>
  );
}
