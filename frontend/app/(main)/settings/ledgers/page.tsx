'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Sliders } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { ListPage } from '@/components/list-page';
import { NewLedgerDialog } from '@/components/new-ledger-dialog';
import { SortableList } from '@/components/sortable-list';
import { useHydrated } from '@/components/use-hydrated';
import { useLedgerFigures } from '@/components/use-ledger-figures';
import { useReturnToRow } from '@/components/use-return-to-row';
import { Amount } from '@/components/ui/amount';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ListCard, ListLinkRow } from '@/components/ui/list-card';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useFinanceStore } from '@/lib/store';

export default function LedgersPage() {
  const tNav = useTranslations('nav');
  if (!useHydrated()) return <ListPage title={tNav('ledgers')}><PageSkeleton rows={4} /></ListPage>;
  return <Ledgers />;
}

function Ledgers() {
  const { ledgers, activeId } = useLedger();
  const figures = useLedgerFigures();
  const setLedgerOrder = useFinanceStore((s) => s.setLedgerOrder);
  const [createOpen, setCreateOpen] = useState(false);
  const [reordering, setReordering] = useState(false);
  const t = useTranslations('settings.ledgers');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const tCounts = useTranslations('ledgerSwitcher');
  useReturnToRow('/settings/ledgers');

  const move = (id: string, index: number) => {
    const ids = ledgers.map((l) => l.id).filter((other) => other !== id);
    ids.splice(index, 0, id);
    setLedgerOrder(ids);
  };

  return (
    <ListPage
      title={tNav('ledgers')}
      add={{ label: tCounts('newLedger'), onPress: () => setCreateOpen(true) }}
      menu={
        <DropdownMenuItem disabled={ledgers.length < 2} onClick={() => setReordering(true)}><Sliders size={14} />{t('reorder')}</DropdownMenuItem>
      }
    >
      {reordering ? (
        <>
          <ListCard className="overflow-visible"><SortableList items={ledgers} onMove={move} /></ListCard>
          <div className="mt-2 flex items-start justify-between gap-3 pl-4">
            <p className="text-muted-foreground text-[13px]">{t('orderHint')}</p>
            <Button size="sm" onClick={() => setReordering(false)}>{tCommon('done')}</Button>
          </div>
        </>
      ) : (
        <ListCard>
          {ledgers.map((l) => {
            const { netWorth, currency } = figures(l);
            return (
              <ListLinkRow
                key={l.id}
                href={`/settings/ledgers/${l.id}`}
                leading={
                  <span aria-hidden className="flex w-6 shrink-0 justify-center">
                    <span className="size-3 rounded-full" style={{ background: l.color }} />
                  </span>
                }
                // Where the marks don't fit beside the name they go under it, not over it.
                title={
                  <span className="flex flex-wrap items-center gap-x-1.5">
                    <span className="max-w-full truncate">{l.name}</span>
                    {l.id === activeId && (
                      <span className="text-primary shrink-0" title={t('current')}>
                        <Check size={16} aria-hidden />
                        <span className="sr-only">{t('current')}</span>
                      </span>
                    )}
                    {l.isDefault === 1 && (
                      <span className="bg-secondary text-secondary-foreground shrink-0 rounded-full px-2 text-[11px] leading-[18px]">{t('default')}</span>
                    )}
                  </span>
                }
                subtitle={
                  <span className="whitespace-normal">
                    {[l.base, tCounts('accountsCount', { count: l.accounts }), tCounts('txnsCount', { count: l.txns })].join(' · ')}
                  </span>
                }
                figure={<Amount value={netWorth} currency={currency} kind="inherit" />}
              />
            );
          })}
        </ListCard>
      )}
      <NewLedgerDialog open={createOpen} onOpenChange={setCreateOpen} />
    </ListPage>
  );
}
