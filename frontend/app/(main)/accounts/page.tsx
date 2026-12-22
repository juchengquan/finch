'use client';

import { useTranslations } from 'next-intl';
import { ColumnPlaceholder } from '@/components/column-frame';
import { Wallet } from '@/components/icons';

// The list itself is in layout.tsx; this is what stands beside it.
export default function AccountsPage() {
  const t = useTranslations('accounts');
  return <ColumnPlaceholder icon={Wallet} title={t('selectAccount')} />;
}
