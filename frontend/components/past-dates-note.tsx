'use client';

import { useTranslations } from 'next-intl';
import { RowNote } from '@/components/ui/form-row';
import { useToday } from '@/components/use-today';

interface PastDates { startDate: string; recurring: boolean; isNew: boolean; autoPost: boolean }

/** Under the scheduled form's Auto-post: finch adds nothing dated before the day an item
 *  is saved, so a start in the past would otherwise read as a promise to. As on iOS.
 *  `generates`: whether finch adds its dates at all (`generatesItself`). */
export function PastDatesNote({ startDate, recurring, isNew, autoPost, generates }: PastDates & { generates: boolean }) {
  const t = useTranslations('scheduled.form.past');
  const today = useToday();
  if (!generates || !today || !startDate || startDate >= today) return null;
  // A saved one-off on a past day may have been posted long since.
  if (!recurring && !isNew) return null;
  return (
    <span data-slot="past-dates" className="text-muted-foreground block text-[12px] leading-4">
      {t(!recurring ? 'once' : autoPost ? 'auto' : 'confirm')}
    </span>
  );
}

/** Why Auto-post does nothing for an item: its amount varies, or it is split. */
export type AutoPostBlock = 'amount' | 'splits';

/** What the Auto-post switch means for the item in the form: why it can't be used, or
 *  what happens on a due date. */
export function AutoPostNote({ block, ...past }: PastDates & { block: AutoPostBlock | null }) {
  const t = useTranslations('scheduled.form');
  const today = useToday();
  if (block) return <RowNote>{t(`autoPostOff.${block}`)}</RowNote>;
  if (today && past.startDate && past.startDate < today) return <PastDatesNote {...past} generates />;
  return <RowNote>{t(past.autoPost ? 'autoPostOn' : 'autoPostConfirm')}</RowNote>;
}
