'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Chev, ChevL } from '@/components/icons';
import { Amount } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/list-card';
import { OptionSelect } from '@/components/ui/option-select';
import { useDayWords } from '@/components/use-day-words';
import { useMoney } from '@/components/use-money';
import { shiftMonth, type DayCash } from '@/lib/scheduled';
import { cn } from '@/lib/utils';

const TONE = { moneyIn: ['+', 'text-success', 'bg-success'], moneyOut: ['−', 'text-negative', 'bg-negative'] } as const;

/** One figure in a day's cell, no wider than the cell: it shrinks to fit, and where it
 *  would be too small to read it is rounded to three figures. The button's name and the
 *  rows below have it in full. */
function CellAmount({ value, flow, currency }: { value: number; flow: keyof typeof TONE; currency?: string }) {
  const { plain, plainShort, plainNative, plainNativeShort, privacy } = useMoney();
  const [sign, text, dot] = TONE[flow];
  if (privacy) return <span data-slot="day-dot" className={cn('my-1 size-1.5 rounded-full', dot)} />;
  const line = (figure: string, className?: string) => (
    <span className={cn('leading-4 font-medium whitespace-nowrap', className)} style={{ fontSize: `min(0.75rem, ${Math.round(165 / (figure.length + 1))}cqw)` }}>
      {sign}{figure}
    </span>
  );
  const exact = currency ? plainNative(value, currency) : plain(value);
  const short = currency ? plainNativeShort(value) : plainShort(value);
  const roomFor = exact.length > 9 ? ['@[64px]:hidden', 'hidden @[64px]:inline'] : exact.length > 6 ? ['@[46px]:hidden', 'hidden @[46px]:inline'] : null;
  return (
    <span data-slot="day-amount" className={cn('flex h-4 items-center', text)}>
      {roomFor ? <>{line(short, roomFor[0])}{line(exact, roomFor[1])}</> : line(exact)}
    </span>
  );
}

/** Where a calendar is. Keep it above whatever goes away while an item is open. */
export interface CalendarPlace {
  /** 'YYYY-MM'. */
  month: string;
  /** Another month starts with no day picked. */
  setMonth: (month: string) => void;
  day: string | null;
  setDay: (day: string | null) => void;
}

/**
 * A month with money in and out on each day: the pickers, Today, the month's two totals
 * and the grid. What the figures mean is the caller's: what is scheduled, or what was
 * booked. So are the rows under it; pressing the picked day again picks none.
 */
