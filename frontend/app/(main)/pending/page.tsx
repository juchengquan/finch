'use client';

import { useMemo } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/empty-state';
import { Check } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { PendingRow, usePendingActions } from '@/components/pending-row';
import { Button } from '@/components/ui/button';
import { ListCard } from '@/components/ui/list-card';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SectionHeader } from '@/components/ui/section-header';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useHydrated } from '@/components/use-hydrated';
import { useToday } from '@/components/use-today';
import { activityFeed, activityRows } from '@/lib/activity';
import { useFinanceStore } from '@/lib/store';

/** Everything pending, with the merchant each row will be filed under, and one button for
 *  all that is due. */
export default function PendingPage() {
  const t = useTranslations('pending');
  const { activeId } = useLedger();
  const hydrated = useHydrated();
  const today = useToday();
  const transactions = useFinanceStore((s) => s.transactions);
  const confirmAllPending = useFinanceStore((s) => s.confirmAllPending);
  const actions = usePendingActions();
  const rows = useMemo(() => activityRows(transactions.filter((tx) => tx.pending), activeId), [transactions, activeId]);
  const { due, upcoming } = activityFeed(rows, 0, today);

  // The rows under "To confirm" and no others: a later one is confirmed by itself. The
  // server takes the same day as the list.
  const confirmDue = async () => {
    if (!today) return;
    const count = due.length;
    if ((await confirmAllPending(activeId, today)).ok) toast.success(t('confirmedDueToast', { count }));
  };

  return (
    <MobilePage header={<ScreenHeader title={t('title')} back backHref="/activity" />}>
      {!hydrated ? <PageSkeleton rows={4} /> : (
        <PageBody className="flex flex-col gap-5">
          {rows.length === 0 ? <EmptyState title={t('empty')} /> : (
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <p className="text-muted-foreground px-4 text-[13px] leading-snug">{t('intro')}</p>
              <Button className="h-10 shrink-0 md:h-9" disabled={!today || due.length === 0} onClick={confirmDue}>
                <Check size={14} />
                {t('confirmDue', { count: due.length })}
              </Button>
            </div>
          )}
          {([['due', due], ['upcoming', upcoming]] as const).map(([kind, items]) => items.length > 0 && (
            <section key={kind}>
              <SectionHeader title={t(kind, { count: items.length })} />
              <ListCard>{items.map((row) => <PendingRow key={row.key} row={row} actions={actions} />)}</ListCard>
            </section>
          ))}
        </PageBody>
      )}
    </MobilePage>
  );
}
