'use client';

import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Plus } from '@/components/icons';
import { useAddExpense } from '@/components/add-expense-dialog';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { CategoryGlyph } from '@/components/category-glyph';
import { useOpenEntry, useTransactionDialog } from '@/components/transaction-dialog';
import { Amount } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { HeaderButton } from '@/components/ui/header-button';
import { ListCard } from '@/components/ui/list-card';
import { MoneyRow } from '@/components/ui/money-row';
import { ScreenHeader } from '@/components/ui/screen-header';
import { PageSkeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/empty-state';
import { useLedger } from '@/components/ledger-provider';
import { useHydrated } from '@/components/use-hydrated';
import { useMoney } from '@/components/use-money';
import { useUndoToast } from '@/components/use-undo-toast';
import { RowActions } from '@/components/row-actions';
import { useFinanceStore } from '@/lib/store';
import { selectTransfers } from '@/shared/select';

/** Every transfer of the ledger, also the halves of those with another ledger. Adding
 *  and editing one use the same forms as any other transaction. */
export default function TransfersPage() {
  const { activeId } = useLedger();
  const { native } = useMoney();
  const t = useTranslations('transfers');
  const { openAddExpense } = useAddExpense();
  const { openTransaction } = useTransactionDialog();
  const openEntry = useOpenEntry();
  const deleteTransfer = useFinanceStore((s) => s.deleteTransfer);
  const deleteInterledgerTransfer = useFinanceStore((s) => s.deleteInterledgerTransfer);
  const undoToast = useUndoToast();
  const allTxns = useFinanceStore((s) => s.transactions);
  const accountRows = useFinanceStore((s) => s.accounts);
  const transfers = selectTransfers(allTxns, accountRows, activeId);
  const hydrated = useHydrated();
  const add = () => openAddExpense({ type: 'transfer' });

  const header = (
    <ScreenHeader
      title={t('title')}
      back
      backHref="/accounts"
      trailing={<HeaderButton aria-label={t('newAria')} disabled={!hydrated} onClick={add}><Plus size={18} /></HeaderButton>}
    />
  );
  if (!hydrated) return <MobilePage header={header}><PageSkeleton rows={5} /></MobilePage>;

  return (
    <MobilePage header={header}>
      <PageBody>
        <div className="mb-4 flex items-center justify-between gap-3">
          <p className="text-muted-foreground text-sm">{t('intro')}</p>
          {/* Desktop: the header with the + is the phone's. */}
          <Button size="sm" variant="outline" className="hidden shrink-0 md:flex" onClick={add}>
            <Plus size={14} />
            {t('newButton')}
          </Button>
        </div>

        {transfers.length === 0 && (
          <EmptyState
            icon="swap"
            title={t('empty.title')}
            description={t('empty.description')}
          />
        )}

        {transfers.length > 0 && <ListCard>{transfers.map((tg) => (
          <MoneyRow
            key={tg.id}
            leading={<CategoryGlyph kind="transfer" />}
            title={`${tg.fromName ?? '—'} → ${tg.toName ?? '—'}`}
            badges={tg.betweenLedgers && (
              <Badge>{t('row.betweenLedgers')}</Badge>
            )}
            subtitle={[
              tg.date.replace(/-/g, '/'),
              tg.time?.slice(0, 5),
              tg.fromCurrency !== tg.toCurrency && tg.amount > 0
                ? `→ ${native(tg.toAmount, tg.toCurrency)} @ ${(tg.toAmount / tg.amount).toFixed(4)}`
                : null,
              tg.note,
            ].filter(Boolean).join(' · ')}
            amount={<Amount value={tg.amount} currency={tg.fromCurrency} />}
            stripe="transfer"
            onPress={() => openTransaction(tg.id)}
            current={tg.id === openEntry}
            trailing={
              <RowActions
                onEdit={() => openTransaction(tg.id)}
                onDelete={() => {
                  void (tg.betweenLedgers ? deleteInterledgerTransfer : deleteTransfer)(tg.id).then((r) => {
                    if (r.ok) undoToast({ message: t('row.deletedToast'), count: 1, undo: r.undo });
                  });
                }}
                confirmTitle={t('row.deleteTitle')}
                confirmDescription={t('row.deleteDescription', { from: tg.fromName ?? '—', to: tg.toName ?? '—' })}
              />
            }
          />
        ))}</ListCard>}
      </PageBody>
    </MobilePage>
  );
}
