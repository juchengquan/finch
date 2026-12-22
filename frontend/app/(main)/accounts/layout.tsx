'use client';

import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AccountsList } from '@/components/accounts-list';
import { ColumnFrame } from '@/components/column-frame';

// The list and the open account share one frame, so /accounts and /accounts/<id>
// are the same list: beside the account on a wide window, under it on a narrow one.
export default function AccountsLayout({ children }: { children: React.ReactNode }) {
  const openId = useParams<{ id?: string }>().id ?? null;
  const t = useTranslations('accounts');
  return (
    <ColumnFrame listLabel={t('allAccounts')} list={<AccountsList selectedId={openId} />} openId={openId}>
      {children}
    </ColumnFrame>
  );
}
