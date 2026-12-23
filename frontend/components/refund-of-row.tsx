'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CategoryGlyph } from '@/components/category-glyph';
import { Sync } from '@/components/icons';
import { useLookups } from '@/components/use-lookups';
import { useMoney } from '@/components/use-money';
import { FormPickRow, RowNote } from '@/components/ui/form-row';
import { SearchPicker, type PickerOption } from '@/components/ui/search-picker';
import { kindOf } from '@/shared/select';
import { useFinanceStore } from '@/lib/store';
import type { Tx } from '@/shared/types/transactions';

/** The purchase a refund is for. It has to be a real one: confirmed spending in the
 *  same ledger. */
export function RefundOfRow({ refund, ledgerId, amount, value, unlinked, error, onChange }: {
  /** The entry that is the refund: it can't be its own purchase. */
  refund: string;
  ledgerId: string;
  /** What came back, in the ledger's base, to compare with the purchase. */
  amount: number;
  value: string | null;
  /** A refund already, but of no purchase, or of one that is gone. */
  unlinked: boolean;
  error?: string;
  onChange: (purchase: Tx) => void;
}) {
  const t = useTranslations('txn.refundOf');
  const [open, setOpen] = useState(false);
  const { fmt } = useMoney();
  const { catById } = useLookups();
  const transactions = useFinanceStore((s) => s.transactions);
  const purchase = transactions.find((tx) => tx.id === value);
  const options = useMemo<PickerOption[]>(() => {
    if (!open) return [];
    return transactions
      .filter((tx) => tx.entryId !== refund && (tx.ledgerId ?? 'personal') === ledgerId && !tx.pending && !tx.transferGroupId && kindOf(tx) === 'expense')
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .map((tx) => {
        const category = tx.category ? catById(tx.category) : null;
        return {
          id: tx.id,
          label: tx.merchant,
          detail: `${tx.date} · ${fmt(Math.abs(tx.amount))}`,
          showDetail: true,
          leading: <CategoryGlyph icon={category?.icon} color={category?.color} />,
        };
      });
  }, [open, transactions, refund, ledgerId, catById, fmt]);
  const over = purchase !== undefined && amount > Math.abs(purchase.amount) + 0.005;
  return (
    <>
      <FormPickRow
        icon={Sync}
        tone="merchant"
        label={t('label')}
        value={purchase && `${purchase.merchant} · ${purchase.date}`}
        placeholder={t(unlinked ? 'unlinked' : 'placeholder')}
        note={error
          ? <RowNote tone="error">{error}</RowNote>
          : over ? <RowNote tone="warning">{t('over', { amount: fmt(Math.abs(purchase.amount)) })}</RowNote> : undefined}
        onClick={() => setOpen(true)}
      />
      <SearchPicker
        open={open}
        onOpenChange={setOpen}
        title={t('label')}
        searchLabel={t('search')}
        options={options}
        selected={value}
        onPick={(id) => onChange(transactions.find((tx) => tx.id === id)!)}
        emptyText={t('none')}
      />
    </>
  );
}
