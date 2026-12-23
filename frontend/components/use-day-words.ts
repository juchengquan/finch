'use client';

import { useLocale } from 'next-intl';
import { useToday } from '@/components/use-today';
import { dayName } from '@/lib/month-label';

const at = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`);

/** What days, weekdays and months are called, in the app's language. */
export function useDayWords() {
  const locale = useLocale();
  const today = useToday();
  const format = (iso: string, options: Intl.DateTimeFormatOptions) =>
    at(iso).toLocaleDateString(locale, { ...options, timeZone: 'UTC' });
  return {
    /** "Dec 25", or "Jan 1, 2027" outside this year. */
    day: (iso: string) =>
      format(iso, { month: 'short', day: 'numeric', ...(today?.slice(0, 4) === iso.slice(0, 4) ? {} : { year: 'numeric' }) }),
    /** "Fri, Dec 25": a day of the month on screen. */
    dayInMonth: (iso: string) => dayName(iso, locale),
    /** "Friday, December 25, 2026", for a screen reader. */
    dayInFull: (iso: string) => format(iso, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
    /** 0 is Sunday, as `weekDay` has it. */
    weekday: (index: number, width: 'short' | 'long') => format(`2026-02-0${index + 1}`, { weekday: width }),
    monthName: (index: number) => format(`2026-${String(index + 1).padStart(2, '0')}-01`, { month: 'long' }),
  };
}
