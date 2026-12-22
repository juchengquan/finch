'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useToday } from '@/components/use-today';
import { dayName } from '@/lib/month-label';
import type { ScheduledItem } from '@/lib/scheduled';

const at = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`);

/** What the Scheduled pages call days, frequencies and what is next, in the app's
 *  language. The same words on a row, in a menu and on an item's page. */
export function useScheduledWords() {
  const locale = useLocale();
  const today = useToday();
  const t = useTranslations('scheduled');
  const format = (iso: string, options: Intl.DateTimeFormatOptions) =>
    at(iso).toLocaleDateString(locale, { ...options, timeZone: 'UTC' });

  /** "Dec 25", or "Jan 1, 2027" outside this year. */
  const day = (iso: string) =>
    format(iso, { month: 'short', day: 'numeric', ...(today?.slice(0, 4) === iso.slice(0, 4) ? {} : { year: 'numeric' }) });

  return {
    day,
    /** "Oct 1, Nov 1, Dec 1, +2": the first three of them. */
    days: (dates: readonly string[]) =>
      [...dates.slice(0, 3).map(day), ...(dates.length > 3 ? [`+${dates.length - 3}`] : [])].join(', '),
    /** "Fri, Dec 25": a day of the month on screen. */
    dayInMonth: (iso: string) => dayName(iso, locale),
    /** "Friday, December 25, 2026", for a screen reader. */
    dayInFull: (iso: string) => format(iso, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
    /** 0 is Sunday, as `weekDay` has it. */
    weekday: (index: number, width: 'short' | 'long') => format(`2026-02-0${index + 1}`, { weekday: width }),
    monthName: (index: number) => format(`2026-${String(index + 1).padStart(2, '0')}-01`, { month: 'long' }),
    frequency: (frequency: string) =>
      frequency === 'once' ? t('row.once') : t.has(`form.frequencies.${frequency}`) ? t(`form.frequencies.${frequency}`) : frequency,
    /** "next Dec 25", "overdue Dec 18", or why nothing is next. */
    next: ({ due, ended }: ScheduledItem) =>
      due ? t(due.overdue ? 'row.overdue' : 'row.next', { date: day(due.date) })
        : ended?.why === 'ended' ? t('row.ended', { date: day(ended.date) })
          : t(ended?.why === 'complete' ? 'row.complete' : 'row.nothingLeft'),
  };
}
