'use client';

import { useTranslations } from 'next-intl';
import { isAccountType } from '@/lib/account-types';

/** What an account's type is called, in the reader's language. */
export function useAccountTypeName(): (type: string) => string {
  const t = useTranslations('accounts.types');
  return (type) => (isAccountType(type) ? t(type) : type);
}
