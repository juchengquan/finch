'use client';

import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Dots, Edit, Plus, Tags, Target, X, ChevU, ChevD, Swap, Check } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { ScreenHeader } from '@/components/ui/screen-header';
import { GroupCard } from '@/components/ui/group-card';
import { HeaderButton } from '@/components/ui/header-button';
import { PillGroup } from '@/components/ui/pill-group';
import { PageSkeleton } from '@/components/ui/skeleton';
import { SearchButton } from '@/components/command-palette';
import { BudgetFormDialog } from '@/components/budget-form-dialog';
import { EmptyState } from '@/components/empty-state';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { useLedger } from '@/components/ledger-provider';
import { useMoney } from '@/components/use-money';
import { useFinanceStore } from '@/lib/store';
import type { BudgetRow, BudgetType } from '@/lib/db/domain/budgets/queries';
import { budgetProgress } from '@/lib/select';
import { ledgerBudgetList, moveAmongVisible } from '@/lib/order';
import { cn } from '@/lib/utils';
import { useHydrated } from '@/components/use-hydrated';
import { useToday } from '@/components/use-today';

function BudgetListRow({
  budget,
  txns,
  today,
  fmt,
  categories,
  currency,
  reorder,
}: {
  budget: BudgetRow;
  txns: Parameters<typeof budgetProgress>[1];
  today: string;
  fmt: (n: number) => string;
  categories: Parameters<typeof budgetProgress>[3];
  currency: string;
  /** Set while the page is in reorder mode: the row stops being a link and
   *  grows a move up/down column. */
  reorder?: { canUp: boolean; canDown: boolean; onUp: () => void; onDown: () => void };
}) {
  const t = useTranslations('budgets.card');
  const tReorder = useTranslations('budgets');
  const p = budgetProgress(budget, txns, today, categories, currency);
  const isIncome = budget.type === 'income';
  const barPct = Math.min(p.pct, 100);
  // Ported from iOS: 3-color banding for expense budgets (green < 70, amber
  // 70–90, red > 90 / over) instead of the 2-state primary/destructive bar.
  const barColor = isIncome
    ? 'bg-success'
    : p.over || p.pct > 90
      ? 'bg-destructive'
      : p.pct >= 70
        ? 'bg-warning'
        : 'bg-primary';
  // Ported from iOS: whole days left in the cycle (UTC, floored at 0).
  //
  // `p.to` means one of two things. Without a turnover time it is the cycle's LAST
  // day; with one it is the day the cycle STOPS on, which is the next cycle's first
  // day — so counting to it would claim a day the budget does not have.
  const daysLeft = Math.max(
    0,
    Math.ceil((Date.parse(`${p.to}T00:00:00Z`) - Date.parse(`${today.slice(0, 10)}T00:00:00Z`)) / 86_400_000)
      - (p.toTime ? 1 : 0),
  );
  const body = (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-2">
          {budget.pendingAmount != null && (
            <span
              aria-label={t('pendingAria')}
              className="bg-warning size-1.5 shrink-0 self-center rounded-full"
            />
          )}
          <div className="truncate text-[15px]">{budget.name}</div>
        </div>
        <div className="shrink-0 text-[15px] tabular-nums">
          <span className={cn('font-medium', p.over && 'text-destructive')}>{fmt(p.used)}</span>
          <span className="text-muted-foreground"> / {fmt(p.base)}</span>
        </div>
      </div>
      <div className="bg-secondary relative mt-2 h-1 overflow-hidden rounded-full">
        <div className={cn('h-full rounded-full', barColor)} style={{ width: `${barPct}%` }} />
      </div>
      <div className="text-muted-foreground mt-1.5 flex items-baseline justify-between gap-3 text-[13px]">
        <span className={cn('shrink-0', p.over && 'text-destructive')}>
          {isIncome
            ? t('pctOfTarget', { pct: p.pct })
            : p.over
              ? t('over', { amount: fmt(-p.remaining) })
              : t('left', { amount: fmt(p.remaining) })}
        </span>
        <span className="min-w-0 truncate">
          <span className="capitalize">{budget.frequency}</span> · {p.from.slice(5)}–{p.to.slice(5)} · {t('daysLeft', { days: daysLeft })}
        </span>
      </div>
    </>
  );

  if (!reorder) {
    return (
      <Link
        href={`/budgets/${budget.id}`}
        className="hover:bg-muted/50 focus-visible:ring-ring/60 block px-4 py-3 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset"
      >
        {body}
      </Link>
    );
  }

  return (
    <div className="flex items-stretch gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">{body}</div>
      <div className="flex shrink-0 flex-col justify-center gap-1">
        <Button
          variant="outline"
          size="icon"
          className="size-8"
          aria-label={tReorder('moveUpAria', { name: budget.name })}
          disabled={!reorder.canUp}
          onClick={reorder.onUp}
        >
          <ChevU size={14} />
        </Button>
        <Button
          variant="outline"
          size="icon"
          className="size-8"
          aria-label={tReorder('moveDownAria', { name: budget.name })}
          disabled={!reorder.canDown}
          onClick={reorder.onDown}
        >
          <ChevD size={14} />
        </Button>
      </div>
    </div>
  );
}

