'use client';

import { useTranslations } from 'next-intl';
import { useMoney } from '@/components/use-money';
import { accountsWithoutRate } from '@/shared/select';
import { useFinanceStore } from '@/lib/store';
import { cn } from '@/lib/utils';

/** Under a total of a ledger's accounts: the currencies it leaves out for want of an
 *  exchange rate. Nothing when it has them all. */
export function NoRateNote({ ledgerId, base, className }: { ledgerId: string; base: string; className?: string }) {
  const t = useTranslations('noRateNote');
  const { hasRate } = useMoney();
  const accounts = useFinanceStore((s) => s.accounts);
  const currencies = [...new Set(accountsWithoutRate(accounts, ledgerId, (c) => hasRate(c, base)).map((a) => a.currency))].sort();
  if (currencies.length === 0) return null;
  return <p className={cn('text-warning text-[13px]', className)}>{t('text', { currencies: currencies.join(', ') })}</p>;
}
