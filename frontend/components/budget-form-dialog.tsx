'use client';

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { useAppLocale } from '@/components/i18n-provider';
import { Banknote, Calendar, Clock, Fork, Sync, Wallet, Tag, Grid } from '@/components/icons';
import { ChoiceRow, MultiPickRow, useCategoryPath } from '@/components/form-pickers';
import { FORM_BAR_PILL, FORM_BODY, FormAlert, FormBar, FormSheet } from '@/components/form-sheet';
import { FormCard, FormControlRow, FormRow, FormTextRow, RowNote } from '@/components/ui/form-row';
import { Switch } from '@/components/ui/switch';
import { PillGroup } from '@/components/ui/pill-group';
import { useErrorText } from '@/components/use-error-text';
import { useFormWork, useLeaveGuard, useOnce } from '@/components/use-leave-guard';
import { useLedger } from '@/components/ledger-provider';
import { useMoney } from '@/components/use-money';
import { periodLabel, nextPeriod, periodOf, type Frequency } from '@/lib/budgets/period';
import { budgetEditPatch } from '@/lib/budgets/form-patch';
import { localToday } from '@/lib/local-today';
import { useFinanceStore } from '@/lib/store';
import { cleanAmount } from '@/lib/transaction-edit';
import type { BudgetRow, BudgetType } from '@/lib/db/domain/budgets/types';

const FREQUENCIES = ['daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'] as const;

interface BudgetFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Provided when editing; omitted to create. */
  budget?: BudgetRow;
  /** Preselect the type for a fresh budget (e.g. the active tab). */
  defaultType?: BudgetType;
}

/** The budget form: a dialog on desktop, the whole screen on a phone. */
export function BudgetFormDialog({ open, onOpenChange, budget, defaultType }: BudgetFormDialogProps) {
  const t = useTranslations('budgets.form');
  const { leave, prompt, onWork } = useLeaveGuard({ open, onLeave: () => onOpenChange(false) });
  return (
    <FormSheet open={open} onLeave={leave} title={budget ? t('editTitle') : t('newTitle')}>
      {open && <BudgetForm key={budget?.id ?? 'new'} budget={budget} defaultType={defaultType} leave={leave} onDone={() => onOpenChange(false)} onWork={onWork} />}
      {prompt}
    </FormSheet>
  );
}

