'use client';

import { useTranslations } from 'next-intl';
import { RowNote } from '@/components/ui/form-row';
import { useMoney } from '@/components/use-money';
import type { accountCharge } from '@/lib/transaction-edit';

/** Under an amount typed in another currency than its account's: what the account is
 *  charged, or why it can't be saved: an exchange rate is missing, or it comes to zero. */
export function ChargeNote({ charge, account, date, incoming, refused }: {
  charge: ReturnType<typeof accountCharge>;
  account: { name: string; currency: string };
  date: string;
  /** Money coming in. */
  incoming: boolean;
  /** Saving was tried, and this is what stopped it. */
  refused?: boolean;
}) {
  const t = useTranslations('txn.charge');
  const tone = refused ? 'error' : 'warning';
  const { native } = useMoney();
  if (!charge) return null;
  if ('missing' in charge) {
    return <RowNote tone={tone}>{t('noRate', { missing: charge.missing, currency: account.currency })}</RowNote>;
  }
  if (Number.isNaN(charge.charged)) return null;
  if (charge.charged === 0) return <RowNote tone={tone}>{t('tooSmall', { currency: account.currency })}</RowNote>;
  return <RowNote>{t(incoming ? 'in' : 'out', { account: account.name, amount: native(Math.abs(charge.charged), account.currency), date })}</RowNote>;
}
