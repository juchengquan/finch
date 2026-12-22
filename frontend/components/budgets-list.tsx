'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Check, ChevD, ChevU, Clock, Coins, Dots, Edit, Plus, Swap, Tags, Target, X } from '@/components/icons';
import { BudgetFormDialog } from '@/components/budget-form-dialog';
import { BudgetSummaryCard } from '@/components/budget-summary-card';
import { SearchButton } from '@/components/command-palette';
import { EmptyState } from '@/components/empty-state';
import { useLedger } from '@/components/ledger-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { BudgetBar } from '@/components/ui/budget-bar';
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { GroupCard } from '@/components/ui/group-card';
import { HeaderButton } from '@/components/ui/header-button';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { ListCard, ListLinkRow, ListRow } from '@/components/ui/list-card';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SectionHeader } from '@/components/ui/section-header';
import { PageSkeleton } from '@/components/ui/skeleton';
import { slashes, useBudgetWords } from '@/components/use-budget-words';
import { useClosedGroups } from '@/components/use-closed-groups';
import { useHydrated } from '@/components/use-hydrated';
import { useMoney } from '@/components/use-money';
import { useToday } from '@/components/use-today';
import { budgetFigures, budgetPhase, budgetTone, endsBefore, sharedLimit, summarizeBudgets, type BudgetFigures } from '@/lib/budgets/summary';
import type { BudgetRow, BudgetType } from '@/lib/db/domain/budgets/types';
import { ledgerBudgetList, moveAmongVisible } from '@/lib/order';
import { useFinanceStore } from '@/lib/store';
import { cn } from '@/lib/utils';

/** One budget in two lines and a bar: its name and figures, then what is left and
 *  how long it runs. */
function BudgetRowBody({ budget, progress: p, today }: BudgetFigures & { today: string }) {
  const t = useTranslations('budgets.card');
  const { fmt } = useMoney();
  const words = useBudgetWords();
  const time = words.time(budget, p);
  // One that isn't running says only when it starts or ended.
  const running = budgetPhase(budget, today) === 'running';
  const dates = running && budget.isRecurring === 1 && !endsBefore(budget, p);
  return (
    <div className="py-0.5">
      <div className="flex items-baseline justify-between gap-3 text-[15px]">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{budget.name}</span>
          {budget.pendingAmount != null && (
            <span className="text-warning shrink-0" title={t('pendingAria')}>
              <Clock size={13} aria-hidden />
              <span className="sr-only">{t('pendingAria')}</span>
            </span>
          )}
        </span>
        <span className="shrink-0 whitespace-nowrap tabular-nums">
          <span className={cn('font-medium', p.over && 'text-destructive')}>{fmt(p.used)}</span>
          <span className="text-muted-foreground"> / {fmt(p.base)}</span>
        </span>
      </div>
      <BudgetBar used={p.used} base={p.base} over={p.over} tone={budgetTone(budget.type, p)} className="mt-1.5 h-1" />
      <div className="text-muted-foreground mt-1.5 flex items-baseline justify-between gap-3 text-[13px] tabular-nums">
        <span className={cn('shrink-0', p.over && 'text-destructive')}>{words.left(budget, p)}</span>
        {/* One line high: where the dates don't fit whole they wrap out of sight. The
            budget's page always has them. */}
        <span className="flex h-[1lh] min-w-0 flex-1 flex-wrap justify-end overflow-hidden">
          <span className="max-w-full truncate">
            {[running && words.period(budget), time].filter(Boolean).join(' · ')}
          </span>
          {dates && <span className="whitespace-pre"> · {slashes(p.from).slice(5)}–{slashes(p.to).slice(5)}</span>}
        </span>
      </div>
    </div>
  );
}

const EMPTY_GROUP_DRAFT = { id: null as string | null, name: '' };

/** The list on /budgets, and beside an open budget: the summary, budgets without a
 *  group, then the groups. The same order as on iOS. */
