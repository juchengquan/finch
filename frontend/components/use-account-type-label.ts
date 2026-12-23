'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { isAccountType } from '@/shared/account-types';

/** An account type in the reader's language. */
export function useAccountTypeLabel(): (type: string) => string {
  const t = useTranslations('accounts.types');
  return useCallback((type) => (isAccountType(type) ? t(type) : type), [t]);
}
