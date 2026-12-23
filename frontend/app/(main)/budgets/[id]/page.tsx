'use client';

import { useEffect, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useLocale, useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { BudgetFormDialog } from '@/components/budget-form-dialog';
import { BudgetHistoryChart } from '@/components/budget-history-chart';
import { DETAIL_WIDTH, DetailHeader } from '@/components/detail-header';
import { Alert, Clock, Dots, Edit, Target, X } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { TransactionRow } from '@/components/transaction-row';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { BudgetBar } from '@/components/ui/budget-bar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { HeaderButton } from '@/components/ui/header-button';
import { Card, ListCard } from '@/components/ui/list-card';
import { SectionHeader } from '@/components/ui/section-header';
import { PageSkeleton } from '@/components/ui/skeleton';
import { fullDay, useBudgetWords, windowLabel } from '@/components/use-budget-words';
import { useFollowLedger } from '@/components/use-follow-ledger';
import { useHydrated } from '@/components/use-hydrated';
import { useLookups } from '@/components/use-lookups';
import { useMoney } from '@/components/use-money';
import { useToday } from '@/components/use-today';
import { nextPeriod, periodLabel, type Frequency } from '@/shared/budgets/period';
import { budgetEnd } from '@/lib/budgets/form-patch';
import { budgetDay, budgetTone } from '@/lib/budgets/summary';
import type { BudgetRow } from '@/shared/types/budgets';
import { budgetCycleHistory, budgetMatchedTransactions, budgetProgress } from '@/shared/select';
import { roundToMinorUnits } from '@/shared/round';
import { useFinanceStore } from '@/lib/store';
import { cn } from '@/lib/utils';

export default function BudgetDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const hydrated = useHydrated();
  const today = useToday();
  const budget = useFinanceStore((s) => s.budgets.find((b) => b.id === id));
  const ledgerReady = useFollowLedger(budget, '/budgets');

  // A budget deleted while it is open, here or on another device, closes. One that
  // was never there is a stale link, and says so.
  const [shownId, setShownId] = useState<string | null>(null);
  if (hydrated && budget && shownId !== id) setShownId(id);
  const deleted = !budget && shownId === id;
  useEffect(() => {
    if (deleted) router.replace('/budgets');
  }, [deleted, router]);

  if (deleted) return null;
  if (!hydrated || !today || (budget && !ledgerReady)) {
    return (
      <MobilePage header={<DetailHeader title={budget?.name ?? ''} backHref="/budgets" />}>
        <PageSkeleton rows={4} />
      </MobilePage>
    );
  }
  if (!budget) return <BudgetNotFound />;
  // Another budget starts on its current period.
  return <BudgetDetail key={budget.id} budget={budget} today={today} />;
}

function BudgetNotFound() {
  const t = useTranslations('budgets.detail');
  const router = useRouter();
  return (
    <MobilePage header={<DetailHeader title={t('fallbackTitle')} backHref="/budgets" />}>
      <PageBody className={cn(DETAIL_WIDTH, 'pt-4')}>
        <Card className="flex flex-col items-center gap-3 px-6 py-12 text-center">
          <Target size={28} aria-hidden />
          <p className="text-muted-foreground text-sm">{t('notFound')}</p>
          <Button variant="outline" onClick={() => router.push('/budgets')}>{t('backToBudgets')}</Button>
        </Card>
      </PageBody>
    </MobilePage>
  );
}

