'use client';

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Banknote, Eye } from '@/components/icons';
import { FormCard, FormPickRow } from '@/components/ui/form-row';
import { useMoney } from '@/components/use-money';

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

/** The same around a field that isn't a form row: in a dialog, or in a card on a page. */
export function HideAmount({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  const { privacy } = useMoney();
  const [shown, setShown] = useState(false);
  // Hidden again later, it is hidden here too.
  if (shown && !privacy) setShown(false);
  if (!privacy || shown) return children;
  return <FormCard className={className}><HiddenAmount label={label} onShow={() => setShown(true)} /></FormCard>;
}
