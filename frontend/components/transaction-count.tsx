'use client';

import { useTranslations } from 'next-intl';

/** How many transactions a row stands for: a bare number to look at, in words to hear. */
export function TransactionCount({ count }: { count: number }) {
  const t = useTranslations('filed');
  return (
    <span data-slot="transaction-count">
      <span aria-hidden>{count}</span>
      <span className="sr-only">{t('count', { count })}</span>
    </span>
  );
}
