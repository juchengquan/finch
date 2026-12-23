'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import type { ErrorWithI18n } from '@/shared/i18n-error';

/** An error as the reader's language says it: the server's code when it has one, its
 *  own words otherwise. No answer at all (fetch throws a TypeError) is said as that. */
export function useErrorText(): (error: unknown) => string {
  const t = useTranslations();
  return useCallback((error) => {
    const { code, params } = (error ?? {}) as Partial<ErrorWithI18n>;
    if (code && t.has(code)) return t(code, params);
    if (error instanceof TypeError) return t('error.noAnswer');
    return error instanceof Error && error.message ? error.message : t('error.noAnswer');
  }, [t]);
}
