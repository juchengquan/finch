// frontend/components/ui/refund-badge.tsx — extracted from
// components/refund-badge.tsx (16 lines; PR 4). Marks a `kind='refund'`
// row in transaction lists: a positive entry that nets against its
// category rather than counting as income.
'use client';

import { useTranslations } from 'next-intl';
import { Sync } from '@/components/icons';

export function RefundBadge() {
  const t = useTranslations('badges');
  return (
    <span className="bg-success/10 text-success inline-flex shrink-0 items-center gap-1 rounded-full px-2 text-[11px] leading-[18px]">
      <Sync size={9} />
      {t('refund')}
    </span>
  );
}
