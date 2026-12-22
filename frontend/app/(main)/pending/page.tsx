'use client';

import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Check } from '@/components/icons';
import { MobilePage } from '@/components/mobile-page';
import { SchemaChip } from '@/components/ui/schema-chip';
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
      header={<ScreenHeader title={t('title')} />}
    >
      <div className="px-5 pb-[120px]">
        <div className="px-1 pb-5">
          <SchemaChip label="status = pending" />
          <div className="mt-1.5 font-sans text-[44px] leading-none tracking-[-1.6px]">
            {items.length} <span className="text-muted-foreground italic">{t('items')}</span>
          </div>
          <div className="text-secondary-foreground mt-1.5 text-[13px]">
            {t('intro')}
          </div>
        </div>

        {items.length === 0 ? (
          <div className="text-muted-foreground py-16 text-center text-sm">
            {t('empty')}
          </div>
        ) : (
          <>
            <div className="mb-3.5 flex gap-2">
              <button
                type="button"
                disabled={!today || dueCount === 0}
                onClick={() => {
                  if (!today || dueCount === 0) return;
                  confirmAllPending(activeId, today);
                  toast.success(t('confirmedDueToast', { count: dueCount }));
                }}
                className="bg-foreground text-background flex h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Check size={14} />
                {t('confirmDue', { count: dueCount })}
              </button>
            </div>

            {items.map((item) => (item.kind === 'transfer'
              ? <PendingTransferRow key={item.key} legs={item.legs} />
              : <PendingRow key={item.key} tx={item.tx} />))}
          </>
        )}
      </div>
    </MobilePage>
  );
}
