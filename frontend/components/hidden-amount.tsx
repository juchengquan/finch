'use client';

import { useTranslations } from 'next-intl';
import { Banknote, Eye } from '@/components/icons';
import { FormPickRow } from '@/components/ui/form-row';

/** Stands in for a form's amount field in privacy mode, until it is pressed: the field
 *  would show what every other figure hides. */
export function HiddenAmount({ label, onShow }: { label: string; onShow: () => void }) {
  const t = useTranslations('txn');
  return (
    <FormPickRow
      icon={Banknote}
      tone="amount"
      label={label}
      value={t('hiddenAmount')}
      trailing={<Eye size={16} aria-hidden className="text-muted-foreground" />}
      aria-haspopup={undefined}
      onClick={onShow}
    />
  );
}
