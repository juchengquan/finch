'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { useAppLocale } from '@/components/i18n-provider';
import { Banknote, Calendar, Clock, Fork, Sync, Wallet, Tag, Grid } from '@/components/icons';
import { ChoiceRow, MultiPickRow, useCategoryPath } from '@/components/form-pickers';
import { FORM_BAR_PILL, FORM_BODY, FormAlert, FormBar, FormSheet } from '@/components/form-sheet';
import { HiddenAmount } from '@/components/hidden-amount';
import { FormCard, FormControlRow, FormDateRow, FormRow, FormTextRow, RowNote } from '@/components/ui/form-row';
import { Switch } from '@/components/ui/switch';
import { PillGroup } from '@/components/ui/pill-group';
import { fullDay } from '@/components/use-budget-words';
import { useErrorText } from '@/components/use-error-text';
import { useFormWork, useLeaveGuard, useOnce } from '@/components/use-leave-guard';
import { useLedger } from '@/components/ledger-provider';
import { useMoney } from '@/components/use-money';
import { periodLabel, nextPeriod, periodOf, type Frequency } from '@/shared/budgets/period';
import { budgetEditPatch, budgetEnd } from '@/lib/budgets/form-patch';
import type { Args } from '@/shared/api/actions';
import { localToday } from '@/shared/local-today';
import { newId } from '@/lib/store/_shared/ids';
import { trySync } from '@/lib/store/hydrate';
import { useFinanceStore } from '@/lib/store';
import { cleanAmount } from '@/lib/transaction-edit';
import type { BudgetRow, BudgetType } from '@/shared/types/budgets';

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
  const { activeId, active } = useLedger();
  const { fmt, privacy } = useMoney();
  const t = useTranslations('budgets.form');
  const tPicker = useTranslations('picker');
  const { locale } = useAppLocale();
  const errorText = useErrorText();
  const pathOf = useCategoryPath();
  const budgets = useFinanceStore((s) => s.budgets);
  const accounts = useFinanceStore((s) => s.accounts);
  const categories = useFinanceStore((s) => s.categories);
  const tags = useFinanceStore((s) => s.tags);
  const counterparties = useFinanceStore((s) => s.counterparties);
  const budgetGroups = useFinanceStore((s) => s.budgetGroups);
  const clearPendingAmount = useFinanceStore((s) => s.clearPendingAmount);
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
  /** The most it carries over; '' for no limit. */
  const [cap, setCap] = useState(budget?.rolloverLimit != null ? String(budget.rolloverLimit) : '');
  const [endDate, setEndDate] = useState(budget ? budgetEnd(budget).date ?? '' : '');
  const [endTime, setEndTime] = useState(budget ? budgetEnd(budget).time ?? '' : '');
  const [accountIds, setAccountIds] = useState<string[]>(budget?.accountIds ?? []);
  const [categoryIds, setCategoryIds] = useState<string[]>(budget?.categoryIds ?? []);
  const [tagIds, setTagIds] = useState<string[]>(budget?.tagIds ?? []);
  const [counterpartyIds, setCounterpartyIds] = useState<string[]>(budget?.counterpartyIds ?? []);
  const [saved, setSaved] = useState(budget ? String(budget.saved) : '');
  const [saving, setSaving] = useState(false);
  const [unsure, setUnsure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  // The initial state a new budget's draft is compared with.
  const [initial] = useState(() => ({
    type: defaultType, groupId: '', amount: '', frequency: 'monthly' as string,
    startDate: `${localToday().slice(0, 7)}-01`, recurring: defaultType === 'expense', rollover: false, cap: '', endDate: '', endTime: '',
    accountIds: [] as string[], categoryIds: [] as string[], tagIds: [] as string[], counterpartyIds: [] as string[], saved: '',
  }));
  const [id] = useState(() => (editing ? budget!.id : newId('bgt', { long: false })));
  // What a try without an answer sent: ✓ sends exactly that again until an answer comes.
  const sent = useRef<Args['createBudget'] | null>(null);
  const sentCycle = useRef<Args['updateBudgetCycle'] | null>(null);
  const locked = unsure;
  const hidden = privacy && !revealed;

  const options = {
    group: [{ id: '', label: t('noGroup') }, ...budgetGroups.filter((g) => g.ledgerId === activeId).map((g) => ({ id: g.id, label: g.name }))],
    cycle: FREQUENCIES.map((f) => ({ id: f as string, label: t(`frequencies.${f}`) })),
    // The accounts of the ledger, and any archived one this budget already names:
    // it stays in the list and in the row's summary.
    accounts: accounts
      .filter((a) => a.ledgerId === activeId && (a.isActive !== false || accountIds.includes(a.id)))
      .map((a) => ({ id: a.id, label: a.name, badge: a.isActive === false ? <Badge variant="outline">{tPicker('archived')}</Badge> : undefined })),
    categories: categories.filter((c) => c.ledgerId === activeId).map((c) => ({ id: c.id, label: pathOf(c.id) ?? c.name })),
    tags: tags.filter((tg) => tg.ledgerId === activeId).map((tg) => ({ id: tg.id, label: tg.name })),
    merchants: counterparties.map((c) => ({ id: c.id, label: c.name })),
  };

  const amt = parseFloat(amount);
  const savedNum = Number.isFinite(parseFloat(saved)) ? parseFloat(saved) : 0;
  const income = type === 'income';
  const recurringNow = editing ? live?.isRecurring === 1 : recurring;
  const rolloverInt = type === 'expense' && rollover ? 1 : 0;
  const recurringInt = income ? 0 : recurring ? 1 : 0;
  const capNum = cap.trim() === '' ? null : parseFloat(cap);
  // A time without a day is none.
  const end = { date: endDate || null, time: (endDate && endTime) || null };
  const storedEnd = live ? budgetEnd(live).date ?? '' : '';
  // A spending budget has the field only when it came with an end, which then counts.
  const showEnd = income || endDate !== '' || storedEnd !== '';

  // What is different from the budget as it is now (the ledger, after a save).
  const patch: Record<string, unknown> = editing && live
    ? { ...budgetEditPatch(live, {
        name: name.trim(), type, groupId: groupId || null, amount: amt || 0,
        isRecurring: recurringInt, rollover: rolloverInt, rolloverLimit: capNum,
        endDate: end.date, endTime: end.time, accountIds, categoryIds, tagIds, counterpartyIds, saved: savedNum,
      }) }
    : {};
  const cycleChanged = editing && !!live && (frequency !== live.frequency || startDate !== live.startDate);
  if (cycleChanged) {
    // The cycle write carries the new amount itself; sending it again in the side
    // patch would read as an amount-only edit and be staged.
    delete patch.frequency;
    delete patch.amount;
  }
  // On a new budget every field is the draft, compared with the defaults it opened with.
  const sameIds = (a: string[], b: string[]) => [...a].sort().join() === [...b].sort().join();
  const creatingDraft = !editing && (
    name !== '' || type !== initial.type || groupId !== initial.groupId || amount !== initial.amount
    || frequency !== initial.frequency || startDate !== initial.startDate || recurring !== initial.recurring
    || rollover !== initial.rollover || cap !== initial.cap || saved !== initial.saved
    || endDate !== initial.endDate || endTime !== initial.endTime || !sameIds(accountIds, initial.accountIds)
    || !sameIds(categoryIds, initial.categoryIds) || !sameIds(tagIds, initial.tagIds)
    || !sameIds(counterpartyIds, initial.counterpartyIds)
  );
  const dirty = editing ? cycleChanged || Object.keys(patch).length > 0 : creatingDraft;

  const incomeNoDimension = income && categoryIds.length === 0 && accountIds.length === 0 && tagIds.length === 0 && counterpartyIds.length === 0;

  useFormWork(onWork, dirty, saving, unsure);

  const nextPeriodText = editing && live && recurringNow ? (() => {
    try {
      const current = periodOf(localToday(), live.frequency as Frequency, live.startDate);
      return periodLabel(nextPeriod(current, live.frequency as Frequency, live.startDate), live.frequency as Frequency, live.startDate, locale);
    } catch { return null; }
  })() : null;

  const stagingPath = editing && live && !cycleChanged && recurringNow
    && Object.keys(patch).length === 1 && patch.amount !== undefined;
  const submitHint = !editing
    ? null
    : cycleChanged
      ? t('hint.cycleImmediate')
      : stagingPath && nextPeriodText
        ? t('hint.amountStaged', { period: nextPeriodText })
        : patch.amount !== undefined
          ? t('hint.saveImmediate')
          : dirty ? t('hint.saveChanges') : null;

  const save = useOnce(async () => {
    setError(null);
    const n = name.trim();
    if (!n) return setError(t('errors.name'));
    if (!(amt > 0)) return setError(t(income ? 'errors.targetGt0' : 'errors.limitGt0'));
    if (rolloverInt && capNum !== null && !Number.isFinite(capNum)) return setError(t('errors.rolloverLimit'));
    // Only one that was just picked: a stored one must not stand in the way of another edit.
    if (showEnd && endDate && endDate < startDate && (endDate !== storedEnd || startDate !== live?.startDate)) {
      return setError(t(income ? 'errors.targetBeforeStart' : 'errors.endBeforeStart', { date: fullDay(startDate, locale) }));
    }
    if (incomeNoDimension) return setError(t('errors.needDimension'));
    setSaving(true);

    if (editing && live) {
      if (cycleChanged) {
        sentCycle.current ??= { id: live.id, patch: { frequency, startDate, amount: amt !== live.amount ? amt : undefined } };
        const res = await trySync('updateBudgetCycle', sentCycle.current);
        const now = useFinanceStore.getState().budgets.find((b) => b.id === live.id);
        const ok = res.ok || (!!now && now.frequency === frequency && now.startDate === startDate && now.amount === (amt !== live.amount ? amt : live.amount));
        if (!ok) {
          setSaving(false);
          setUnsure(!!res.unknown);
          if (!res.unknown) sentCycle.current = null;
          return setError(res.unknown ? t('noAnswer') : errorText(res.ok ? null : res.error));
        }
        sentCycle.current = null;
      }
      const side = { ...patch };
      const staged = !cycleChanged && Object.keys(side).length === 1 && side.amount !== undefined && live.isRecurring === 1 && live.type === 'expense';
      if (Object.keys(side).length > 0) {
        const res = await trySync('updateBudget', { id: live.id, patch: side });
        const after = useFinanceStore.getState().budgets.find((b) => b.id === live.id);
        const ok = res.ok || (!!after && Object.entries(side).every(([k, v]) => k === 'amount'
          ? (after.pendingAmount === v || after.amount === v)
          : JSON.stringify((after as unknown as Record<string, unknown>)[k]) === JSON.stringify(v)));
        if (!ok) {
          setSaving(false);
          setUnsure(!!res.unknown);
          return setError(res.unknown ? t('noAnswer') : errorText(res.ok ? null : res.error));
        }
      }
      setSaving(false);
      if (cycleChanged) {
        toast.success(t('toasts.cycleUpdated'), { description: `${n} · ${t(`frequencies.${frequency as Frequency}`)}` });
      } else if (staged) {
        toast.success(t('toasts.amountStaged'), { description: nextPeriodText ? t('toasts.stagedTakesEffect', { period: nextPeriodText }) : n });
      } else {
        toast.success(t('toasts.updated'), { description: n });
      }
      return onDone();
    }

    if (!sent.current) {
      sent.current = {
        id, ledgerId: activeId, groupId: groupId || null, name: n, type, amount: amt,
        saved: income ? savedNum : 0, frequency, startDate: startDate || localToday(),
        endDate: showEnd ? end.date : null, endTime: showEnd ? end.time : null,
        isRecurring: income ? 0 : recurring ? 1 : 0, rollover: rolloverInt,
        rolloverLimit: rolloverInt ? capNum : null, accountIds, categoryIds,
        tagIds: income ? tagIds : [], counterpartyIds: income ? counterpartyIds : [], warningPct: 80,
      };
    }
    const res = await trySync('createBudget', sent.current);
    setSaving(false);
    const done = res.ok || useFinanceStore.getState().budgets.some((b) => b.id === id);
    if (!done) {
      setUnsure(!!res.unknown);
      if (!res.unknown) sent.current = null;
      return setError(res.unknown ? t('noAnswer') : errorText(res.ok ? null : res.error));
    }
    toast.success(t('toasts.created'), { description: n });
    onDone();
  });

  const endRow = showEnd && (
    <FormDateRow
      id="b-end"
      label={t(income ? 'targetDate' : 'endDate')}
      value={endDate}
      min={startDate || undefined}
      onChange={setEndDate}
      time={{ label: t('endTime'), value: endTime, onChange: setEndTime }}
      clearLabel={t(income ? 'clearTargetDate' : 'clearEndDate')}
      note={<RowNote>{t(!income ? 'endDateHint' : endDate ? 'targetDateHint' : 'targetDateNone')}</RowNote>}
    />
  );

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
            itemClassName={`${FORM_BAR_PILL} capitalize`}
          />
        )}
        onClose={leave}
        onSave={save}
        saving={saving}
        saveLabel={editing ? undefined : t('create')}
      />
      <div className={FORM_BODY} inert={saving || locked}>
        {error && <FormAlert>{error}</FormAlert>}
        <FormCard>
          <FormTextRow id="b-name" icon={Tag} label={t('name')} value={name} data-autofocus onChange={(e) => setName(e.target.value)} placeholder={income ? t('incomePlaceholder') : t('expensePlaceholder')} />
          {hidden ? <HiddenAmount label={income ? t('target') : t('limit')} onShow={() => setRevealed(true)} /> : (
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
              trailing={<span className="text-muted-foreground text-[15px]">{active.base}</span>}
              note={live?.pendingAmount != null && (
                <RowNote tone="warning">
                  <Clock size={11} aria-hidden className="mr-1 inline" />
                  {nextPeriodText && editing
                    ? t('pendingChipWithPeriod', { amount: fmt(live.pendingAmount), period: nextPeriodText })
                    : t('pendingChip', { amount: fmt(live.pendingAmount) })}{' '}
                  <button type="button" onClick={() => clearPendingAmount(live.id)} className="font-medium underline underline-offset-2">
                    {t('clearPending')}
                  </button>
                </RowNote>
              )}
            />
          )}
          <ChoiceRow icon={Grid} label={t('group')} value={groupId} options={options.group} onChange={setGroupId} />
        </FormCard>
        {type === 'expense' ? (
          <FormCard>
            <ChoiceRow icon={Sync} label={t('cycle')} value={frequency} options={options.cycle} onChange={setFrequency} />
            <FormRow icon={Calendar} tone="date" label={t('startDate')} htmlFor="b-start">
              <input id="b-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-full bg-transparent text-base outline-none md:text-[15px]" />
            </FormRow>
            <FormControlRow icon={Sync} label={t('recurring')} control={<Switch aria-label={t('recurring')} checked={recurring} onCheckedChange={setRecurring} />} />
            <FormControlRow icon={Sync} label={t('rollover')} control={<Switch aria-label={t('rollover')} checked={rollover} onCheckedChange={setRollover} />} />
            {rollover && (hidden ? <HiddenAmount label={t('rolloverLimit')} onShow={() => setRevealed(true)} /> : (
              <FormTextRow
                id="b-rollover-limit"
                icon={Banknote}
                tone="amount"
                label={t('rolloverLimit')}
                value={cap}
                inputMode="decimal"
                placeholder={t('rolloverLimitNone')}
                className="tabular-nums"
                onChange={(e) => setCap(cleanAmount(e.target.value))}
                trailing={<span className="text-muted-foreground text-[15px]">{active.base}</span>}
                note={<RowNote>{t(editing && recurringNow ? 'rolloverLimitHintEdit' : 'rolloverLimitHint')}</RowNote>}
              />
            ))}
            {endRow}
          </FormCard>
        ) : (
          <FormCard>
            {hidden ? <HiddenAmount label={t('savedSoFar')} onShow={() => setRevealed(true)} /> : (
              <FormTextRow icon={Banknote} tone="amount" label={t('savedSoFar')} value={saved} inputMode="decimal" placeholder="0" onChange={(e) => setSaved(cleanAmount(e.target.value))} note={<RowNote>{t('savedSoFarHelp')}</RowNote>} />
            )}
            {endRow}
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
        {submitHint && <p className="text-muted-foreground px-4 text-[13px]">{submitHint}</p>}
      </div>
    </>
  );
}
