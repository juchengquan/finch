'use client';

import { useTranslations } from 'next-intl';
import { Check } from '@/components/icons';
import { FormControlRow } from '@/components/ui/form-row';
import { PillGroup } from '@/components/ui/pill-group';

export type TxStatus = 'confirmed' | 'pending';

const STATUSES: readonly TxStatus[] = ['confirmed', 'pending'];

/** Posted or pending. Without `onChange` it is only said. */
export function StatusRow({ value, onChange }: { value: TxStatus; onChange?: (status: TxStatus) => void }) {
  const t = useTranslations('txn');
  return (
    <FormControlRow
      icon={Check}
      label={t('fields.status')}
      control={onChange ? (
        <PillGroup
          aria-label={t('fields.status')}
          items={STATUSES.map((id) => ({ id, label: t(`status.${id}`) }))}
          value={value}
          onChange={onChange}
          className="p-0.5"
          itemClassName="px-3 py-1 text-[13px]"
        />
      ) : (
        <span className="text-muted-foreground text-[15px]">{t(`status.${value}`)}</span>
      )}
    />
  );
}
