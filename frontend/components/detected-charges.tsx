'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { CategoryGlyph } from '@/components/category-glyph';
import { useLedger } from '@/components/ledger-provider';
import { useScheduledForm } from '@/components/scheduled-form-dialog';
import { useScheduled } from '@/components/scheduled-provider';
import { Amount } from '@/components/ui/amount';
import { GroupCard } from '@/components/ui/group-card';
import { MoneyRow, RowDetails } from '@/components/ui/money-row';
import { useClosedGroups } from '@/components/use-closed-groups';
import { useLookups } from '@/components/use-lookups';
import { useMoney } from '@/components/use-money';
import { useScheduledWords } from '@/components/use-scheduled-words';
import { detectRecurring } from '@/lib/detect-recurring';
import { useFinanceStore } from '@/lib/store';

/** The end of the Scheduled list: merchants that charge regularly and have no item yet,
 *  as on iOS. Pressing one opens a new item filled in from it; nothing is saved by that.
 *  Nothing at all when there are none. It can be folded, not dismissed. */
export function DetectedCharges() {
  const t = useTranslations('scheduled');
  const { activeId } = useLedger();
  const { today, items } = useScheduled();
  const { openFromCharge } = useScheduledForm();
  const { fmt } = useMoney();
  const { catById } = useLookups();
  const words = useScheduledWords();
  const groups = useClosedGroups('scheduled', activeId);
  const transactions = useFinanceStore((s) => s.transactions);
  const charges = useMemo(
    () => (today ? detectRecurring(transactions, activeId, today, items.map((item) => item.template)).filter((c) => !c.isScheduled) : []),
    [transactions, activeId, today, items],
  );
  if (charges.length === 0) return null;
  return (
    <div data-slot="detected-charges">
      <GroupCard
        title={t('list.detected')}
        figure={t('list.detectedPerMonth', { amount: fmt(charges.reduce((sum, c) => sum + c.monthlyEstimate, 0)) })}
        open={groups.isOpen('detected')}
        onOpenChange={(open) => groups.setOpen('detected', open)}
      >
        <p className="text-muted-foreground px-4 py-2.5 text-[13px]">{t('list.detectedHint')}</p>
        {charges.map((c) => {
          const category = c.categoryId ? catById(c.categoryId) : null;
          return (
            <MoneyRow
              key={c.id}
              leading={<CategoryGlyph icon={category?.icon} color={category?.color} kind="expense" />}
              title={c.merchantName}
              subtitle={
                <RowDetails
                  lines={3}
                  name={<span className="inline-block first-letter:uppercase">{words.frequency(c.cadence)}</span>}
                  when={t('row.nextAbout', { date: words.day(c.nextEstimatedDate) })}
                />
              }
              amount={<Amount value={-c.averageAmount} />}
              stripe="expense"
              onPress={() => openFromCharge(c)}
            />
          );
        })}
      </GroupCard>
    </div>
  );
}
