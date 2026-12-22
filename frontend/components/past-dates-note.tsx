'use client';

import { useTranslations } from 'next-intl';
import { useToday } from '@/components/use-today';

/** Under the scheduled form's Auto-post: finch adds nothing dated before the day an item
 *  is saved, so a start in the past would otherwise read as a promise to. As on iOS.
 *  `generates`: whether finch adds its dates at all (`generatesItself`). */
export function PastDatesNote({ startDate, recurring, isNew, autoPost, generates }: {
  startDate: string; recurring: boolean; isNew: boolean; autoPost: boolean; generates: boolean;
}) {
  const t = useTranslations('scheduled.form.past');
  const today = useToday();
  if (!generates || !today || !startDate || startDate >= today) return null;
  // A saved one-off on a past day may have been posted long since.
  if (!recurring && !isNew) return null;
  return (
    <p data-slot="past-dates" className="text-muted-foreground text-xs">
      {t(!recurring ? 'once' : autoPost ? 'auto' : 'confirm')}
    </p>
  );
}