function BudgetDetail({ budget, today }: { budget: BudgetRow; today: string }) {
  const { catById, acctById } = useLookups();
  const { fmt } = useMoney();
  const { active } = useLedger();
  const locale = useLocale();
  const words = useBudgetWords();
  const t = useTranslations('budgets.detail');
  const tCommon = useTranslations('common');
  const transactions = useFinanceStore((s) => s.transactions);
  const categories = useFinanceStore((s) => s.categories);
  const removeBudget = useFinanceStore((s) => s.removeBudget);
  const clearPendingAmount = useFinanceStore((s) => s.clearPendingAmount);
  const [editOpen, setEditOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** The first day of the past period picked in the chart; null for the current one. */
  const [selectedFrom, setSelectedFrom] = useState<string | null>(null);
  const currentBar = useRef<HTMLButtonElement>(null);

  const isIncome = budget.type === 'income';
  const frequency = budget.frequency as Frequency;
  const day = budgetDay(budget, today);
  const p = budgetProgress(budget, transactions, day, categories, active.base);
  const history = budgetCycleHistory(budget, transactions, day, categories, 6, active.base);
  const selected = history.find((c) => c.from === selectedFrom && !c.isCurrent) ?? null;
  const matched = budgetMatchedTransactions(budget, transactions, selected ?? p, categories);
  const nameOf = (from: string) => periodLabel(from, frequency, budget.startDate, locale);
  const end = budgetEnd(budget);
  const settings = [
    // Midnight reads as no time, as it does for a period (`cycleWindow`).
    isIncome && end.date && t('targetDate', { date: [fullDay(end.date, locale), end.time !== '00:00' && end.time].filter(Boolean).join(', ') }),
    !isIncome && budget.rollover === 1 && budget.rolloverLimit != null && t('carryLimit', { amount: fmt(budget.rolloverLimit) }),
  ].filter(Boolean).join(' · ');
  const labels = [
    ...budget.categoryIds.map((id) => ({ id, name: catById(id).name })),
    ...budget.accountIds.map((id) => ({ id, name: acctById(id).name })),
  ];

  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <HeaderButton aria-label={t('actionsAria', { name: budget.name })}><Dots size={18} /></HeaderButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onClick={() => setEditOpen(true)}><Edit size={14} />{t('edit')}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => setConfirmDelete(true)}><X size={14} />{t('delete')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <MobilePage
      header={
        <DetailHeader
          title={budget.name}
          caption={
            <span className={cn('flex min-w-0 items-center gap-1 tabular-nums', p.over && 'text-destructive')}>
              {p.over && <Alert size={13} aria-hidden className="shrink-0" />}
              <span className="truncate">{words.left(budget, p)}</span>
            </span>
          }
          backHref="/budgets"
          actions={menu}
        />
      }
    >
      <PageBody className={cn(DETAIL_WIDTH, 'flex flex-col gap-5 pt-4')}>
        <Card className="text-muted-foreground text-[13px] tabular-nums">
          <p className="flex flex-wrap items-baseline gap-x-1.5 text-[15px]">
            {t.rich('usedOf', {
              used: () => <span className={cn('text-foreground text-[22px] leading-7 font-semibold', p.over && 'text-destructive')}>{fmt(p.used)}</span>,
              base: fmt(p.base),
            })}
          </p>
          <BudgetBar used={p.used} base={p.base} over={p.over} tone={budgetTone(budget.type, p)} className="my-2.5 h-2" />
          <div className="flex justify-between gap-3">
            <span className={cn(p.over && 'text-destructive')}>{t(isIncome ? 'pctSaved' : 'pctUsed', { pct: p.pct })}</span>
            <span>{words.time(budget, p)}</span>
          </div>
          <p className="mt-1">
            {[words.period(budget), windowLabel(p), words.ends(budget, p)].filter(Boolean).join(' · ')}
            {budget.carryForward > 0 && !isIncome && <> · <span className="text-success">{t('carried', { amount: fmt(budget.carryForward) })}</span></>}
          </p>
          {settings && <p className="mt-1">{settings}</p>}
          {budget.pendingAmount != null && (
            <div className="bg-warning/10 text-warning mt-3 flex items-center justify-between gap-2 rounded-lg py-1 pr-1 pl-3">
              <span className="flex min-w-0 items-center gap-1.5">
                <Clock size={13} aria-hidden className="shrink-0" />
                {t('pendingFromNext', {
                  amount: fmt(budget.pendingAmount),
                  period: nameOf(nextPeriod(p.from, frequency, budget.startDate)),
                })}
              </span>
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('clearPendingAria')}
                onClick={() => {
                  clearPendingAmount(budget.id);
                  // The button goes, so the focus moves on: Tab continues from the page's top.
                  document.querySelector<HTMLElement>('[data-slot="detail-title"]')?.focus();
                }}
              >
                {t('clearPending')}
              </Button>
            </div>
          )}
        </Card>

        {labels.length > 0 && (
          <div className="-mt-2 flex flex-wrap gap-1.5">
            {labels.map(({ id, name }) => (
              <Badge key={id} size="lg" className="max-w-full min-w-0"><span className="truncate">{name}</span></Badge>
            ))}
          </div>
        )}

        {history.length >= 2 && (
          <section>
            <SectionHeader title={t('history.title')} />
            <Card className="text-muted-foreground text-[13px]">
              <BudgetHistoryChart points={history} frequency={frequency} selectedFrom={selected?.from ?? null} onSelect={setSelectedFrom} currentRef={currentBar} />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <span className="flex items-center gap-2">
                  <span aria-hidden className="border-foreground/70 w-5 border-t border-dashed" />
                  {t('history.caption', { count: history.length, amount: fmt(budget.amount) })}
                </span>
                {!selected && <span>{t('history.hint')}</span>}
              </div>
            </Card>
          </section>
        )}

        <section>
          <SectionHeader
            title={selected ? nameOf(selected.from) : isIncome ? t('incomeTitle') : t('transactionsTitle')}
            figure={matched.length}
            action={selected && (
              <Button variant="link" size="sm" className="h-auto py-0 pr-4 pl-0 text-[13px]" onClick={() => { setSelectedFrom(null); currentBar.current?.focus(); }}>
                {t('history.backToCurrent')}
              </Button>
            )}
          />
          {selected && (
            <p className="text-muted-foreground mb-2 flex flex-wrap gap-x-3 px-4 text-[13px] tabular-nums">
              <span>{windowLabel(selected)}</span>
              <span>{t.rich('usedOf', { used: () => fmt(selected.used), base: fmt(selected.base) })}</span>
              <span className={cn(selected.over && 'text-destructive')}>
                {words.left(budget, { over: selected.over, remaining: roundToMinorUnits(selected.base - selected.used, active.base) })}
              </span>
            </p>
          )}
          <ListCard>
            {matched.length === 0 && <div className="text-muted-foreground p-4 text-center text-sm">{t('noneInCycle')}</div>}
            {matched.map((tx) => <TransactionRow key={tx.id} tx={tx} showAccount="wide" />)}
          </ListCard>
        </section>
      </PageBody>

      <BudgetFormDialog open={editOpen} onOpenChange={setEditOpen} budget={budget} />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t('deleteDialog.title')}
        description={t('deleteDialog.description', { name: budget.name })}
        confirmLabel={tCommon('delete')}
        destructive
        onConfirm={() => {
          // The page closes itself once the budget is gone. Said only once the server
          // has done it; a refusal keeps the budget (the store or the update notice says why).
          void removeBudget(budget.id).then((res) => {
            if (res.ok) toast.success(t('deleteDialog.deletedToast'), { description: budget.name });
          });
        }}
      />
    </MobilePage>
  );
}