export function MonthCalendar({ place, today, days, moneyIn, moneyOut, labels, about, currency, note }: {
  place: CalendarPlace;
  /** Null until it is known. */
  today: string | null;
  days: ReadonlyMap<string, DayCash>;
  /** The month's, both unsigned. */
  moneyIn: number;
  moneyOut: number;
  /** What the two are called, for the month and in a day's name. */
  labels: { in: string; out: string };
  /** What a day holds, in words: "2 items", and what comes after its figures. */
  about: (date: string) => { count: string; more?: string | false };
  /** The figures' own currency. Without it they are in the ledger's base and shown in
   *  the display currency. */
  currency?: string;
  /** Lines under the totals. */
  note?: ReactNode;
}) {
  const t = useTranslations('monthCalendar');
  const words = useDayWords();
  const { fmt, native, privacy } = useMoney();
  const { month, setMonth, day: picked, setDay } = place;

  const [year, monthNumber] = month.split('-').map(Number);
  const firstWeekday = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay();
  const dates = Array.from({ length: new Date(Date.UTC(year, monthNumber, 0)).getUTCDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const months = Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1).padStart(2, '0'), label: words.monthName(i) }));
  // Centred on the year on screen, so that one is always among them.
  const years = Array.from({ length: 13 }, (_, i) => String(year - 6 + i));

  const describe = (date: string, day: DayCash | undefined) => {
    const { count, more } = about(date);
    const figure = (label: string, value: number) => `${label}${privacy ? '' : ` ${currency ? native(value, currency) : fmt(value)}`}`;
    return [
      words.dayInFull(date),
      count,
      day?.moneyIn && figure(labels.in, day.moneyIn),
      day?.moneyOut && figure(labels.out, day.moneyOut),
      more,
    ].filter(Boolean).join(', ');
  };

  const picker = 'h-8 gap-1 border-0 bg-transparent px-1.5 text-[15px] font-semibold shadow-none dark:bg-transparent';
  return (
    <Card data-slot="month-calendar" className="p-3 md:p-4">
      <div className="flex flex-wrap items-center justify-between gap-y-1">
        <div className="flex items-center">
          <OptionSelect
            size="sm"
            aria-label={t('month')}
            className={picker}
            value={month.slice(5)}
            onChange={(m) => setMonth(`${year}-${m}`)}
            options={months}
          />
          <OptionSelect size="sm" aria-label={t('year')} className={picker} value={String(year)} onChange={(y) => setMonth(`${y}-${month.slice(5)}`)} options={years} />
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="sm" className="text-primary px-2" onClick={() => { if (today) { setMonth(today.slice(0, 7)); setDay(today); } }}>{t('today')}</Button>
          <Button variant="outline" size="icon" className="size-8 rounded-full" aria-label={t('prevMonth')} onClick={() => setMonth(shiftMonth(month, -1))}><ChevL size={14} /></Button>
          <Button variant="outline" size="icon" className="size-8 rounded-full" aria-label={t('nextMonth')} onClick={() => setMonth(shiftMonth(month, 1))}><Chev size={14} /></Button>
        </div>
      </div>

      <dl data-slot="month-cash" className="flex flex-wrap gap-x-5 gap-y-0.5 px-1.5 pt-1 pb-3 text-[13px]">
        {([['in', moneyIn, 'income'], ['out', -moneyOut, 'expense']] as const).map(([flow, value, kind]) => (
          <div key={flow} className="flex gap-1.5 whitespace-nowrap">
            <dt className="text-muted-foreground">{labels[flow]}</dt>
            <dd><Amount value={value} currency={currency} signed kind={value ? kind : 'inherit'} className="font-medium" /></dd>
          </div>
        ))}
      </dl>
      {note}

      <div aria-hidden className="text-muted-foreground mb-1 grid grid-cols-7 gap-1 text-center text-xs">
        {Array.from({ length: 7 }, (_, i) => <div key={i}>{words.weekday(i, 'short')}</div>)}
      </div>
      {/* One height for every month, so the rows below stay put when it changes. */}
      <div className="grid h-[23rem] auto-rows-fr grid-cols-7 gap-1 md:h-[25rem]">
        {dates.map((date, i) => {
          const day = days.get(date);
          const isToday = date === today;
          return (
            <button
              key={date}
              type="button"
              data-day={date}
              aria-label={describe(date, day)}
              aria-pressed={date === picked}
              aria-current={isToday ? 'date' : undefined}
              style={i === 0 ? { gridColumnStart: firstWeekday + 1 } : undefined}
              onClick={() => setDay(date === picked ? null : date)}
              className={cn(
                '@container hover:bg-muted/60 focus-visible:ring-ring/60 flex min-w-0 cursor-pointer flex-col items-center gap-0.5 rounded-md pt-1 outline-none focus-visible:ring-2',
                date === picked && 'bg-primary/10 hover:bg-primary/10 ring-primary ring-1',
              )}
            >
              <span className={cn('relative flex size-6 items-center justify-center rounded-full text-[15px] tabular-nums', isToday && 'bg-primary text-primary-foreground font-semibold')}>
                {Number(date.slice(8))}
                {/* Something is on this day that has no figure: a transfer, a varying amount. */}
                {day && day.others > 0 && <span data-slot="day-other" className="bg-muted-foreground absolute top-0 -right-1 size-1 rounded-full" />}
              </span>
              {day?.moneyIn ? <CellAmount value={day.moneyIn} flow="moneyIn" currency={currency} /> : null}
              {day?.moneyOut ? <CellAmount value={day.moneyOut} flow="moneyOut" currency={currency} /> : null}
            </button>
          );
        })}
      </div>
    </Card>
  );
}

/** The way from a picked day back to the whole month, over its rows. */
export function WholeMonthButton({ onPress }: { onPress: () => void }) {
  const t = useTranslations('monthCalendar');
  return <Button variant="link" size="sm" className="h-auto py-0 pr-4 pl-0 text-[13px]" onClick={onPress}>{t('wholeMonth')}</Button>;
}
