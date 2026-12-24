'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { AddRateDialog } from '@/components/exchange-rate-dialogs';
import { ListPage } from '@/components/list-page';
import { RateControls } from '@/components/rate-controls';
import { failureToast } from '@/components/failure-toast';
import { useErrorText } from '@/components/use-error-text';
import { useHydrated } from '@/components/use-hydrated';
import { refreshRatesNow, useRateUpdates } from '@/components/use-rate-updates';
import { useReturnToRow } from '@/components/use-return-to-row';
import { useTrackedCurrencies } from '@/components/use-tracked-currencies';
import { ListCard, ListLinkRow, ListRow } from '@/components/ui/list-card';
import { PageSkeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { ALL_CURRENCY_CODES } from '@/shared/currencies';
import { currencySymbol } from '@/lib/data';
import { HUB_CURRENCY } from '@/shared/fx';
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
  const tPicker = useTranslations('picker');
  const locale = useLocale();
  const errorText = useErrorText();
  const rates = useFinanceStore((s) => s.exchangeRates);
  const { tracked, first, setTracked } = useTrackedCurrencies();
  const [addOpen, setAddOpen] = useState(false);
  const [query, setQuery] = useState('');
  useReturnToRow('/settings/currencies');

  // Which currencies stand in the first card: decided when the page opens, so that a
  // row stays under the finger that has just switched it. The cards have no headings
  // for the same reason: the switch says what is on (iOS's `frozenGrouping`).
  const [upTop] = useState(first);
  const listings = useMemo(() => currencyListings(ALL_CURRENCY_CODES, tracked, rates), [tracked, rates]);
  const canFetch = useRateUpdates((s) => s.status?.allowed === true);
  // One that is on but has no rate is fetched right away, as on iOS.
  const turn = (code: string, on: boolean, hasRate: boolean) => {
    setTracked(on ? [...tracked, code] : tracked.filter((c) => c !== code));
    if (on && !hasRate && canFetch) refreshRatesNow().catch((err) => failureToast(err, errorText(err, { again: true })));
  };

  const q = query.trim().toLowerCase();
  const found = q
    ? listings.filter(({ code }) => `${code}\n${currencySymbol(code) ?? ''}\n${currencyName(code, locale)}`.toLowerCase().includes(q))
    : listings;
  const cards = [found.filter((c) => upTop.has(c.code)), found.filter((c) => !upTop.has(c.code))].filter((card) => card.length > 0);

  return (
    <ListPage
      title={tNav('currencies')}
      search={{ value: query, onChange: setQuery, label: tPicker('currency.search'), placeholder: tPicker('currency.search') }}
      intro={t('intro')}
      add={{ label: t('addRate'), onPress: () => setAddOpen(true) }}
    >
      {!q && <RateControls />}
      {cards.length === 0 && (
        <div className="text-muted-foreground py-8 text-center text-sm">{tPicker('noMatches', { query: query.trim() })}</div>
      )}
      <div className="flex flex-col gap-5">
        {cards.map((card) => (
          <ListCard key={upTop.has(card[0].code) ? 'first' : 'rest'}>
            {card.map(({ code, tracked: on, latest }) => (code === HUB_CURRENCY ? (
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
                    onCheckedChange={(next) => turn(code, next, latest !== null)}
                  />
                }
              />
            )))}
          </ListCard>
        ))}
      </div>
      <AddRateDialog open={addOpen} onOpenChange={setAddOpen} />
    </ListPage>
  );
}
