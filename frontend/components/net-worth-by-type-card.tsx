'use client';

import { useTranslations } from 'next-intl';
import { InsightsPanel, NothingToShow, useInsights } from '@/components/insights-panel';
import { BarList } from '@/components/primitives';
import { Amount } from '@/components/ui/amount';
import { NoRateNote } from '@/components/no-rate-note';
import { useMoney } from '@/components/use-money';
import { useAccountTypeLabel } from '@/components/use-account-type-label';
import { netWorthByAccountType, netWorthTotals } from '@/shared/select';

/** What net worth is made of now, by type of account: a bar for each type that holds
 *  something, the other way for what is owed. */
export function NetWorthByTypeCard() {
  const t = useTranslations('insights');
  const { accounts, ledgerId, base } = useInsights();
  const { toBase } = useMoney();
  const typeLabel = useAccountTypeLabel();
  const rows = netWorthByAccountType(accounts, ledgerId, toBase, base).filter((b) => b.balance !== 0);
  return (
    <InsightsPanel id="netWorthByType" period={t('today')}>
      {rows.length === 0 ? <NothingToShow>{t('noBalances')}</NothingToShow> : (
        <>
          <div className="text-muted-foreground mb-3 text-[13px]">
            {t('cards.netWorth')}{' '}
            <Amount value={netWorthTotals(accounts, ledgerId, toBase, base).netWorth} className="text-foreground ml-1 text-[15px] font-semibold" />
          </div>
          <BarList
            rows={rows.map((b) => ({
              key: b.type,
              name: typeLabel(b.type),
              value: b.balance,
              figure: <Amount value={b.balance} />,
              color: b.balance < 0 ? 'var(--negative)' : 'var(--primary)',
            }))}
          />
        </>
      )}
      <NoRateNote ledgerId={ledgerId} base={base} className="mt-3" />
    </InsightsPanel>
  );
}
