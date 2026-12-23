'use client';

import { useTranslations } from 'next-intl';
import { useDayWords } from '@/components/use-day-words';
import type { ScheduledItem } from '@/lib/scheduled';

/** What the Scheduled pages call days, frequencies and what is next, in the app's
 *  language. The same words on a row, in a menu and on an item's page. */
export function useScheduledWords() {
  const t = useTranslations('scheduled');
  const words = useDayWords();
  const { day } = words;

  return {
    ...words,
    /** "Oct 1, Nov 1, Dec 1, +2": the first three of them. */
    days: (dates: readonly string[]) =>
      [...dates.slice(0, 3).map(day), ...(dates.length > 3 ? [`+${dates.length - 3}`] : [])].join(', '),
    frequency: (frequency: string) =>
      frequency === 'once' ? t('row.once') : t.has(`form.frequencies.${frequency}`) ? t(`form.frequencies.${frequency}`) : frequency,
    /** "next Dec 25", "overdue Dec 18", or why nothing is next. */
    next: ({ due, ended }: ScheduledItem) =>
      due ? t(due.overdue ? 'row.overdue' : 'row.next', { date: day(due.date) })
        : ended?.why === 'ended' ? t('row.ended', { date: day(ended.date) })
          : t(ended?.why === 'complete' ? 'row.complete' : 'row.nothingLeft'),
  };
}