export function BudgetsList({ selectedId }: { selectedId: string | null }) {
  const { fmt } = useMoney();
  const { active, activeId } = useLedger();
  const t = useTranslations('budgets');
  const tCommon = useTranslations('common');
  const transactions = useFinanceStore((s) => s.transactions);
  const budgets = useFinanceStore((s) => s.budgets);
  const budgetGroups = useFinanceStore((s) => s.budgetGroups);
  const categories = useFinanceStore((s) => s.categories);
  const createBudgetGroup = useFinanceStore((s) => s.createBudgetGroup);
  const updateBudgetGroup = useFinanceStore((s) => s.updateBudgetGroup);
  const deleteBudgetGroup = useFinanceStore((s) => s.deleteBudgetGroup);
  const order = useFinanceStore((s) => s.budgetOrderByLedger[activeId]);
  const setBudgetOrder = useFinanceStore((s) => s.setBudgetOrder);

  const [reordering, setReordering] = useState(false);
  /** The kind of budget being created, or null. */
  const [creating, setCreating] = useState<BudgetType | null>(null);
  const [groupOpen, setGroupOpen] = useState(false);
  const [groupDraft, setGroupDraft] = useState(EMPTY_GROUP_DRAFT);
  const [confirmDeleteGroupId, setConfirmDeleteGroupId] = useState<string | null>(null);
  const { isOpen, setOpen } = useClosedGroups('budgets', activeId);
  const hydrated = useHydrated();
  const today = useToday();

  // Worked out once for each budget, so the rows, the groups' totals and the card
  // are the same figures.
  const figures = useMemo(
    () => (today ? budgetFigures(budgets.filter((b) => b.ledgerId === activeId), transactions, today, categories, active.base) : []),
    [budgets, activeId, transactions, today, categories, active.base],
  );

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
    if (!confirmDeleteGroupId) return;
    deleteBudgetGroup(confirmDeleteGroupId);
    toast.success(t('deleteGroupDialog.deletedToast'));
    setConfirmDeleteGroupId(null);
  };

  const addMenuItems = (
    <>
      <DropdownMenuItem onClick={() => setCreating('expense')}>
        <Target size={14} />
        {t('menu.newBudget')}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => setCreating('income')}>
        <Coins size={14} />
        {t('menu.newGoal')}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={openCreateGroup}>
        <Tags size={14} />
        {t('menu.newGroup')}
      </DropdownMenuItem>
    </>
  );
  const reorderLabel = reordering ? t('reorderDone') : t('reorder');
  const ReorderIcon = reordering ? Check : Swap;

  const header = (
    <ScreenHeader
      title={t('title')}
      trailing={
        <>
          <SearchButton />
          <HeaderButton
            variant={reordering ? 'default' : 'outline'}
            aria-label={reorderLabel}
            title={reorderLabel}
            onClick={() => setReordering(!reordering)}
          >
            <ReorderIcon size={18} />
          </HeaderButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <HeaderButton aria-label={t('addAria')}><Plus size={18} /></HeaderButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">{addMenuItems}</DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    />
  );

  // Wait for the first server load, and for the user's own date.
  if (!hydrated || !today) return <MobilePage header={header}><PageSkeleton rows={5} /></MobilePage>;

  const ledgerGroups = budgetGroups.filter((g) => g.ledgerId === activeId);
  const { flatIds, ungrouped, groups } = ledgerBudgetList(budgets, { ledgerId: activeId, groups: ledgerGroups, order });
  const figuresOf = (rows: BudgetRow[]) => rows.map((b) => figures.find((f) => f.budget.id === b.id)!);

  const move = (id: string, dir: -1 | 1, siblings: string[]) => {
    const next = moveAmongVisible(flatIds, siblings, id, dir);
    if (next) setBudgetOrder(activeId, next);
  };

  // No wrapper: the card draws its dividers between its direct children.
  const rowsOf = (rows: BudgetFigures[]) => {
    const ids = rows.map((r) => r.budget.id);
    return rows.map((r, i) => {
      const { id, name } = r.budget;
      const body = <BudgetRowBody {...r} today={today} />;
      if (!reordering) {
        return <ListLinkRow key={id} href={`/budgets/${id}`} current={id === selectedId}>{body}</ListLinkRow>;
      }
      return (
        <ListRow
          key={id}
          className={cn(id === selectedId && 'bg-primary/10')}
          trailing={
            <div className="flex shrink-0 flex-col gap-1">
              {([['moveUpAria', -1, ChevU, i > 0], ['moveDownAria', 1, ChevD, i < rows.length - 1]] as const).map(([label, dir, Icon, can]) => (
                // Not `disabled` at the end of the list: that would take the focus away
                // from whoever moves a budget there with the keyboard.
                <Button
                  key={dir}
                  variant="outline"
                  size="icon"
                  className="size-8 aria-disabled:opacity-50"
                  aria-label={t(label, { name })}
                  aria-disabled={!can}
                  onClick={() => move(id, dir, ids)}
                >
                  <Icon size={14} />
                </Button>
              ))}
            </div>
          }
        >
          {body}
        </ListRow>
      );
    });
  };

  return (
    <MobilePage header={header}>
      <PageBody className="columns:pr-4 flex flex-col gap-3">
        <SectionHeader
          className="-mb-1 max-md:hidden"
          title={t('allBudgets')}
          action={
            <>
              <Button size="sm" variant={reordering ? 'default' : 'outline'} onClick={() => setReordering(!reordering)}>
                <ReorderIcon size={14} />
                {reorderLabel}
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
            </>
          }
        />

        {flatIds.length > 0 ? (
          <BudgetSummaryCard summary={summarizeBudgets(figures, today, active.base)} />
        ) : (
          <EmptyState
            title={t.rich('empty.title', {
              ledger: () => <span className="text-foreground font-medium">{active.name}</span>,
            })}
            description={t('empty.description')}
          />
        )}

        {ungrouped.length > 0 && <ListCard>{rowsOf(figuresOf(ungrouped))}</ListCard>}

        {groups.map(({ id, items }) => {
          const { name } = ledgerGroups.find((g) => g.id === id)!;
          const rows = figuresOf(items);
          const total = sharedLimit(rows, today, active.base);
          return (
            <GroupCard
              key={id}
              open={isOpen(id)}
              onOpenChange={(open) => setOpen(id, open)}
              title={name}
              figure={total && (
                <span className="flex flex-col text-right">
                  {fmt(total.limit)}
                  {total.notRunning > 0 && <span className="text-[13px] leading-4">{t('groupNotRunning', { count: total.notRunning })}</span>}
                </span>
              )}
              action={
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
                    <DropdownMenuItem onClick={() => openEditGroup(id, name)}>
                      <Edit size={14} />
                      {t('groupActions.rename')}
                    </DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onClick={() => setConfirmDeleteGroupId(id)}>
                      <X size={14} />
                      {t('groupActions.delete')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              }
            >
              {rows.length > 0 ? rowsOf(rows) : <EmptyState variant="inline" title={t('emptyGroup')} />}
            </GroupCard>
          );
        })}
      </PageBody>

      <BudgetFormDialog open={creating !== null} onOpenChange={(open) => !open && setCreating(null)} defaultType={creating ?? undefined} />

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

      <Dialog open={!!confirmDeleteGroupId} onOpenChange={(o) => !o && setConfirmDeleteGroupId(null)}>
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