function BudgetForm({ budget, defaultType = 'expense', leave, onDone, onWork }: {
  budget?: BudgetRow;
  defaultType?: BudgetType;
  leave: () => void;
  onDone: () => void;
  onWork: (work: { dirty: boolean; busy: boolean; unsure?: boolean }) => void;
}) {
  const { activeId } = useLedger();
  const { fmt } = useMoney();
  const t = useTranslations('budgets.form');
  const { locale } = useAppLocale();
  const errorText = useErrorText();
  const pathOf = useCategoryPath();
  const budgets = useFinanceStore((s) => s.budgets);
  const accounts = useFinanceStore((s) => s.accounts);
  const categories = useFinanceStore((s) => s.categories);
  const tags = useFinanceStore((s) => s.tags);
  const counterparties = useFinanceStore((s) => s.counterparties);
  const budgetGroups = useFinanceStore((s) => s.budgetGroups);
  const live = budget ? budgets.find((b) => b.id === budget.id) ?? budget : undefined;
  const editing = !!budget;

  const [name, setName] = useState(budget?.name ?? '');
  const [type, setType] = useState<BudgetType>(budget?.type ?? defaultType);
  const [groupId, setGroupId] = useState<string>(budget?.groupId ?? '');
  const [amount, setAmount] = useState(budget ? String(budget.amount) : '');
  const [frequency, setFrequency] = useState(budget?.frequency ?? 'monthly');
  const [startDate, setStartDate] = useState(() => budget?.startDate ?? `${localToday().slice(0, 7)}-01`);
  const [recurring, setRecurring] = useState(budget ? budget.isRecurring === 1 : defaultType === 'expense');
  const [rollover, setRollover] = useState(budget ? budget.rollover === 1 : false);
  const [accountIds, setAccountIds] = useState<string[]>(budget?.accountIds ?? []);
  const [categoryIds, setCategoryIds] = useState<string[]>(budget?.categoryIds ?? []);
  const [tagIds, setTagIds] = useState<string[]>(budget?.tagIds ?? []);
  const [counterpartyIds, setCounterpartyIds] = useState<string[]>(budget?.counterpartyIds ?? []);
  const [saved, setSaved] = useState(budget ? String(budget.saved) : '');
  const [saving, setSaving] = useState(false);
  const [unsure, setUnsure] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const options = {
    group: budgetGroups.filter((g) => g.ledgerId === activeId).map((g) => ({ id: g.id, label: g.name })),
    cycle: FREQUENCIES.map((f) => ({ id: f as string, label: t(`frequencies.${f}`) })),
    accounts: accounts.filter((a) => a.ledgerId === activeId && a.isActive !== false).map((a) => ({ id: a.id, label: a.name })),
    categories: categories.filter((c) => c.ledgerId === activeId).map((c) => ({ id: c.id, label: pathOf(c.id) ?? c.name })),
    tags: tags.filter((tg) => tg.ledgerId === activeId).map((tg) => ({ id: tg.id, label: tg.name })),
    merchants: counterparties.map((c) => ({ id: c.id, label: c.name })),
  };

  const amountNum = (v: string) => Number.parseFloat(v) || 0;
  const amt = parseFloat(amount);
  const savedNum = Number.isFinite(parseFloat(saved)) ? parseFloat(saved) : 0;
  const income = type === 'income';
  const recurringNow = editing ? live?.isRecurring === 1 : recurring;
  const rolloverInt = type === 'expense' && rollover && frequency !== 'daily' ? 1 : 0;

  // What is different from the budget as it is now (the ledger, after a save).
  const patch: Record<string, unknown> = editing && live
    ? { ...budgetEditPatch(live, {
        name: name.trim(), type, groupId: groupId || null, amount: amt || 0,
        isRecurring: income ? 0 : recurring ? 1 : 0, rollover: rolloverInt,
        accountIds, categoryIds, tagIds, counterpartyIds, saved: savedNum,
      }) }
    : {};
  const cycleChanged = editing && !!live && (frequency !== live.frequency || startDate !== live.startDate);
  if (cycleChanged) {
    delete patch.frequency;
    delete patch.amount;
    if (amt !== (live?.amount ?? 0)) patch.amount = amt;
  }
  const creatingDraft = !editing && (name !== '' || amount !== '' || accountIds.length > 0 || categoryIds.length > 0 || groupId !== '' || (type !== defaultType) || (rollover) || (recurring !== (defaultType === 'expense')));
  const dirty = editing ? cycleChanged || Object.keys(patch).length > 0 : creatingDraft;

  const incomeNoDimension = income && categoryIds.length === 0 && accountIds.length === 0 && tagIds.length === 0 && counterpartyIds.length === 0;

  useFormWork(onWork, dirty, saving, unsure);

  const nextPeriodText = editing && live && recurringNow ? (() => {
    try {
      const current = periodOf(localToday(), live.frequency as Frequency, live.startDate);
      return periodLabel(nextPeriod(current, live.frequency as Frequency, live.startDate), live.frequency as Frequency, live.startDate, locale);
    } catch { return null; }
  })() : null;

  const save = useOnce(async () => {
    setError(null);
    const n = name.trim();
    if (!n) return setError(t('errors.name'));
    if (!(amt > 0)) return setError(t(income ? 'errors.targetGt0' : 'errors.limitGt0'));
    if (incomeNoDimension) return setError(t('errors.needDimension'));
    setSaving(true);
    const { trySync } = await import('@/lib/store/hydrate');
    if (editing && live) {
      if (cycleChanged) {
        const res = await trySync('updateBudgetCycle', { id: live.id, patch: { frequency, startDate, amount: amt !== live.amount ? amt : undefined } });
        if (!res.ok) { setSaving(false); setUnsure(!!res.unknown); return setError(res.unknown ? t('noAnswer') : (res.error as Error).message); }
      }
      const side = { ...patch };
      if (Object.keys(side).length > 0) {
        const res = await trySync('updateBudget', { id: live.id, patch: side });
        if (!res.ok) { setSaving(false); setUnsure(!!res.unknown); return setError(res.unknown ? t('noAnswer') : (res.error as Error).message); }
      }
      setSaving(false);
      toast.success(cycleChanged ? t('toasts.cycleUpdated') : t('toasts.updated'), { description: n });
      return onDone();
    }
    const createBudget = useFinanceStore.getState().createBudget;
    const input = {
      name: n, type, amount: amt, groupId: groupId || null, frequency, startDate,
      isRecurring: income ? false : recurring, rollover: type === 'expense' && rollover && frequency !== 'daily',
      accountIds, categoryIds,
      ...(income ? { tagIds, counterpartyIds, saved: savedNum } : {}),
      ledgerId: activeId,
    };
    const { synced } = createBudget(input as never);
    const res = await synced;
    setSaving(false);
    if (!res.ok) { setUnsure(!!(res as { unknown?: boolean }).unknown); return setError((res as { unknown?: boolean }).unknown ? t('noAnswer') : errorText(res.error)); }
    toast.success(t('toasts.created'), { description: n });
    onDone();
  });

  return (
    <>
      <FormBar
        title={editing ? t('editTitle') : t('newTitle')}
        center={(
          <PillGroup
            aria-label={t('typeAria')}
            items={(['expense', 'income'] as const).map((id) => ({ id, label: t(`types.${id}`) }))}
            value={type}
            onChange={(next) => { setType(next); if (!editing) setRecurring(next === 'expense'); }}
            className="p-0.5"
            itemClassName={FORM_BAR_PILL}
          />
        )}
        onClose={leave}
        onSave={save}
        saving={saving}
        saveLabel={editing ? undefined : t('create')}
      />
      <div className={FORM_BODY} inert={saving}>
        {error && <FormAlert>{error}</FormAlert>}
        <FormCard>
          <FormTextRow id="b-name" icon={Tag} label={t('name')} value={name} data-autofocus onChange={(e) => setName(e.target.value)} placeholder={income ? t('incomePlaceholder') : t('expensePlaceholder')} />
          <FormTextRow
            id="b-amount"
            icon={Banknote}
            tone="amount"
            label={income ? t('target') : t('limit')}
            value={amount}
            inputMode="decimal"
            placeholder="0"
            className="tabular-nums"
            onChange={(e) => setAmount(cleanAmount(e.target.value))}
            trailing={<span className="text-muted-foreground text-[15px]">USD</span>}
            note={live?.pendingAmount != null && (
              <RowNote tone="warning"><Clock size={11} aria-hidden className="mr-1 inline" />{t('pendingChip', { amount: fmt(live.pendingAmount) })}</RowNote>
            )}
          />
          <ChoiceRow icon={Grid} label={t('group')} value={groupId || 'none'} options={[...(options.group.length ? options.group : []), { id: 'none', label: t('noGroup') }]} onChange={setGroupId} />
        </FormCard>
        {type === 'expense' ? (
          <FormCard>
            <ChoiceRow icon={Sync} label={t('cycle')} value={frequency} options={options.cycle} onChange={setFrequency} />
            <FormRow icon={Calendar} tone="date" label={t('startDate')} htmlFor="b-start">
              <input id="b-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-full bg-transparent text-base outline-none md:text-[15px]" />
            </FormRow>
            <FormControlRow icon={Sync} label={t('recurring')} control={<Switch aria-label={t('recurring')} checked={recurring} onCheckedChange={setRecurring} />} />
            <FormControlRow icon={Sync} label={t('rollover')} control={<Switch aria-label={t('rollover')} checked={rollover && frequency !== 'daily'} disabled={frequency === 'daily'} onCheckedChange={setRollover} />} />
          </FormCard>
        ) : (
          <FormCard>
            <FormTextRow icon={Banknote} tone="amount" label={t('savedSoFar')} value={saved} inputMode="decimal" placeholder="0" onChange={(e) => setSaved(cleanAmount(e.target.value))} note={<RowNote>{t('savedSoFarHelp')}</RowNote>} />
          </FormCard>
        )}
        <FormCard>
          <MultiPickRow icon={Fork} tone="category" label={t('categories')} options={options.categories} selected={new Set(categoryIds)} onChange={setCategoryIds} emptyLabel={t('allOf', { what: t('categories').toLowerCase() })} />
          <MultiPickRow icon={Wallet} tone="account" label={t('accounts')} options={options.accounts} selected={new Set(accountIds)} onChange={setAccountIds} emptyLabel={t('allOf', { what: t('accounts').toLowerCase() })} />
          {income && (
            <>
              <MultiPickRow icon={Tag} tone="tags" label={t('tags')} options={options.tags} selected={new Set(tagIds)} onChange={setTagIds} emptyLabel={t('allOf', { what: t('tags').toLowerCase() })} />
              <MultiPickRow icon={Grid} label={t('merchants')} options={options.merchants} selected={new Set(counterpartyIds)} onChange={setCounterpartyIds} emptyLabel={t('allOf', { what: t('merchants').toLowerCase() })} />
            </>
          )}
        </FormCard>
        {nextPeriodText && cycleChanged && <p className="text-muted-foreground px-4 text-[13px]">{t('hint.cycleImmediate')}</p>}
      </div>
    </>
  );
}
