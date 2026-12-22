'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/empty-state';
import { Sliders } from '@/components/icons';
import { InsightsBreakdown } from '@/components/insights-breakdown';
import { INSIGHTS_CARD } from '@/components/insights-cards';
import { InsightsCustomizeDialog } from '@/components/insights-customize-dialog';
import { useLedger } from '@/components/ledger-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { Button } from '@/components/ui/button';
import { PillGroup } from '@/components/ui/pill-group';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Skeleton } from '@/components/ui/skeleton';
import { useHydrated } from '@/components/use-hydrated';
import { useInsightsLayout } from '@/components/use-insights-layout';
import { useMediaQuery } from '@/components/use-media-query';
import { useFinanceStore } from '@/lib/store';
import { WIDE_QUERY, columnsOf, shownCards, type InsightsCardId } from '@/lib/insights-layout';

const VIEWS = ['trends', 'breakdown'] as const;
const PERIODS = [
  { months: 3, key: 'm3' },
  { months: 6, key: 'm6' },
  { months: 12, key: 'y1' },
] as const;

export default function InsightsPage() {
  const t = useTranslations('insights');
  const tCommon = useTranslations('common');
  const { activeId } = useLedger();
  const hydrated = useHydrated();
  const [view, setView] = useState<(typeof VIEWS)[number]>('trends');
  const [months, setMonths] = useState<number>(6);
  const [customizing, setCustomizing] = useState(false);
  const [cuts, setCuts] = useState<Record<string, number>>({});
  const wide = !!useMediaQuery(WIDE_QUERY);
  const insights = useInsightsLayout(wide);
  const empty = useFinanceStore((s) =>
    !s.transactions.some((tx) => (tx.ledgerId ?? 'personal') === activeId) && !s.accounts.some((a) => a.ledgerId === activeId));

  // "See all" goes away with the cards, so the focus goes to the view it opened.
  const viewsRef = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    if (opened) viewsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, [opened]);
  const openBreakdown = () => {
    setView('breakdown');
    setOpened((n) => n + 1);
  };

  const cards = useMemo(() => shownCards(insights.layout), [insights.layout]);
  const columns = useMemo(() => (wide ? columnsOf(insights.layout) : [cards]), [wide, insights.layout, cards]);
  const draw = (id: InsightsCardId) => {
    const Shown = INSIGHTS_CARD[id];
    return <Shown key={id} months={months} onBreakdown={openBreakdown} cuts={cuts} onCuts={setCuts} />;
  };

  return (
    <MobilePage header={<ScreenHeader title={t('title')} />}>
      <PageBody>
        <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div ref={viewsRef} className="flex md:w-72">
            <PillGroup
              aria-label={t('viewToggleAria')}
              items={VIEWS.map((v) => ({ id: v, label: t(`views.${v}`) }))}
              value={view}
              onChange={setView}
              semantics="tabs"
              stretch
              className="flex flex-1 gap-1 p-1"
              itemClassName="h-9 md:h-7 text-[13px] font-medium"
            />
          </div>
          {view === 'trends' && (
            <div className="flex items-center gap-2">
              <PillGroup
                aria-label={t('period.label')}
                items={PERIODS.map((p) => ({ id: p.months, label: <><span aria-hidden>{t(`period.${p.key}`)}</span><span className="sr-only">{t('period.full', { count: p.months })}</span></> }))}
                value={months}
                onChange={setMonths}
                stretch
                className="flex flex-1 gap-1 p-1 md:w-48"
                itemClassName="h-9 md:h-7 text-[13px] font-medium"
              />
              <Button
                variant="outline"
                aria-label={t('customize.title')}
                onClick={() => setCustomizing(true)}
                className="size-11 rounded-full px-0 has-[>svg]:px-0 md:h-9 md:w-auto md:px-3.5 md:has-[>svg]:px-3.5"
              >
                <Sliders />
                <span className="hidden md:inline">{t('customize.title')}</span>
              </Button>
            </div>
          )}
        </div>

        {!hydrated ? (
          <div role="status" aria-busy className="grid gap-4 lg:grid-cols-2">
            <span className="sr-only">{tCommon('loading')}</span>
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-60 rounded-xl" />)}
          </div>
        ) : empty ? (
          <EmptyState title={t('emptyTitle')} description={t('insightsEmpty')} />
        ) : view === 'breakdown' ? (
          <InsightsBreakdown />
        ) : cards.length === 0 ? (
          <EmptyState title={t('customize.noCards')} description={t('customize.noCardsHint')} />
        ) : (
          <div className="flex items-start gap-4">
            {columns.map((ids, side) => (
              <div key={side} className="flex min-w-0 flex-1 flex-col gap-4">{ids.map(draw)}</div>
            ))}
          </div>
        )}
        {hydrated && !empty && view === 'trends' && insights.layout.hidden.size > 0 && (
          <div className="mt-4 flex justify-center">
            <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setCustomizing(true)}>
              <Sliders /> {t('customize.more', { count: insights.layout.hidden.size })}
            </Button>
          </div>
        )}
        <InsightsCustomizeDialog open={customizing} onOpenChange={setCustomizing} insights={insights} />
      </PageBody>
    </MobilePage>
  );
}
