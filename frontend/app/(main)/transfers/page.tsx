'use client';

import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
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
import { EmptyState } from '@/components/empty-state';
import { useLedger } from '@/components/ledger-provider';
import { useMoney } from '@/components/use-money';
import { RowActions } from '@/components/row-actions';
import { useFinanceStore } from '@/lib/store';
import { selectTransfers } from '@/lib/select';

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
  const allTxns = useFinanceStore((s) => s.transactions);
  const accountRows = useFinanceStore((s) => s.accounts);
  const transfers = selectTransfers(allTxns, accountRows, activeId);
  const add = () => openAddExpense('transfer');

  return (
    <MobilePage
      header={
        <ScreenHeader
          title={t('title')}
          back
          backHref="/accounts"
          trailing={<HeaderButton aria-label={t('newAria')} onClick={add}><Plus size={18} /></HeaderButton>}
        />
      }
    >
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
              <span className="bg-secondary text-secondary-foreground shrink-0 rounded-full px-2 text-[11px] leading-[18px]">
                {t('row.betweenLedgers')}
              </span>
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
                  (tg.betweenLedgers ? deleteInterledgerTransfer : deleteTransfer)(tg.id);
                  toast.success(t('row.deletedToast'));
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
