'use client';

import { useTranslations } from 'next-intl';
import { ColumnPlaceholder } from '@/components/column-frame';
import { Target } from '@/components/icons';

// The list itself is in layout.tsx; this is what stands beside it.
export default function BudgetsPage() {
  const t = useTranslations('budgets');
  return <ColumnPlaceholder icon={Target} title={t('selectBudget')} />;
}
