'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { EmptyState } from '@/components/empty-state';
import { AddRateDialog, DeleteRateDialog } from '@/components/exchange-rate-dialogs';
import { Trash } from '@/components/icons';
import { ListPage } from '@/components/list-page';
import { Sparkline } from '@/components/primitives';
import { useHydrated } from '@/components/use-hydrated';
import { useOpenedFrom } from '@/components/use-return-to-row';
import { Button } from '@/components/ui/button';
import { Card, ListCard, ListRow } from '@/components/ui/list-card';
import { PageSkeleton } from '@/components/ui/skeleton';
import { HUB_CURRENCY } from '@/lib/fx';
import { currencyName, rateFigure, rateHistory, rateText, readsInverted } from '@/lib/rate-history';
import { useFinanceStore } from '@/lib/store';

const LIST_HREF = '/settings/currencies';

export default function CurrencyPage() {
  const code = useParams<{ code: string }>().code.toUpperCase();
  const t = useTranslations('exchangeRates');
  const locale = useLocale();
  const hydrated = useHydrated();
  const rates = useFinanceStore((s) => s.exchangeRates);
  const [addOpen, setAddOpen] = useState(false);
  const [deleting, setDeleting] = useState<{ currency: string; date: string } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  useOpenedFrom(`${LIST_HREF}/${code}`);

  if (!hydrated) return <ListPage title={code} backHref={LIST_HREF}><PageSkeleton rows={4} /></ListPage>;

  const history = rateHistory(rates, code);
  // One direction for the whole page, so the figures can be compared down the list.
  const inverted = readsInverted(history[0]?.rate);
  const day = (date: string) =>
    new Date(`${date.slice(0, 10)}T12:00:00Z`).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

  return (
    <ListPage
      title={code}
      backHref={LIST_HREF}
      intro={code === HUB_CURRENCY ? `${currencyName(code, locale)} · ${t('hub')}` : currencyName(code, locale)}
      add={code === HUB_CURRENCY ? undefined : { label: t('addRate'), onPress: () => setAddOpen(true) }}
    >
      {history.length >= 3 && (
        <Card className="mb-4"><Sparkline values={history.map((r) => rateFigure(r.rate, inverted)).reverse()} height={56} /></Card>
      )}
      {history.length === 0 ? <EmptyState title={t('noRates')} /> : (
        <ListCard>
          {history.map((r) => (
            <ListRow
              key={r.date}
              title={<span className="whitespace-normal">{day(r.date)}</span>}
              subtitle={r.source ?? t('noSource')}
              trailing={
                <>
                  <span className="shrink-0 text-[13px] tabular-nums sm:text-[15px]">{rateText(r.rate, code, locale, inverted)}</span>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('deleteAria', { currency: code, date: r.date })}
                    onClick={() => {
                      setDeleting({ currency: code, date: r.date });
                      setConfirmOpen(true);
                    }}
                    className="text-muted-foreground hover:text-destructive -mr-2 rounded-full"
                  >
                    <Trash size={15} />
                  </Button>
                </>
              }
            />
          ))}
        </ListCard>
      )}
      <AddRateDialog open={addOpen} onOpenChange={setAddOpen} currencies={[code]} />
      <DeleteRateDialog open={confirmOpen} onOpenChange={setConfirmOpen} rate={deleting} />
    </ListPage>
  );
}
