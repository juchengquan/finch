'use client';

import { DETAIL_WIDTH } from '@/components/detail-header';
import { PageBody } from '@/components/mobile-page';
import { ScheduledCalendar } from '@/components/scheduled-calendar';
import { useScheduled } from '@/components/scheduled-provider';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useHydrated } from '@/components/use-hydrated';
import { cn } from '@/lib/utils';

// The list itself is in layout.tsx; the calendar stands beside it while nothing is
// open. On a phone it is one of the list's two views instead.
export default function ScheduledPage() {
  const { today } = useScheduled();
  const hydrated = useHydrated();
  return (
    <PageBody className={cn(DETAIL_WIDTH, 'columns:pl-4 pt-6')}>
      {hydrated && today ? <ScheduledCalendar /> : <PageSkeleton rows={5} />}
    </PageBody>
  );
}
