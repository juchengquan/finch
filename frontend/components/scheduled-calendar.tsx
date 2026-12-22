'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/empty-state';
import { Chev, ChevL } from '@/components/icons';
import { useScheduled } from '@/components/scheduled-provider';
import { ScheduledRow } from '@/components/scheduled-row';
import { Amount } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { Card, ListCard } from '@/components/ui/list-card';
import { SectionHeader } from '@/components/ui/section-header';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useMoney } from '@/components/use-money';
import { useScheduledWords } from '@/components/use-scheduled-words';
import { monthCash, monthOccurrences, shiftMonth, type DayCash } from '@/lib/scheduled';
import { useFinanceStore } from '@/lib/store';
import { cn } from '@/lib/utils';

const TONE = { moneyIn: ['+', 'text-success', 'bg-success'], moneyOut: ['−', 'text-negative', 'bg-negative'] } as const;

/** One figure in a day's cell, no wider than the cell: it shrinks to fit, and where it
 *  would be too small to read it is rounded to three figures. The button's name and the
 *  rows below have it in full. */
function CellAmount({ value, flow }: { value: number; flow: keyof typeof TONE }) {
  const { plain, plainShort, privacy } = useMoney();
  const [sign, text, dot] = TONE[flow];
  if (privacy) return <span data-slot="day-dot" className={cn('my-1 size-1.5 rounded-full', dot)} />;
  const line = (figure: string, className?: string) => (
    <span className={cn('leading-4 font-medium whitespace-nowrap', className)} style={{ fontSize: `min(0.75rem, ${Math.round(165 / (figure.length + 1))}cqw)` }}>
      {sign}{figure}
    </span>
  );
  const exact = plain(value);
  const roomFor = exact.length > 9 ? ['@[64px]:hidden', 'hidden @[64px]:inline'] : exact.length > 6 ? ['@[46px]:hidden', 'hidden @[46px]:inline'] : null;
  return (
    <span data-slot="day-amount" className={cn('flex h-4 items-center', text)}>
      {roomFor ? <>{line(plainShort(value), roomFor[0])}{line(exact, roomFor[1])}</> : line(exact)}
    </span>
  );
}

/** A month with the money scheduled on each day, then the dates themselves: the whole
 *  month's by day, or the picked day's. */
