'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { SearchButton } from '@/components/command-palette';
import { DetectedCharges } from '@/components/detected-charges';
import { EmptyState } from '@/components/empty-state';
import { Plus } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { ScheduledCalendar } from '@/components/scheduled-calendar';
import { useScheduledForm } from '@/components/scheduled-form-dialog';
import { useScheduled } from '@/components/scheduled-provider';
import { ScheduledRow } from '@/components/scheduled-row';
import { Button } from '@/components/ui/button';
import { HeaderButton } from '@/components/ui/header-button';
import { ListCard } from '@/components/ui/list-card';
import { PillGroup } from '@/components/ui/pill-group';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SectionHeader } from '@/components/ui/section-header';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useHydrated } from '@/components/use-hydrated';
import { useScheduledWords } from '@/components/use-scheduled-words';
import { scheduledGroups } from '@/lib/scheduled';
import { monthHeading } from '@/shared/select';
import { useFinanceStore } from '@/lib/store';
import { cn } from '@/lib/utils';

const VIEWS = ['calendar', 'list'] as const;

/** The list on /scheduled, and beside the calendar or an open item: by the month each
 *  is next due in. Where there is room for one column only, a switch shows the calendar
 *  in its place, and comes up on it, as on iOS. */
export function ScheduledList({ selectedId }: { selectedId: string | null }) {
  const t = useTranslations('scheduled');
  const locale = useLocale();
  const { active, activeId } = useLedger();
  const { today, items } = useScheduled();
  const words = useScheduledWords();
  const refused = items.filter((item) => item.refused.length > 0);
  const { openCreate } = useScheduledForm();
  const hasAccount = useFinanceStore((s) => s.accounts.some((a) => a.ledgerId === activeId && a.isActive !== false));
  const hydrated = useHydrated();
  const [view, setView] = useState<(typeof VIEWS)[number]>('calendar');

  const header = (
    <ScreenHeader
      title={t('title')}
      trailing={<><SearchButton /><HeaderButton aria-label={t('newAria')} disabled={!hydrated} onClick={openCreate}><Plus size={18} /></HeaderButton></>}
    />
  );
  // Wait for the first server load, and for the user's own date.
  if (!hydrated || !today) return <MobilePage header={header}><PageSkeleton rows={5} /></MobilePage>;

  return (
    <MobilePage header={header}>
      <PageBody className="columns:pr-4 flex flex-col gap-4">
        <SectionHeader
          className="mb-0 max-md:hidden"
          title={t('allScheduled')}
          action={<Button size="sm" variant="outline" aria-label={t('newAria')} onClick={openCreate}><Plus size={14} />{t('newButton')}</Button>}
        />
        {items.length === 0 ? (
          <>
            <EmptyState
              title={t.rich('empty.title', { ledger: () => <span className="text-foreground font-medium">{active.name}</span> })}
              description={t(hasAccount ? 'empty.description' : 'empty.noAccount')}
              action={hasAccount && <Button size="sm" onClick={openCreate}><Plus size={14} />{t('newAria')}</Button>}
              className="px-6"
            />
            <DetectedCharges />
          </>
        ) : (
          <>
            {refused.length > 0 && (
              <p data-slot="scheduled-refused" className="text-warning px-4 text-[13px]">
                {t('refused', { dates: refused.map((item) => `${item.template.name} (${words.days(item.refused)})`).join(', ') })}
              </p>
            )}
            <PillGroup
              aria-label={t('views.aria')}
              items={VIEWS.map((id) => ({ id, label: t(`views.${id}`) }))}
              value={view}
              onChange={setView}
              stretch
              className="columns:hidden flex p-1"
              itemClassName="h-9 text-[13px] font-medium"
            />
            {view === 'calendar' && <div className="columns:hidden"><ScheduledCalendar /></div>}
            <div data-slot="scheduled-list" className={cn('flex-col gap-5', view === 'list' ? 'flex' : 'columns:flex hidden')}>
              {scheduledGroups(items).map(({ month, items: rows }) => (
                <section key={month ?? 'ended'}>
                  <SectionHeader title={month ? monthHeading(month, locale) : t('list.ended')} />
                  <ListCard>
                    {rows.map((item) => <ScheduledRow key={item.template.id} item={item} current={item.template.id === selectedId} />)}
                  </ListCard>
                </section>
              ))}
              <DetectedCharges />
            </div>
          </>
        )}
      </PageBody>
    </MobilePage>
  );
}
