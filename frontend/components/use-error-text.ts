'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { isOutdated } from '@/lib/outdated';
import type { ErrorWithI18n } from '@/shared/i18n-error';

/** An error as the reader's language says it: the server's code when it has one, its
 *  own words otherwise. No answer at all (fetch throws a TypeError) is said as that: check before
 *  doing it again, since a save may have been done, or try again where `again` says that is safe. Null for one the
 *  page says already, once for every save: finch was updated (components/update-notice.tsx).
 *  Then a form shows no message of its own; for a toast there is `failureToast`. */
export function useErrorText(): (error: unknown, how?: { again: boolean }) => string | null {
  const t = useTranslations();
  return useCallback((error, { again } = { again: false }) => {
    const noAnswer = again ? 'error.noAnswer' : 'error.checkFirst';
    if (isOutdated(error)) return null;
    const { code, params } = (error ?? {}) as Partial<ErrorWithI18n>;
    if (code && t.has(code)) return t(code, params);
    if (error instanceof TypeError) return t(noAnswer);
    return error instanceof Error && error.message ? error.message : t(noAnswer);
  }, [t]);
}
