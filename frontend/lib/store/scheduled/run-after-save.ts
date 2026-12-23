import { occurrencesUpTo } from '@/shared/recurrence';
import type { ScheduledTemplate } from '@/shared/types/scheduled';

/** Whether the generator has to run now that this write is saved, and not only on the
 *  next load. That one may come on a later day, and starts after the day the generator
 *  last ran, so a date due today would never be booked: one an item was saved with, or
 *  one unskipped. An auto-post item is also covered from its first run; until then its
 *  past dates read overdue (`missedFloor`). */
export function needsRunAfter(
  action: string, args: Record<string, unknown> | undefined, items: readonly ScheduledTemplate[], today: string,
): boolean {
  if (action === 'unskipScheduledOccurrence') return args?.date === today;
  if (action !== 'createScheduled' && action !== 'updateScheduled') return false;
  const item = items.find((t) => t.id === args?.id);
  return !!item && (!!item.autoPost || occurrencesUpTo(item, today).at(-1) === today);
}