const EMPTY_GROUP_DRAFT = { id: null as string | null, name: '' };

export default function BudgetsPage() {
  const { fmt } = useMoney();
  const { active, activeId } = useLedger();
  const t = useTranslations('budgets');
  const tCommon = useTranslations('common');
  const allTxns = useFinanceStore((s) => s.transactions);
  const budgets = useFinanceStore((s) => s.budgets);
  const budgetGroups = useFinanceStore((s) => s.budgetGroups);
  const allCategories = useFinanceStore((s) => s.categories);
  const createBudgetGroup = useFinanceStore((s) => s.createBudgetGroup);
  const updateBudgetGroup = useFinanceStore((s) => s.updateBudgetGroup);
  const deleteBudgetGroup = useFinanceStore((s) => s.deleteBudgetGroup);
  const budgetOrderByLedger = useFinanceStore((s) => s.budgetOrderByLedger);
  const setBudgetOrder = useFinanceStore((s) => s.setBudgetOrder);

  const [tab, setTab] = useState<BudgetType>('expense');
  const [reorderMode, setReorderMode] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editBudget, setEditBudget] = useState<BudgetRow | undefined>(undefined);
  const [groupOpen, setGroupOpen] = useState(false);
  const [groupDraft, setGroupDraft] = useState(EMPTY_GROUP_DRAFT);
  const [confirmDelGroup, setConfirmDelGroup] = useState<string | null>(null);

  const ledgerTxns = allTxns.filter((t) => (t.ledgerId ?? 'personal') === activeId);
  // The user's local today. Until it is known (server render, hydration), the
  // latest transaction date stands in, so both renders agree. It used to be the
  // stand-in for good: a future-dated rent payment moved the page to next month.
  const today = useToday() ?? (ledgerTxns.reduce((m, t) => (t.date > m ? t.date : m), '') || '2026-05-30');
  const hydrated = useHydrated();

  const ledgerGroups = budgetGroups.filter((g) => g.ledgerId === activeId);
  const storedOrder = budgetOrderByLedger[activeId];
  // The stored per-ledger order applied once here: flatIds is the whole
  // ledger order a move persists, typed/groups/ungrouped is what's rendered.
  const { flatIds, typed, groups: budgetGroupsView, ungrouped } = ledgerBudgetList(budgets, {
    ledgerId: activeId,
    tab,
    groups: ledgerGroups,
    order: storedOrder,
  });

  const moveBudget = (id: string, dir: -1 | 1, visibleIds: string[]) => {
    const next = moveAmongVisible(flatIds, visibleIds, id, dir);
    if (next) setBudgetOrder(activeId, next);
  };

  const openCreate = () => {
    setEditBudget(undefined);
    setFormOpen(true);
  };
  const openCreateGroup = () => {
    setGroupDraft(EMPTY_GROUP_DRAFT);
    setGroupOpen(true);
  };
  const openEditGroup = (id: string, name: string) => {
    setGroupDraft({ id, name });
    setGroupOpen(true);
  };
  const saveGroup = () => {
    const name = groupDraft.name.trim();
    if (!name) return void toast.error(t('groupDialog.nameRequired'));
    if (groupDraft.id) {
      updateBudgetGroup(groupDraft.id, { name });
      toast.success(t('groupDialog.updatedToast'));
    } else {
      createBudgetGroup({ name, ledgerId: activeId });
      toast.success(t('groupDialog.createdToast'), { description: name });
    }
    setGroupOpen(false);
  };
  const confirmDelete = () => {
    if (!confirmDelGroup) return;
    deleteBudgetGroup(confirmDelGroup);
    toast.success(t('deleteGroupDialog.deletedToast'));
    setConfirmDelGroup(null);
  };

  const addMenuItems = (
    <>
      <DropdownMenuItem onClick={openCreate}>
        <Target size={14} />
        {t('menu.newBudget')}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={openCreateGroup}>
        <Tags size={14} />
        {t('menu.newGroup')}
      </DropdownMenuItem>
    </>
  );

  const trailing = (
    <>
      <SearchButton />
      <HeaderButton
        variant={reorderMode ? 'default' : 'outline'}
        aria-label={reorderMode ? t('reorderDone') : t('reorder')}
        title={reorderMode ? t('reorderDone') : t('reorder')}
        aria-pressed={reorderMode}
        onClick={() => setReorderMode((r) => !r)}
      >
        {reorderMode ? <Check size={18} /> : <Swap size={18} />}
      </HeaderButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <HeaderButton aria-label={t('addAria')}><Plus size={18} /></HeaderButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">{addMenuItems}</DropdownMenuContent>
      </DropdownMenu>
    </>
  );

  const tabLabel = t(`tabs.${tab}`);

  if (!hydrated) {
    return (
      <MobilePage header={<ScreenHeader title={t('title')} trailing={trailing} />}>
        <PageSkeleton rows={4} />
      </MobilePage>
    );
  }

  const renderGroup = (key: string, name: string, items: BudgetRow[], groupId: string | null) => (
    <GroupCard
      key={key}
      title={name}
      // What the group may spend (or aims to save) in all. Only over one period:
      // a weekly, a monthly and a yearly limit don't add up to anything.
      figure={items.length > 0 && items.every((b) => b.frequency === items[0].frequency)
        ? fmt(items.reduce((sum, b) => sum + budgetProgress(b, ledgerTxns, today, allCategories, active.base).base, 0))
        : undefined}
      action={groupId && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('groupActionsAria', { name })}
              className="text-muted-foreground rounded-full"
            >
              <Dots size={16} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => openEditGroup(groupId, name)}>
              <Edit size={14} />
              {t('groupActions.rename')}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={() => setConfirmDelGroup(groupId)}>
              <X size={14} />
              {t('groupActions.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    >
      {items.length === 0 && <EmptyState variant="inline" title={t('emptyGroup', { type: tabLabel })} />}
      {items.map((b, i) => (
        <BudgetListRow
          key={b.id}
          budget={b}
          txns={ledgerTxns}
          today={today}
          fmt={fmt}
          categories={allCategories}
          currency={active.base}
          reorder={
            reorderMode
              ? {
                  canUp: i > 0,
                  canDown: i < items.length - 1,
                  onUp: () => moveBudget(b.id, -1, items.map((x) => x.id)),
                  onDown: () => moveBudget(b.id, 1, items.map((x) => x.id)),
                }
              : undefined
          }
        />
      ))}
    </GroupCard>
  );

  return (
    <MobilePage header={<ScreenHeader title={t('title')} trailing={trailing} />}>
      <PageBody className="pb-0">
      <div className="flex items-center justify-between">
        <PillGroup
          items={[
            { id: 'expense' as BudgetType, label: t('tabs.expense') },
            { id: 'income' as BudgetType, label: t('tabs.income') },
          ]}
          value={tab}
          onChange={setTab}
          semantics="buttons"
          className="mb-4 p-1"
          itemClassName="px-4 py-1.5 text-[13px] font-medium capitalize"
        />
        {/* Desktop actions: the mobile ScreenHeader (and its reorder/add
            buttons) is md:hidden, so surface the same controls here for md+
            viewports, driven by the same reorderMode state. */}
        <div className="mb-4 hidden items-center gap-2 md:flex">
          <Button
            size="sm"
            variant={reorderMode ? 'default' : 'outline'}
            aria-pressed={reorderMode}
            onClick={() => setReorderMode((r) => !r)}
          >
            {reorderMode ? <Check size={14} /> : <Swap size={14} />}
            {reorderMode ? t('reorderDone') : t('reorder')}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline">
                <Plus size={14} />
                {t('newButton')}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">{addMenuItems}</DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      </PageBody>

      <PageBody className="flex flex-col gap-3">
        {typed.length === 0 && ledgerGroups.length === 0 ? (
          <EmptyState
            variant="page"
            className="px-0"
            icon="target"
            title={t.rich('empty.title', {
              type: tabLabel,
              ledger: () => <span className="text-foreground font-medium">{active.name}</span>,
            })}
            description={t('empty.description')}
          />
        ) : (
          <>
            {budgetGroupsView.map(({ id, items }) => {
              const g = ledgerGroups.find((lg) => lg.id === id);
              return g ? renderGroup(g.id, g.name, items, g.id) : null;
            })}
            {ungrouped.length > 0 && renderGroup('__ungrouped__', t('ungroupedLabel'), ungrouped, null)}
          </>
        )}
      </PageBody>

      <BudgetFormDialog open={formOpen} onOpenChange={setFormOpen} budget={editBudget} defaultType={tab} />

      <Dialog open={groupOpen} onOpenChange={setGroupOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{groupDraft.id ? t('groupDialog.renameTitle') : t('groupDialog.newTitle')}</DialogTitle>
            <DialogDescription>{t('groupDialog.description')}</DialogDescription>
          </DialogHeader>
          <Field className="flex flex-col gap-1.5">
            <Label htmlFor="bg-name">{t('groupDialog.name')}</Label>
            <Input
              id="bg-name"
              value={groupDraft.name}
              onChange={(e) => setGroupDraft((d) => ({ ...d, name: e.target.value }))}
              onKeyDown={(e) => e.key === 'Enter' && saveGroup()}
              autoFocus
            />
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={saveGroup}>{groupDraft.id ? tCommon('save') : tCommon('create')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!confirmDelGroup} onOpenChange={(o) => !o && setConfirmDelGroup(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('deleteGroupDialog.title')}</DialogTitle>
            <DialogDescription>{t('deleteGroupDialog.description')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button variant="destructive" onClick={confirmDelete}>
              {tCommon('delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MobilePage>
  );
}
