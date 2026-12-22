'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { useAppLocale } from '@/components/i18n-provider';
import { Clock, Edit, Plus } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label, labelClassName } from '@/components/ui/label';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { PillGroup } from '@/components/ui/pill-group';
import { useLedger } from '@/components/ledger-provider';
import { useFinanceStore, type NewBudgetInput } from '@/lib/store';
import { useMoney } from '@/components/use-money';
import type { BudgetRow, BudgetType } from '@/lib/db/domain/budgets/types';
import { periodLabel, nextPeriod, periodOf, type Frequency } from '@/lib/budgets/period';
import { budgetEditPatch } from '@/lib/budgets/form-patch';
import { MOCK } from '@/lib/data';
import { categoryPath } from '@/lib/db/domain/categories/queries';
import { cn } from '@/lib/utils';
import { localToday } from '@/lib/local-today';

const FREQUENCIES = ['daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'] as const;

interface BudgetFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Provided when editing; omitted to create. */
  budget?: BudgetRow;
  /** Preselect the type for a fresh budget (e.g. the active tab). */
  defaultType?: BudgetType;
}

// Multi-select rendered as a wrapping row of toggle chips. Empty selection means
// "all" (handled by the caller's matching logic), so we surface that hint.
function ChipMultiSelect({
  label,
  options,
  selected,
  onToggle,
}: {
  label: string;
  options: { id: string; name: string }[];
  selected: Set<string>;
  onToggle: (id: string) => void;
}) {
  const t = useTranslations('budgets.form.chip');
  return (
    <div className="flex flex-col gap-1.5">
      <label data-slot="label" className={labelClassName}>
        {label}{' '}
        <span className="text-muted-foreground font-normal">
          {selected.size ? t('summary', { count: selected.size }) : t('all')}
        </span>
      </label>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = selected.has(o.id);
          return (
            <button
              key={o.id}
              type="button"
              onClick={() => onToggle(o.id)}
              className={cn(
                'rounded-full border px-2.5 py-1 text-xs transition-colors',
                on
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'border-border text-muted-foreground hover:text-foreground',
              )}
            >
              {o.name}
            </button>
          );
        })}
        {options.length === 0 && <span className="text-muted-foreground text-xs">{t('noneAvailable')}</span>}
      </div>
    </div>
  );
}

export function BudgetFormDialog(props: BudgetFormDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {/* Mount the form only while open so every open starts from the current
       * budget's values — the previous budget's edits used to linger. */}
      {props.open && (
        <BudgetFormBody key={props.budget?.id ?? 'new'} {...props} />
      )}
    </Dialog>
  );
}

