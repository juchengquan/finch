'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { useAppLocale } from '@/components/i18n-provider';
import { CatBar } from '@/components/ui/cat-bar';
import { BarChart, Money, Ring } from '@/components/primitives';
import { Chev, Clock, Edit, X } from '@/components/icons';
import { RefundBadge } from '@/components/ui/refund-badge';
import { MobilePage } from '@/components/mobile-page';
import { ScreenHeader } from '@/components/ui/screen-header';
import { useLookups } from '@/components/use-lookups';
import { useFinanceStore } from '@/lib/store';
import { useMoney } from '@/components/use-money';
import { budgetProgress, budgetCycleHistory, budgetMatchedTransactions } from '@/lib/select';
import { BudgetFormDialog } from '@/components/budget-form-dialog';
import { periodLabel, nextPeriod, cycleLabel, type Frequency } from '@/lib/budgets/period';
import type { BudgetRow } from '@/lib/db/domain/budgets/queries';
import { useTransactionDialog } from '@/components/transaction-dialog';
import { useRowLinkLabel } from '@/components/use-row-link';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { useToday } from '@/components/use-today';
import { useLedger } from '@/components/ledger-provider';
import { useHydrated } from '@/components/use-hydrated';
import { PageSkeleton } from '@/components/ui/skeleton';

