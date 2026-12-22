'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { AddRateDialog } from '@/components/exchange-rate-dialogs';
import { ListPage } from '@/components/list-page';
import { useHydrated } from '@/components/use-hydrated';
import { useReturnToRow } from '@/components/use-return-to-row';
import { ListCard, ListLinkRow, ListRow } from '@/components/ui/list-card';
import { PageSkeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { ALL_CURRENCY_CODES, effectiveTrackedCurrencies } from '@/lib/currencies';
import { HUB_CURRENCY } from '@/lib/fx';
import { currencyListings, currencyName, rateText } from '@/lib/rate-history';
import { useFinanceStore } from '@/lib/store';

export default function CurrenciesPage() {
  const tNav = useTranslations('nav');
  if (!useHydrated()) return <ListPage title={tNav('currencies')}><PageSkeleton rows={6} /></ListPage>;
  return <Currencies />;
}

function Currencies() {
  const t = useTranslations('exchangeRates');
  const tNav = useTranslations('nav');
  const locale = useLocale();
  const rates = useFinanceStore((s) => s.exchangeRates);
  const storedTracked = useFinanceStore((s) => s.trackedCurrencies);
  const setTrackedCurrencies = useFinanceStore((s) => s.setTrackedCurrencies);
  const [addOpen, setAddOpen] = useState(false);
  useReturnToRow('/settings/currencies');

  const tracked = effectiveTrackedCurrencies(storedTracked);
  const listings = useMemo(() => currencyListings(ALL_CURRENCY_CODES, tracked, rates), [tracked, rates]);
  // A rate can be added for what is on, and for what has rates already.
  const addable = listings.filter((c) => c.code !== HUB_CURRENCY && (c.tracked || c.latest)).map((c) => c.code);

  return (
    <ListPage
      title={tNav('currencies')}
      intro={t('intro')}
      add={{ label: t('addRate'), onPress: () => setAddOpen(true), disabled: addable.length === 0 }}
    >
      <ListCard>
        {listings.map(({ code, tracked: on, latest }) => (code === HUB_CURRENCY ? (
          <ListRow key={code} title={code} subtitle={`${currencyName(code, locale)} · ${t('hub')}`} />
        ) : (
          <ListLinkRow
            key={code}
            href={`/settings/currencies/${code}`}
            title={code}
            subtitle={currencyName(code, locale)}
            figure={<span className="text-[13px] sm:text-[15px]">{latest ? rateText(latest.rate, code, locale) : t('noRate')}</span>}
            trailing={
              <Switch
                checked={on}
                aria-label={t('trackAria', { currency: code })}
                onCheckedChange={(next) => setTrackedCurrencies(next ? [...tracked, code] : tracked.filter((c) => c !== code))}
              />
            }
          />
        )))}
      </ListCard>
      <AddRateDialog open={addOpen} onOpenChange={setAddOpen} currencies={addable} />
    </ListPage>
  );
}
