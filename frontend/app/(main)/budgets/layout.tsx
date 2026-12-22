'use client';

import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { BudgetsList } from '@/components/budgets-list';
import { ColumnFrame } from '@/components/column-frame';

// The list and the open budget share one frame, as Accounts does.
export default function BudgetsLayout({ children }: { children: React.ReactNode }) {
  const openId = useParams<{ id?: string }>().id ?? null;
  const t = useTranslations('budgets');
  return (
    <ColumnFrame listLabel={t('allBudgets')} list={<BudgetsList selectedId={openId} />} openId={openId}>
      {children}
    </ColumnFrame>
  );
}