function NamedBudgetDetail({ budget }: { budget: BudgetRow }) {
  const { catById, acctById } = useLookups();
  const { fmt } = useMoney();
  const { active } = useLedger();
  const t = useTranslations('budgets.detail');
  const tNav = useTranslations('nav');
  const tCommon = useTranslations('common');
  const { locale } = useAppLocale();
  const allTxns = useFinanceStore((s) => s.transactions);
  const allCategories = useFinanceStore((s) => s.categories);
  const removeBudget = useFinanceStore((s) => s.removeBudget);
  const { openTransaction } = useTransactionDialog();
  // Half of a transfer between ledgers, or part of a split purchase (#905, #908).
  const rowLinkLabel = useRowLinkLabel();
  const [editOpen, setEditOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // A tapped past-cycle bar on the history chart; null = the current cycle.
  const [selectedCycleFrom, setSelectedCycleFrom] = useState<string | null>(null);

  const ledgerTxns = allTxns.filter((tx) => (tx.ledgerId ?? 'personal') === budget.ledgerId);
  const hydrated = useHydrated();
  const localToday = useToday();
  // Local today; the latest transaction date stands in until it is known (see budgets/page.tsx).
  const today = localToday ?? (ledgerTxns.reduce((m, tx) => (tx.date > m ? tx.date : m), '') || '2026-05-30');
  const p = budgetProgress(budget, ledgerTxns, today, allCategories, active.base);
  const isIncome = budget.type === 'income';
  // Ported from iOS: 3-color banding for expense budgets (matches the budgets
  // list card) — green < 70, amber 70–90, red > 90 / over. Income stays success.
  const ringColor = isIncome
    ? 'var(--success)'
    : p.over || p.pct > 90
      ? 'var(--destructive)'
      : p.pct >= 70
        ? 'var(--warning)'
        : 'var(--primary)';

  // Trailing cycle history for the chart; one bar per cycle, oldest first.
  const history = budgetCycleHistory(budget, ledgerTxns, today, allCategories, 6, active.base);
  const selectedCycle = history.find((c) => c.from === selectedCycleFrom && !c.isCurrent) ?? null;
  // Tapping a past-cycle bar filters the transaction list to that cycle's
  // window; the current cycle is the default.
  const activeWindow = selectedCycle ?? p;
  const matched = budgetMatchedTransactions(budget, ledgerTxns, activeWindow, allCategories);

  const chip = (label: string) => (
    <span key={label} className="bg-secondary text-secondary-foreground rounded-full px-2 py-0.5 text-[11px]">
      {label}
    </span>
  );

  if (!hydrated || localToday == null) {
    return (
      <MobilePage header={<ScreenHeader title={budget.name} back backHref="/budgets" />}>
        <PageSkeleton rows={4} />
      </MobilePage>
    );
  }

  return (
    <MobilePage header={<ScreenHeader title={budget.name} back backHref="/budgets" />}>
      <div className="px-5 pb-[120px]">
        <div className="text-muted-foreground mb-5 flex items-center gap-2 text-xs md:hidden">
          <Link href="/budgets" className="text-muted-foreground">{tNav('budgets')}</Link>
          <Chev size={11} />
          <span className="text-foreground">{budget.name}</span>
        </div>

        <div className="mb-6 flex items-center gap-5">
          <Ring
            value={p.used}
            max={p.base}
            size={104}
            stroke={10}
            color={ringColor}
            track="var(--secondary)"
          >
            <div className="text-center">
              <div className="font-sans text-2xl leading-none">{p.pct}%</div>
              <div className="text-muted-foreground text-[9px] tracking-wider">{isIncome ? t('saved') : t('used')}</div>
            </div>
          </Ring>
          <div className="min-w-0">
            <div className="font-sans text-3xl">
              <Money value={p.used} mono={false} />
            </div>
            <div className="text-muted-foreground mt-1 text-xs">
              {t('of')} <Money value={p.base} /> · <span className="capitalize">{budget.frequency}</span>
              {budget.carryForward > 0 && (
                <span className="text-success">
                  {' '}{t('carried', { amount: fmt(budget.carryForward) })}
                </span>
              )}
            </div>
            <div className="text-muted-foreground mt-0.5 text-[11px]">
              {periodLabel(p.from, budget.frequency as Frequency, budget.startDate, locale)} · {p.from.replace(/-/g, '/')}–{p.to.replace(/-/g, '/')}
            </div>
            {budget.pendingAmount != null && (
              <div className="text-warning bg-warning/10 mt-1.5 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px]">
                <Clock size={11} />
                {t('pendingFromNext', {
                  amount: fmt(budget.pendingAmount),
                  period: periodLabel(
                    nextPeriod(p.from, budget.frequency as Frequency, budget.startDate),
                    budget.frequency as Frequency,
                    budget.startDate,
                    locale,
                  ),
                })}
              </div>
            )}
            <div
              className={cn(
                'mt-2 inline-flex items-center rounded-[10px] px-2.5 py-1 text-[11px] font-medium',
                p.over ? 'bg-destructive/10 text-destructive' : 'bg-success/10 text-success',
              )}
            >
              {isIncome
                ? t('toGo', { amount: fmt(p.remaining < 0 ? 0 : p.remaining) })
                : p.over
                  ? t('over', { amount: fmt(-p.remaining) })
                  : t('left', { amount: fmt(p.remaining) })}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
                <Edit size={14} />{t('editButton')}
              </Button>
              <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => setConfirmDelete(true)}>
                <X size={14} />{t('deleteButton')}
              </Button>
            </div>
          </div>
        </div>

        {(budget.categoryIds.length > 0 || budget.accountIds.length > 0) && (
          <div className="mb-5 flex flex-wrap gap-1.5">
            {budget.categoryIds.map((cid) => chip(catById(cid).name))}
            {budget.accountIds.map((aid) => chip(acctById(aid).name))}
          </div>
        )}

        {history.length >= 2 && (
          <div className="mb-6">
            <div className="mb-2 px-1 font-sans text-lg italic">{t('history.title')}</div>
            <div className="bg-card border-border rounded-xl border p-3">
              <BarChart
                values={history.map((c) => (c.base > 0 ? Math.min(1, c.used / c.base) : 0))}
                labels={history.map((c) => cycleLabel(c.from, budget.frequency as Frequency, locale))}
                barColors={history.map((c) => (c.over ? 'var(--destructive)' : 'var(--success)'))}
                barOpacities={history.map((c) =>
                  selectedCycle ? (c.from === selectedCycle.from ? 1 : 0.3) : c.isCurrent ? 0.45 : 1,
                )}
                barLabels={history.map((c) =>
                  t('history.barAria', {
                    cycle: cycleLabel(c.from, budget.frequency as Frequency, locale),
                    used: fmt(c.used),
                    cap: fmt(c.base),
                  }),
                )}
                barSelected={history.map((c) => (selectedCycle ? c.from === selectedCycle.from : c.isCurrent))}
                onBarTap={(i) => {
                  const c = history[i];
                  if (!c) return;
                  setSelectedCycleFrom((cur) => (c.isCurrent || c.from === cur ? null : c.from));
                }}
                width={320}
                height={110}
                className="h-32 w-full max-w-xs"
              />
              <div className="text-muted-foreground mt-1.5 text-[10px]">
                {t('history.caption', { count: history.length, amount: fmt(budget.amount) })}
              </div>
              {!selectedCycle && (
                <div className="text-muted-foreground mt-0.5 text-[10px]">{t('history.hint')}</div>
              )}
            </div>
          </div>
        )}

        <div className="mb-2 flex items-baseline justify-between px-1">
          <div className="font-sans text-lg italic">
            {selectedCycle ? t('history.selectedTitle') : isIncome ? t('incomeTitle') : t('transactionsTitle')}
          </div>
          <div className="flex items-baseline gap-2">
            {selectedCycle && (
              <button
                type="button"
                onClick={() => setSelectedCycleFrom(null)}
                className="text-muted-foreground hover:text-foreground text-[10px] tracking-wider uppercase"
              >
                {t('history.backToCurrent')}
              </button>
            )}
            <span className="text-muted-foreground font-mono text-[10px] tracking-wider">{matched.length}</span>
          </div>
        </div>
        {selectedCycle && (
          <div className="text-muted-foreground mb-2 px-1 text-[11px]">
            {selectedCycle.from.replace(/-/g, '/')}–{selectedCycle.to.replace(/-/g, '/')} · {fmt(selectedCycle.used)} / {fmt(selectedCycle.base)}
          </div>
        )}
        <div className="bg-card border-border overflow-hidden rounded-xl border">
          {matched.length === 0 && (
            <div className="text-muted-foreground p-4 text-center text-sm">
              {t('noneInCycle')}
            </div>
          )}
          {matched.map((tx, i) => {
            const linkLabel = rowLinkLabel(tx);
            return (
              <button
                key={tx.id}
                type="button"
                onClick={() => openTransaction(tx.id)}
                className={cn('hover:bg-secondary/40 flex w-full items-center gap-3 p-3.5 text-left', i && 'border-border border-t')}
              >
                <CatBar color={catById(tx.category).color} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{tx.merchant}</span>
                    {tx.kind === 'refund' && <RefundBadge />}
                  </div>
                  <div className="text-muted-foreground mt-0.5 text-[11px]">
                    {tx.date.replace(/-/g, '/')}{tx.time ? ' ' + tx.time.slice(0, 5) : ''} · {acctById(tx.account).name}
                  </div>
                  {linkLabel && <div className="text-muted-foreground mt-0.5 truncate text-[11px]">{linkLabel}</div>}
                </div>
                <Money value={tx.amount} className="text-sm font-medium" />
              </button>
            );
          })}
        </div>
      </div>

      <BudgetFormDialog open={editOpen} onOpenChange={setEditOpen} budget={budget} />

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('deleteDialog.title')}</DialogTitle>
            <DialogDescription>{t('deleteDialog.description', { name: budget.name })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                removeBudget(budget.id);
                toast.success(t('deleteDialog.deletedToast'), { description: budget.name });
                window.history.back();
              }}
            >
              {tCommon('delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MobilePage>
  );
}

export default function BudgetDetailPage() {
  const params = useParams();
  const id = params.id as string;
  const namedBudget = useFinanceStore((s) => s.budgets.find((b) => b.id === id));
  const hydrated = useHydrated();
  const t = useTranslations('budgets.detail');
  if (namedBudget) return <NamedBudgetDetail key={namedBudget.id} budget={namedBudget} />;
  // Until the first server load settles the store is still the seed, so a
  // deep link to a real budget would read Not Found; show a placeholder.
  if (!hydrated) {
    return (
      <MobilePage header={<ScreenHeader title={t('fallbackTitle')} back backHref="/budgets" />}>
        <PageSkeleton rows={3} />
      </MobilePage>
    );
  }
  return (
    <MobilePage header={<ScreenHeader title={t('fallbackTitle')} back backHref="/budgets" />}>
      <div className="text-muted-foreground px-5 pt-16 text-center text-sm">{t('notFound')}</div>
    </MobilePage>
  );
}
