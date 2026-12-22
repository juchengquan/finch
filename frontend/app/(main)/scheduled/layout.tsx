'use client';

import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ColumnFrame } from '@/components/column-frame';
import { ScheduledFormProvider } from '@/components/scheduled-form-dialog';
import { ScheduledList } from '@/components/scheduled-list';
import { ScheduledProvider } from '@/components/scheduled-provider';

// The list and the calendar, or the open item in the calendar's place, share one frame,
// as Accounts does. The calendar's month and day are in the provider: page.tsx, which
// draws it, is gone while an item is open.
export default function ScheduledLayout({ children }: { children: React.ReactNode }) {
  const openId = useParams<{ id?: string }>().id ?? null;
  const t = useTranslations('scheduled');
  return (
    <ScheduledProvider>
      <ScheduledFormProvider>
        <ColumnFrame listLabel={t('allScheduled')} list={<ScheduledList selectedId={openId} />} openId={openId}>
          {children}
        </ColumnFrame>
      </ScheduledFormProvider>
    </ScheduledProvider>
  );
}