function BudgetFormBody({ onOpenChange, budget, defaultType = 'expense' }: BudgetFormDialogProps) {
  const { active, activeId } = useLedger();
  const { fmt } = useMoney();
  const t = useTranslations('budgets.form');
  const tCommon = useTranslations('common');
  const { locale } = useAppLocale();
  const accounts = useFinanceStore((s) => s.accounts);
  const storeCats = useFinanceStore((s) => s.categories);
  const storeTags = useFinanceStore((s) => s.tags);
  const storeCps = useFinanceStore((s) => s.counterparties);
  const budgetGroups = useFinanceStore((s) => s.budgetGroups);
  const createBudget = useFinanceStore((s) => s.createBudget);
  const updateBudget = useFinanceStore((s) => s.updateBudget);
  const updateBudgetCycle = useFinanceStore((s) => s.updateBudgetCycle);
  const clearPendingAmount = useFinanceStore((s) => s.clearPendingAmount);

  const editing = !!budget;
  const [name, setName] = useState(budget?.name ?? '');
  const [type, setType] = useState<BudgetType>(budget?.type ?? defaultType);
  const [groupId, setGroupId] = useState<string>(budget?.groupId ?? 'none');
  const [amount, setAmount] = useState(budget ? String(budget.amount) : '');
  const [frequency, setFrequency] = useState(budget?.frequency ?? 'monthly');
  // A new budget starts on the first of this month (it was pinned to the demo data's May 2026).
  const [startDate, setStartDate] = useState(() => budget?.startDate ?? `${localToday().slice(0, 7)}-01`);
  const [recurring, setRecurring] = useState(budget ? budget.isRecurring === 1 : defaultType === 'expense');
  const [rollover, setRollover] = useState(budget ? budget.rollover === 1 : false);
  const [accountIds, setAccountIds] = useState<Set<string>>(new Set(budget?.accountIds ?? []));
  const [categoryIds, setCategoryIds] = useState<Set<string>>(new Set(budget?.categoryIds ?? []));
  const [tagIds, setTagIds] = useState<Set<string>>(new Set(budget?.tagIds ?? []));
  const [counterpartyIds, setCounterpartyIds] = useState<Set<string>>(new Set(budget?.counterpartyIds ?? []));
  const [saved, setSaved] = useState(budget ? String(budget.saved) : '');
  // In flight to the server: a second click must not interleave
  // updateBudget -> updateBudgetCycle with a first one (or reset the cycle twice).
  // The ref is the real guard (two clicks in one frame share the same render's
  // `saving`); the state only drives the disabled UI.
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const ledgerAccounts = accounts
    .filter((a) => a.ledgerId === activeId && a.isActive !== false)
    .map((a) => ({ id: a.id, name: a.name }));
  // Tags are ledger-scoped; merchants (counterparties) are global. Empty
  // selection means "all" (unconstrained), like the Categories/Accounts chips.
  const ledgerTags = storeTags
    .filter((t) => t.ledgerId === activeId)
    .map((t) => ({ id: t.id, name: t.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const merchants = storeCps
    .map((c) => ({ id: c.id, name: c.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const ledgerGroups = budgetGroups.filter((g) => g.ledgerId === activeId);
  // Labels render as the full `Parent › Child › Leaf` path so descendants are
  // unambiguous in the filter chip multiselect. Recursive budget matching means
  // picking a parent here also catches every descendant at match time.
  const projectedLedgerCats = storeCats.filter((c) => c.ledgerId === activeId);
  const projectedLedgerCatById = new Map(projectedLedgerCats.map((c) => [c.id, c]));
  const ledgerCats = (storeCats.length
    ? projectedLedgerCats
        .map((c) => ({ id: c.id, name: categoryPath(c, projectedLedgerCatById) }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : MOCK.categories
        .filter((c) => ((c as { ledger?: string }).ledger ?? 'personal') === activeId)
        .map((c) => ({ id: c.id, name: c.name })));

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setter(next);
  };

  const savedParsed = parseFloat(saved);
  const savedNum = Number.isFinite(savedParsed) ? savedParsed : 0;

  // What's actually changed vs the source row — drives the cycle-change /
  // amount-staging routing per BUDGET_CYCLES_PLAN §4. The patch carries only
  // the changed fields; an amount-only patch is what the server stages on a
  // recurring budget.
  const cycleChanged = editing && budget != null
    && (frequency !== budget.frequency || startDate !== budget.startDate);
  const amountChanged = editing && budget != null
    && parseFloat(amount || '0') !== budget.amount;
  const recurringNow = editing ? (budget?.isRecurring === 1) : recurring;
  const livePatch = editing && budget != null
    ? budgetEditPatch(budget, {
        name: name.trim(),
        type,
        groupId: groupId === 'none' ? null : groupId,
        amount: parseFloat(amount || '0'),
        isRecurring: type === 'income' ? 0 : recurring ? 1 : 0,
        rollover: type === 'expense' && rollover && frequency !== 'daily' ? 1 : 0,
        accountIds: [...accountIds],
        categoryIds: [...categoryIds],
        tagIds: [...tagIds],
        counterpartyIds: [...counterpartyIds],
        saved: savedNum,
      })
    : {};
  const stagingPath = editing && !cycleChanged && recurringNow
    && Object.keys(livePatch).length === 1 && livePatch.amount !== undefined;

  // Period-label hint for "takes effect next period" / "applies now".
  const nextPeriodLabel = editing && budget != null && recurringNow
    ? (() => {
        try {
          const today = localToday();
          const current = periodOf(today, budget.frequency as Frequency, budget.startDate);
          const np = nextPeriod(current, budget.frequency as Frequency, budget.startDate);
          return periodLabel(np, budget.frequency as Frequency, budget.startDate, locale);
        } catch {
          return null;
        }
      })()
    : null;

  const submitHint = !editing
    ? null
    : cycleChanged
      ? t('hint.cycleImmediate')
      : stagingPath && nextPeriodLabel
        ? t('hint.amountStaged', { period: nextPeriodLabel })
        : amountChanged || cycleChanged
          ? t('hint.saveImmediate')
          : t('hint.saveChanges');

  // Income goals track real matched transactions, so they need at least one
  // scope dimension (category/account/tag/merchant); an all-empty goal would
  // silently count *all* income (design §9-Q5).
  const incomeNoDimension =
    type === 'income' &&
    categoryIds.size === 0 &&
    accountIds.size === 0 &&
    tagIds.size === 0 &&
    counterpartyIds.size === 0;
  const submit = async () => {
    if (savingRef.current) return;
    const n = name.trim();
    const amt = parseFloat(amount);
    if (!n) return void toast.error(t('errors.name'));
    if (!(amt > 0)) return void toast.error(type === 'income' ? t('errors.targetGt0') : t('errors.limitGt0'));
    if (incomeNoDimension) return void toast.error(t('errors.needDimension'));
    const group = groupId === 'none' ? null : groupId;
    const cats = [...categoryIds];
    const accts = [...accountIds];
    const tags = [...tagIds];
    const cps = [...counterpartyIds];
    const rolloverInt = type === 'expense' && rollover && frequency !== 'daily' ? 1 : 0;

    savingRef.current = true;
    setSaving(true);
    try {
    if (editing && budget) {
      if (cycleChanged) {
        // Bundle any non-cycle edits through updateBudget; the server's
        // amount-staging rule won't trigger because the patch isn't
        // amount-only. They go first: new filters, or repeating again, recalculate
        // the carry-over, and the cycle change then starts it over from 0 (#1053).
        // Wait for each to land: both re-project the store, and out-of-order
        // replies would let the earlier state overwrite the later one.
        const sidePatch = {
          name: n !== budget.name ? n : undefined,
          type: type !== budget.type ? type : undefined,
          groupId: group !== (budget.groupId ?? null) ? group : undefined,
          isRecurring: (recurring ? 1 : 0) !== budget.isRecurring ? (recurring ? 1 : 0) : undefined,
          rollover: rolloverInt !== budget.rollover ? rolloverInt : undefined,
          accountIds: JSON.stringify(accts.sort()) !== JSON.stringify([...budget.accountIds].sort()) ? accts : undefined,
          categoryIds: JSON.stringify(cats.sort()) !== JSON.stringify([...budget.categoryIds].sort()) ? cats : undefined,
        };
        const hasSide = Object.values(sidePatch).some((v) => v !== undefined);
        if (hasSide) {
          const sideRes = await updateBudget(budget.id, sidePatch);
          if (!sideRes.ok) return;
        }
        // Cycle change is immediate per §4a: amount carries over,
        // pending_amount discarded, the budget starts over.
        const cycleRes = await updateBudgetCycle(budget.id, {
          frequency,
          startDate,
          amount: amountChanged ? amt : undefined,
        });
        if (!cycleRes.ok) return;
        toast.success(t('toasts.cycleUpdated'), { description: `${n} · ${t(`frequencies.${frequency as Frequency}`)}` });
      } else {
        const patch = budgetEditPatch(budget, {
          name: n,
          type,
          groupId: group,
          amount: amt,
          // Income goals are always one-shot (no cycle).
          isRecurring: type === 'income' ? 0 : recurring ? 1 : 0,
          rollover: rolloverInt,
          accountIds: accts,
          categoryIds: cats,
          tagIds: tags,
          counterpartyIds: cps,
          saved: savedNum,
        });
        if (Object.keys(patch).length > 0) {
          const res = await updateBudget(budget.id, patch);
          if (!res.ok) return;
        }
        const staged = Object.keys(patch).length === 1 && patch.amount !== undefined && budget.isRecurring === 1;
        toast.success(
          staged ? t('toasts.amountStaged') : t('toasts.updated'),
          { description: staged && nextPeriodLabel ? t('toasts.stagedTakesEffect', { period: nextPeriodLabel }) : n },
        );
      }
    } else {
      const input: NewBudgetInput = {
        name: n,
        type,
        amount: amt,
        groupId: group,
        frequency,
        startDate,
        // Income goals are always one-shot (no cycle).
        isRecurring: type === 'income' ? false : recurring,
        rollover: type === 'expense' && rollover && frequency !== 'daily',
        accountIds: accts,
        categoryIds: cats,
        ...(type === 'income'
          ? { tagIds: tags, counterpartyIds: cps, saved: savedNum }
          : {}),
        ledgerId: activeId,
      };
      createBudget(input);
      toast.success(t('toasts.created'), { description: n });
    }
    onOpenChange(false);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? t('editTitle') : t('newTitle')}</DialogTitle>
          <DialogDescription>
            {type === 'income' ? t('incomeDescription', { ledger: active.name }) : t('expenseDescription', { ledger: active.name })}
          </DialogDescription>
        </DialogHeader>

        <fieldset disabled={saving} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          {/* Type toggle */}
          <PillGroup
            items={[
              { id: 'expense' as BudgetType, label: t('types.expense') },
              { id: 'income' as BudgetType, label: t('types.income') },
            ]}
            value={type}
            onChange={(tv) => {
              setType(tv);
              if (!editing) setRecurring(tv === 'expense');
            }}
            semantics="buttons"
            className="flex p-1"
            itemClassName="flex-1 px-4 py-1.5 text-[13px] font-medium capitalize"
          />

          <Field className="flex flex-col gap-1.5">
            <Label htmlFor="b-name">{t('name')}</Label>
            <Input id="b-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder={type === 'income' ? t('incomePlaceholder') : t('expensePlaceholder')} />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="b-amount">{type === 'income' ? t('target') : t('limit')}</Label>
              <Input id="b-amount" type="number" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
              {budget?.pendingAmount != null && (
                <div className="text-warning bg-warning/10 mt-0.5 flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[11px]">
                  <span>
                    <Clock size={11} className="-mt-0.5 mr-1 inline" />
                    {nextPeriodLabel
                      ? t('pendingChipWithPeriod', { amount: fmt(budget.pendingAmount), period: nextPeriodLabel })
                      : t('pendingChip', { amount: fmt(budget.pendingAmount) })}
                  </span>
                  <button
                    type="button"
                    className="hover:underline"
                    onClick={() => clearPendingAmount(budget.id)}
                  >
                    {t('clearPending')}
                  </button>
                </div>
              )}
            </Field>
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="b-group">{t('group')}</Label>
              <Select
                value={groupId}
                onValueChange={setGroupId}
                items={{ none: t('noGroup'), ...Object.fromEntries(ledgerGroups.map((g) => [g.id, g.name])) }}
              >
                <SelectTrigger id="b-group" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t('noGroup')}</SelectItem>
                  {ledgerGroups.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
          </div>

          {/* Cycle / start-date / recurring only apply to expense budgets;
              income goals are one-shot and have no cycle. */}
          {type === 'expense' && (
            <div className="grid grid-cols-2 gap-3">
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="b-freq">{t('cycle')}</Label>
                <Select
                  value={frequency}
                  onValueChange={setFrequency}
                  items={Object.fromEntries(FREQUENCIES.map((f) => [f, t(`frequencies.${f}`)]))}
                >
                  <SelectTrigger id="b-freq" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {FREQUENCIES.map((f) => <SelectItem key={f} value={f}>{t(`frequencies.${f}`)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="b-start">{t('startDate')}</Label>
                <Input id="b-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
              </Field>
            </div>
          )}

          {type === 'expense' && (
            <Field className="flex items-center justify-between gap-3 text-sm">
              <Label htmlFor="b-recurring" className="cursor-pointer font-normal">
                {t('recurring')}
                <span className="text-muted-foreground">{t('recurringSuffix', { hint: recurring ? t('recurringRepeats') : t('recurringOneTime') })}</span>
              </Label>
              <Switch id="b-recurring" checked={recurring} onCheckedChange={setRecurring} />
            </Field>
          )}

          {type === 'expense' && (
            <Field className={cn('flex items-center justify-between gap-3 text-sm', frequency === 'daily' && 'opacity-50')}>
              <Label
                htmlFor="b-rollover"
                className={cn('font-normal', frequency === 'daily' ? 'cursor-not-allowed' : 'cursor-pointer')}
              >
                {t('rollover')}
                {frequency === 'daily' && (
                  <span className="text-muted-foreground ml-2 text-[11px]">{t('rolloverDailyHint')}</span>
                )}
              </Label>
              <Switch
                id="b-rollover"
                checked={rollover && frequency !== 'daily'}
                disabled={frequency === 'daily'}
                onCheckedChange={setRollover}
              />
            </Field>
          )}

          <ChipMultiSelect label={t('categories')} options={ledgerCats} selected={categoryIds} onToggle={(id) => toggle(categoryIds, setCategoryIds, id)} />
          <ChipMultiSelect label={t('accounts')} options={ledgerAccounts} selected={accountIds} onToggle={(id) => toggle(accountIds, setAccountIds, id)} />

          {type === 'income' && (
            <>
              <ChipMultiSelect label={t('tags')} options={ledgerTags} selected={tagIds} onToggle={(id) => toggle(tagIds, setTagIds, id)} />
              <ChipMultiSelect label={t('merchants')} options={merchants} selected={counterpartyIds} onToggle={(id) => toggle(counterpartyIds, setCounterpartyIds, id)} />

              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="b-saved">{t('savedSoFar')}</Label>
                <Input id="b-saved" type="number" inputMode="decimal" value={saved} onChange={(e) => setSaved(e.target.value)} placeholder="0.00" />
                <span className="text-muted-foreground text-[11px]">{t('savedSoFarHelp')}</span>
              </Field>

              {incomeNoDimension && (
                <div className="text-warning text-[11px]">{t('errors.needDimension')}</div>
              )}
            </>
          )}
        </fieldset>

        {submitHint && (
          <div className="text-muted-foreground mt-1 text-[11px]">{submitHint}</div>
        )}

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{tCommon('cancel')}</Button>
          </DialogClose>
          <Button onClick={submit} disabled={incomeNoDimension || saving}>
            {editing ? <Edit size={14} /> : <Plus size={14} />}
            {editing ? tCommon('save') : tCommon('create')}
          </Button>
        </DialogFooter>
    </DialogContent>
  );
}
