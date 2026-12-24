'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@/components/empty-state';
import { useLedger } from '@/components/ledger-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { MonthHeader } from '@/components/month-header';
import { TransactionRow } from '@/components/transaction-row';
import { Amount } from '@/components/ui/amount';
import { Button, buttonVariants } from '@/components/ui/button';
import { ListCard, ListRow } from '@/components/ui/list-card';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SectionHeader } from '@/components/ui/section-header';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useHydrated } from '@/components/use-hydrated';
import { useItemGone } from '@/components/use-item-gone';
import { useOpenedFrom } from '@/components/use-return-to-row';
import { useToday } from '@/components/use-today';
import { filedAmountOf, filedTotals, filedTransactions, type FiledKind } from '@/lib/filed';
import { counterpartyTxCounts, monthFeed, pendingKindOf } from '@/shared/select';
import { useFinanceStore } from '@/lib/store';

/** Months are drawn up to this many rows, and as many again on each "Show more". */
const PAGE = 100;

const LIST_HREF: Record<FiledKind, string> = { category: '/categories', tag: '/tags', merchant: '/merchants' };

/**
 * The page a category's, a tag's or a merchant's row opens: its transactions in the
 * active ledger. `ready` is false while the ledger is still being changed to the
 * item's own (useFollowLedger).
 */
export function FiledPage({ kind, id, name: found, ready = true }: { kind: FiledKind; id: string; name: string | undefined; ready?: boolean }) {
  const t = useTranslations('filed');
  const listHref = LIST_HREF[kind];
  const hydrated = useHydrated();
  const name = hydrated ? found : undefined;
  const gone = useItemGone(id, name !== undefined, listHref);
  useOpenedFrom(`${listHref}/${id}`);

  if (gone) return null;
  const loading = !hydrated || (name !== undefined && !ready);
  return (
    <MobilePage header={<ScreenHeader title={name ?? (loading ? '' : t(`notFound.${kind}`))} back backHref={listHref} trailing={<></>} />}>
      {loading ? <PageSkeleton rows={4} /> : (
        <PageBody className="flex flex-col gap-5">
          {name === undefined ? (
            <EmptyState
              icon="search"
              title={t(`notFound.${kind}`)}
              description={t('notFound.why')}
              action={<Link href={listHref} className={buttonVariants({ variant: 'outline' })}>{t(`notFound.back.${kind}`)}</Link>}
            />
          ) : <Filed key={id} kind={kind} id={id} />}
        </PageBody>
      )}
    </MobilePage>
  );
}

function Filed({ kind, id }: { kind: FiledKind; id: string }) {
  const t = useTranslations('filed');
  const { active, activeId } = useLedger();
  const today = useToday();
  const transactions = useFinanceStore((s) => s.transactions);
  const counterparties = useFinanceStore((s) => s.counterparties);
  const [limit, setLimit] = useState(PAGE);

  const { posted, pending } = useMemo(
    () => filedTransactions(kind, id, transactions, activeId, counterparties),
    [kind, id, transactions, activeId, counterparties],
  );
  const { total, average } = filedTotals(posted);
  const { sections, remaining } = monthFeed(posted, filedAmountOf, limit);
  // Merchants are shared by every ledger; this page is about one.
  const elsewhere = useMemo(
    () => (kind === 'merchant' ? (counterpartyTxCounts(transactions, counterparties).get(id) ?? 0) - posted.length : 0),
    [kind, id, transactions, counterparties, posted.length],
  );

  return (
    <>
      <section>
        <SectionHeader title={active.name} />
        <ListCard className="tabular-nums">
          <ListRow title={t('transactions')} trailing={<span className="text-[15px]">{posted.length}</span>} />
          <ListRow title={t('total')} trailing={<Amount value={total} className="text-[15px]" />} />
          {average !== null && <ListRow title={t('average')} trailing={<Amount value={average} className="text-[15px]" />} />}
        </ListCard>
        {elsewhere > 0 && <p className="text-muted-foreground mt-2 px-4 text-[13px]">{t('elsewhere', { count: elsewhere })}</p>}
      </section>

      {(['due', 'upcoming'] as const).map((which) => {
        const rows = pending.filter((tx) => pendingKindOf(tx, today) === which);
        return rows.length > 0 && (
          <section key={which}>
            <SectionHeader title={t(which)} figure={rows.length} />
            <ListCard>{rows.map((tx) => <TransactionRow key={tx.id} tx={tx} />)}</ListCard>
          </section>
        );
      })}

      {posted.length + pending.length === 0 && <EmptyState title={t(`empty.${kind}`)} />}

      {sections.map(({ month, txns, ...totals }) => (
        <section key={month}>
          <MonthHeader month={month} {...totals} />
          <ListCard>{txns.map((tx) => <TransactionRow key={tx.id} tx={tx} />)}</ListCard>
        </section>
      ))}
      {remaining > 0 && (
        <Button variant="secondary" onClick={() => setLimit(limit + PAGE)}>{t('showMore', { total: remaining })}</Button>
      )}
    </>
  );
}