export function ScheduledCalendar() {
  const t = useTranslations('scheduled.calendar');
  const words = useScheduledWords();
  const { base, fmt, privacy } = useMoney();
  const { today, items, context, month, setMonth, day: picked, setDay } = useScheduled();
  const accounts = useFinanceStore((s) => s.accounts);
  const rates = useFinanceStore((s) => s.exchangeRates);

  const occurrences = useMemo(() => monthOccurrences(items.map((i) => i.template), month, context), [items, month, context]);
  const cash = useMemo(() => monthCash(occurrences, base, { accounts, rates }), [occurrences, base, accounts, rates]);

  const [year, monthNumber] = month.split('-').map(Number);
  const firstWeekday = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay();
  const days = Array.from({ length: new Date(Date.UTC(year, monthNumber, 0)).getUTCDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const months = Array.from({ length: 12 }, (_, i) => [String(i + 1).padStart(2, '0'), words.monthName(i)] as const);
  // Centred on the year on screen, so that one is always among them.
  const years = Array.from({ length: 13 }, (_, i) => String(year - 6 + i));

  /** What a day holds, in words. */
  const describe = (date: string, day: DayCash | undefined) => {
    const all = occurrences.filter((o) => o.date === date);
    const skipped = all.filter((o) => o.state === 'skipped').length;
    return [
      words.dayInFull(date),
      t('dayItems', { count: all.length - skipped }),
      day?.moneyIn && `${t('in')}${privacy ? '' : ` ${fmt(day.moneyIn)}`}`,
      day?.moneyOut && `${t('out')}${privacy ? '' : ` ${fmt(day.moneyOut)}`}`,
      skipped > 0 && t('daySkipped', { count: skipped }),
    ].filter(Boolean).join(', ');
  };

  const shown = picked ? [picked] : [...new Set(occurrences.map((o) => o.date))];
  const picker = 'h-8 gap-1 border-0 bg-transparent px-1.5 text-[15px] font-semibold shadow-none dark:bg-transparent';
  return (
    <div data-slot="scheduled-calendar" className="flex flex-col gap-5">
      <Card className="p-3 md:p-4">
        <div className="flex flex-wrap items-center justify-between gap-y-1">
          <div className="flex items-center">
            <Select value={month.slice(5)} onValueChange={(m) => setMonth(`${year}-${m}`)} items={Object.fromEntries(months)}>
              <SelectTrigger size="sm" aria-label={t('month')} className={picker}><SelectValue /></SelectTrigger>
              <SelectContent>
                {months.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={String(year)} onValueChange={(y) => setMonth(`${y}-${month.slice(5)}`)} items={Object.fromEntries(years.map((y) => [y, y]))}>
              <SelectTrigger size="sm" aria-label={t('year')} className={picker}><SelectValue /></SelectTrigger>
              <SelectContent>
                {years.map((y) => <SelectItem key={y} value={y}>{y}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="ml-auto flex items-center gap-1">
            <Button variant="ghost" size="sm" className="text-primary px-2" onClick={() => { setMonth(today!.slice(0, 7)); setDay(today); }}>{t('today')}</Button>
            <Button variant="outline" size="icon" className="size-8 rounded-full" aria-label={t('prevMonth')} onClick={() => setMonth(shiftMonth(month, -1))}><ChevL size={14} /></Button>
            <Button variant="outline" size="icon" className="size-8 rounded-full" aria-label={t('nextMonth')} onClick={() => setMonth(shiftMonth(month, 1))}><Chev size={14} /></Button>
          </div>
        </div>

        <dl data-slot="month-cash" className="flex flex-wrap gap-x-5 gap-y-0.5 px-1.5 pt-1 pb-3 text-[13px]">
          {(['in', 'out'] as const).map((flow) => {
            const value = flow === 'in' ? cash.moneyIn : -cash.moneyOut;
            return (
              <div key={flow} className="flex gap-1.5 whitespace-nowrap">
                <dt className="text-muted-foreground">{t(flow)}</dt>
                <dd><Amount value={value} signed kind={value ? (flow === 'in' ? 'income' : 'expense') : 'inherit'} className="font-medium" /></dd>
              </div>
            );
          })}
        </dl>
        {cash.unrated.length > 0 && (
          <p className="text-warning px-1.5 pb-3 text-[13px]">{t('unrated', { names: cash.unrated.map((u) => `${u.name} (${u.currency})`).join(', ') })}</p>
        )}

        <div aria-hidden className="text-muted-foreground mb-1 grid grid-cols-7 gap-1 text-center text-xs">
          {Array.from({ length: 7 }, (_, i) => <div key={i}>{words.weekday(i, 'short')}</div>)}
        </div>
        {/* One height for every month, so the rows below stay put when it changes. */}
        <div className="grid h-[23rem] auto-rows-fr grid-cols-7 gap-1 md:h-[25rem]">
          {days.map((date, i) => {
            const day = cash.days.get(date);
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
                {day?.moneyIn ? <CellAmount value={day.moneyIn} flow="moneyIn" /> : null}
                {day?.moneyOut ? <CellAmount value={day.moneyOut} flow="moneyOut" /> : null}
              </button>
            );
          })}
        </div>
      </Card>

      {shown.length === 0 && <EmptyState size="sm" title={t('nothingInMonth')} />}
      {shown.map((date) => {
        const rows = occurrences.filter((o) => o.date === date);
        return (
          <section key={date} data-slot="scheduled-day">
            <SectionHeader
              title={words.dayInMonth(date)}
              action={picked && (
                <Button variant="link" size="sm" className="h-auto py-0 pr-4 pl-0 text-[13px]" onClick={() => setDay(null)}>{t('wholeMonth')}</Button>
              )}
            />
            {rows.length === 0 ? <EmptyState size="sm" title={t('nothingOnDay')} /> : (
              <ListCard>
                {rows.map((o) => <ScheduledRow key={o.template.id} item={items.find((i) => i.template.id === o.template.id)!} occurrence={o} />)}
              </ListCard>
            )}
          </section>
        );
      })}
    </div>
  );
}
