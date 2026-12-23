// frontend/components/ui/refund-badge.tsx — extracted from
// components/refund-badge.tsx (16 lines; PR 4). Marks a `kind='refund'`
// row in transaction lists: a positive entry that nets against its
// category rather than counting as income.
'use client';

import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Sync } from '@/components/icons';

export function RefundBadge() {
  const t = useTranslations('badges');
  return (
    <Badge variant="success">
      <Sync size={9} />
      {t('refund')}
    </Badge>
  );
}
