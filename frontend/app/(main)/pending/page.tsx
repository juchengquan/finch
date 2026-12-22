'use client';

import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Check } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/empty-state';
import { ScreenHeader } from '@/components/ui/screen-header';
import { PendingRow, PendingTransferRow, groupPendingItems } from '@/components/pending-row';
import { useLedger } from '@/components/ledger-provider';
import { useToday } from '@/components/use-today';
import { useFinanceStore } from '@/lib/store';
import { isDuePending } from '@/lib/select';

export default function PendingPage() {
  const { activeId } = useLedger();
  const allTxns = useFinanceStore((s) => s.transactions);
  const confirmAllPending = useFinanceStore((s) => s.confirmAllPending);
  const t = useTranslations('pending');

  const pending = allTxns.filter((tx) => tx.pending && (tx.ledgerId ?? 'personal') === activeId);
  // A transfer entry has two pending account legs; show it as one row.
  const items = groupPendingItems(pending);
  // The bulk button covers only what is due by the user's own day; a row dated
  // later stays listed, to be confirmed on its own. The count, the optimistic
  // flip and the server all take the same day.
  const today = useToday();
  const dueCount = today
    ? groupPendingItems(pending.filter((tx) => isDuePending(tx, activeId, today))).length
    : 0;

  return (
    <MobilePage
      header={<ScreenHeader title={t('title')} back backHref="/activity" />}
    >
      <PageBody>
        {items.length === 0 ? (
          <EmptyState title={t('empty')} />
        ) : (
          <>
            <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <p className="text-muted-foreground text-sm">
                <span className="text-foreground font-semibold">{items.length} {t('items')}</span>
                {' · '}
                {t('intro')}
              </p>
              <Button
                className="h-10 shrink-0 md:h-9"
                disabled={!today || dueCount === 0}
                onClick={() => {
                  if (!today || dueCount === 0) return;
                  confirmAllPending(activeId, today);
                  toast.success(t('confirmedDueToast', { count: dueCount }));
                }}
              >
                <Check size={14} />
                {t('confirmDue', { count: dueCount })}
              </Button>
            </div>

            {items.map((item) => (item.kind === 'transfer'
              ? <PendingTransferRow key={item.key} legs={item.legs} />
              : <PendingRow key={item.key} tx={item.tx} />))}
          </>
        )}
      </PageBody>
    </MobilePage>
  );
}
