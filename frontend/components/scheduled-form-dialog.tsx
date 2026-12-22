'use client';

import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ArrowD, ArrowU, Banknote, Calendar, Check, Note, Plus, Sync, Tag, Trash, Wallet } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { FORM_BAR_PILL, FORM_BODY, FormAlert, FormBar, FormSheet } from '@/components/form-sheet';
import { useFormWork, useLeaveGuard, useOnce } from '@/components/use-leave-guard';
import { useErrorText } from '@/components/use-error-text';
import { useMoney } from '@/components/use-money';
import { HiddenAmount } from '@/components/hidden-amount';
import { trySync } from '@/lib/store/hydrate';
import { PillGroup } from '@/components/ui/pill-group';
import { useLedger } from '@/components/ledger-provider';
import { PastDatesNote } from '@/components/past-dates-note';
import { AccountRow, CategoryRow, ChoiceRow } from '@/components/form-pickers';
import { FormCard, FormControlRow, FormRow, FormTextRow } from '@/components/ui/form-row';
import { cleanAmount } from '@/lib/transaction-edit';
import { useLocale } from 'next-intl';
import { useFinanceStore } from '@/lib/store';
import type { ScheduledTemplate } from '@/lib/store';
import { parseInstallmentTotal } from '@/lib/installment';
import { localToday } from '@/lib/local-today';
import { startFieldsFromTemplate, startArgsFromDraft } from '@/lib/scheduled-start';

const TYPES = ['expense', 'income', 'transfer'];
/** The answer said saved, but the ledger doesn't show it: as good as no answer. */
const unexpected = { ok: false as const, error: null, unknown: true };
const freshId = () => `sch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const FREQUENCIES = ['daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'];
// Quarterly and yearly recur on the start date's day, not dayOfMonth (lib/recurrence.ts).
const recursOnStartDay = (frequency: string) => frequency === 'quarterly' || frequency === 'yearly';
const startDayOf = (startDate: string | undefined) => Number((startDate ?? '').slice(8, 10)) || 0;

interface DraftForm {
  id: string;
  name: string;
  description: string;
  amount: string;
  type: string;
  frequency: string;
  dayOfMonth: string;
  weekDay: string;
  accountId: string;
  account: string;
  fromAccountId: string;
  from: string;
  autoPost: boolean;
  color: string;
  category: string;
  startDate: string;
  /** 'HH:mm', or '' for unspecified. start_date holds only the date. */
  startTime: string;
  endDate: string;
  maxExecutions: string;
  installmentTotal: string;
  isRecurring: boolean;
}

interface SplitDraft {
  /** Stable across removals, so a row's inputs never inherit another's value. */
  key: string;
  accountId: string;
  account: string;
  /** Raw input text, parsed only on save: "33." or "" must survive typing.
   *  amount_pct is REAL, so fractional shares are legitimate. */
  pctText: string;
}

const nextSplitKey = (() => {
  let k = 0;
  return () => `sp-${++k}`;
})();

const EMPTY_DRAFT: DraftForm = {
  id: '', name: '', description: '', amount: '', type: 'expense', frequency: 'monthly',
  dayOfMonth: '1', weekDay: '', accountId: '', account: '', fromAccountId: '', from: '', autoPost: false, color: '#c96442',
  category: '', startDate: '', startTime: '', endDate: '', maxExecutions: '', installmentTotal: '', isRecurring: true,
};
// A new item starts today, read when the form opens (not when the page module
// loaded). The time is left unset: it is optional metadata, not a posting time.
const newDraft = (): DraftForm => ({ ...EMPTY_DRAFT, startDate: localToday() });

function templateToDraft(t: ScheduledTemplate): DraftForm {
  const start = startFieldsFromTemplate(t);
  return {
    id: t.id,
    name: t.name,
    description: t.description ?? '',
    amount: t.amount == null ? '' : String(t.amount),
    type: t.type,
    frequency: t.frequency,
    dayOfMonth: String(t.dayOfMonth || 1),
    weekDay: t.weekDay != null ? String(t.weekDay) : '',
    accountId: t.accountId ?? '',
    account: t.account ?? '',
    fromAccountId: t.fromAccountId ?? '',
    from: t.from ?? '',
    autoPost: !!t.autoPost,
    color: t.color ?? '#c96442',
    category: t.category ?? '',
    startDate: start.startDate || localToday(),
    startTime: start.startTime,
    endDate: t.endDate ?? '',
    maxExecutions: t.maxExecutions != null ? String(t.maxExecutions) : '',
    installmentTotal: t.installmentTotal != null ? String(t.installmentTotal) : '',
    isRecurring: t.frequency !== 'once',
  };
}

interface ScheduledFormValue {
  openCreate: () => void;
  openEdit: (t: ScheduledTemplate) => void;
}

const ScheduledFormContext = createContext<ScheduledFormValue | null>(null);

/** Open the form for a new scheduled item, or for one to edit. */
export function useScheduledForm(): ScheduledFormValue {
  const ctx = useContext(ScheduledFormContext);
  if (!ctx) throw new Error('useScheduledForm must be used within ScheduledFormProvider');
  return ctx;
}

/** The one create and edit form of the Scheduled pages, as a dialog over them. */
export function ScheduledFormProvider({ children }: { children: ReactNode }) {
  const t = useTranslations('scheduled');
  const locale = useLocale();
  // The app's language, not English: Sunday first, as Date's day 0.
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(new Date(2020, 10, 1 + i)));
  const { activeId } = useLedger();
  const { privacy } = useMoney();
  const errorText = useErrorText();
  const allScheduled = useFinanceStore((s) => s.scheduled);
  const accounts = useFinanceStore((s) => s.accounts);
  const scheduled = allScheduled.filter((item) => (item.ledgerId ?? 'personal') === activeId);

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DraftForm>(EMPTY_DRAFT);
  const [isNew, setIsNew] = useState(true);
  const [saving, setSaving] = useState(false);
  const [unsure, setUnsure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [opening, setOpening] = useState<DraftForm>(EMPTY_DRAFT);
  const { leave, prompt: leavePrompt, onWork } = useLeaveGuard({ open, onLeave: () => setOpen(false) });
  // Split edits are staged here and reconciled on Save, so Cancel really cancels.
  const [splitDraft, setSplitDraft] = useState<SplitDraft[]>([]);
  const [openingSplits, setOpeningSplits] = useState<{ accountId: string; pct: number }[]>([]);
  const [newSplitAccount, setNewSplitAccount] = useState('');
  const [newSplitPct, setNewSplitPct] = useState('');
  // One id for a new item however many times ✓ is pressed, so a retry never adds twice.
  // A new one for each item: sent again, the same id finishes the first try instead
  // of adding a second.
  const [newId, setNewId] = useState(freshId);
  // What a try without an answer sent: ✓ sends exactly that again until an answer comes.
  const sent = useRef<Record<string, unknown> | null>(null);
  const locked = unsure;

  // Native currency of the amount — a template's amount is in its account's
  // currency, or a transfer's FROM account currency (what posting moves).
  const amountAccountId = draft.type === 'transfer' ? draft.fromAccountId : draft.accountId;
  const draftCurrency = accounts.find((a) => a.id === amountAccountId)?.currency ?? '';
  const editedTemplate = !isNew ? scheduled.find((s) => s.id === draft.id) : undefined;
  const pctOf = (text: string) => {
    const n = Number(text);
    return Number.isFinite(n) ? n : 0;
  };
  const splitsOf = (rows: SplitDraft[]) => JSON.stringify(rows.map((r) => [r.accountId, pctOf(r.pctText)]));

  const openCreate = () => {
    setIsNew(true);
    setNewId(freshId());
    const d = newDraft();
    setDraft(d);
    setOpening(d);
    setSplitDraft([]);
    setOpeningSplits([]);
    setNewSplitAccount('');
    setNewSplitPct('');
    setError(null);
    setUnsure(false);
    setRevealed(false);
    sent.current = null;
    setOpen(true);
  };

  const openEdit = (tpl: ScheduledTemplate) => {
    setIsNew(false);
    const d = templateToDraft(tpl);
    setOpening(d);
    setDraft(d);
    const base = (tpl.splits ?? []).map((sp) => ({ accountId: sp.accountId, pct: sp.pct }));
    setOpeningSplits(base);
    setSplitDraft(base.map((sp) => ({ key: nextSplitKey(), accountId: sp.accountId, account: accounts.find((a) => a.id === sp.accountId)?.name ?? '', pctText: String(sp.pct) })));
    setNewSplitAccount('');
    setNewSplitPct('');
    setError(null);
    setUnsure(false);
    setRevealed(false);
    sent.current = null;
    setOpen(true);
  };

  /** A save that did not go through. A refusal is always said as one. Without an
   *  answer it is looked for in the ledger: only if nothing that was sent is there
   *  is it shown as unsaved. */
  const failed = (res: { ok: false; error: unknown; unknown?: boolean }, sentArgs: Record<string, unknown> | null) => {
    if (res.unknown && sentArgs && landed(sentArgs)) return setOpen(false);
    setUnsure(!!res.unknown);
    if (!res.unknown) sent.current = null;
    return setError(res.unknown ? t('noAnswer') : errorText(res.error));
  };

  /** Whether every value that was sent is in the ledger now. */
  const landed = (args: Record<string, unknown>): boolean => {
    const rows = useFinanceStore.getState().scheduled;
    const same = (row: Record<string, unknown> | undefined) => !!row && Object.entries(args).every(([k, v]) => k === 'id' || k === 'ledgerId' || JSON.stringify(row[k]) === JSON.stringify(v));
    if (args.patch) return same(rows.find((x) => x.id === args.id) as unknown as Record<string, unknown> | undefined);
    return rows.some((x) => same(x as unknown as Record<string, unknown>));
  };

  const submit = useOnce(async () => {
    setError(null);
    const name = draft.name.trim();
    const wrong: string[] = [];
    if (!name) wrong.push(t('errors.nameRequired'));
    const amount = draft.amount.trim() === '' ? null : Number(draft.amount);
    if (amount !== null && !Number.isFinite(amount)) wrong.push(t('errors.amountInvalid'));
    const type = draft.type;
    const frequency = draft.isRecurring ? draft.frequency : 'once';
    const recurringDay = draft.isRecurring && !recursOnStartDay(frequency) && !(frequency === 'weekly' || frequency === 'biweekly');
    if (recurringDay) {
      const day = Number(draft.dayOfMonth);
      if (!/^\d+$/.test(draft.dayOfMonth) || day < 1 || day > 31) wrong.push(t('errors.dayOfMonth'));
    }
    if (draft.isRecurring && draft.maxExecutions !== '') {
      const n = Number(draft.maxExecutions);
      if (!/^\d+$/.test(draft.maxExecutions) || n < 1) wrong.push(t('errors.repeat'));
    }
    let installmentTotal: number | null;
    try {
      installmentTotal = parseInstallmentTotal(draft.installmentTotal);
    } catch (err) {
      void err; wrong.push(t('errors.invalidInstallment'));
      installmentTotal = null;
    }
    if (isNew) {
      if (!draft.accountId) wrong.push(t('errors.accountRequired'));
      if (type === 'transfer' && !draft.fromAccountId) wrong.push(t('errors.fromAccountRequired'));
    }
    if (wrong.length > 0) return setError([...new Set(wrong)].join(' '));
    const weekDay = draft.weekDay !== '' ? Number(draft.weekDay) : undefined;
    // Quarterly and yearly store their start's day, so the column says what the
    // engine does; their day-of-month input is hidden and would send a stale 1.
    const dayOfMonth = (recursOnStartDay(frequency) ? startDayOf(draft.startDate) : Number(draft.dayOfMonth)) || 1;
    const category = draft.category || null;
    const { startDate, startTime } = startArgsFromDraft(draft);
    const endDate = draft.endDate || null;
    const maxExecutions = draft.maxExecutions ? Number(draft.maxExecutions) : null;
    const description = draft.description.trim() || null;

    setSaving(true);
    if (isNew) {
      const acctName = accounts.find((a) => a.id === draft.accountId)?.name ?? '';
      const fromName = accounts.find((a) => a.id === draft.fromAccountId)?.name;
      sent.current ??= {
        id: newId, ledgerId: activeId, name, description, type, amount, frequency, dayOfMonth, weekDay: weekDay ?? null,
        accountId: draft.accountId, fromAccountId: type === 'transfer' ? draft.fromAccountId : null,
        autoPost: !!draft.autoPost, color: draft.color, category, startDate, startTime, endDate, maxExecutions,
        installmentTotal,
      };
      const res = await trySync('createScheduled', sent.current);
      setSaving(false);
      if (!res.ok) return failed(res, sent.current);
      if (!useFinanceStore.getState().scheduled.some((x) => x.id === newId)) return failed(unexpected, sent.current);
      void acctName; void fromName;
      toast.success(t('toasts.added'), { description: name });
      return setOpen(false);
    }

    // Replace the staged splits with what the editor shows: remove from the end,
    // then add in order, each awaited. Applied steps drop out of `changed`, so a
    // retry after a failure only does what is left.
    const baseline = editedTemplate?.splits ?? [];
    const changed = splitsOf(splitDraft.map((r) => ({ ...r, pctText: String(pctOf(r.pctText)) }))) !== splitsOf(baseline.map((sp) => ({ key: '', accountId: sp.accountId, account: '', pctText: String(sp.pct) })));
    if (draft.type === 'income' && changed) {
      for (let i = baseline.length - 1; i >= 0; i--) {
        const res = await trySync('removeScheduledSplit', { templateId: draft.id, index: i });
        if (!res.ok) { setSaving(false); setUnsure(!!res.unknown); return setError(res.unknown ? t('noAnswer') : errorText(res.error)); }
      }
      for (const row of splitDraft) {
        const res = await trySync('addScheduledSplit', { templateId: draft.id, accountId: row.accountId, pct: pctOf(row.pctText) });
        if (!res.ok) { setSaving(false); setUnsure(!!res.unknown); return setError(res.unknown ? t('noAnswer') : errorText(res.error)); }
      }
    }
    const patch = {
      name, description, amount, frequency, dayOfMonth, weekDay, accountId: draft.accountId,
      ...(draft.type === 'transfer' ? { fromAccountId: draft.fromAccountId || null } : {}),
      autoPost: draft.autoPost ? 1 : 0, color: draft.color, category, startDate, startTime, endDate, maxExecutions, installmentTotal,
    };
    sent.current ??= { id: draft.id, patch };
    const res = await trySync('updateScheduled', sent.current);
    setSaving(false);
    if (!res.ok) return failed(res, sent.current);
    const now = useFinanceStore.getState().scheduled.find((x) => x.id === draft.id);
    if (!now || !Object.entries(patch).every(([k, v]) => JSON.stringify((now as unknown as Record<string, unknown>)[k]) === JSON.stringify(v))) {
      return failed(unexpected, sent.current);
    }
    toast.success(t('toasts.updated'), { description: name });
    setOpen(false);
  });

  const ledgerAccounts = accounts.filter((a) => a.ledgerId === activeId && a.isActive !== false);

  // Everything typed, compared with what the form opened with.
  const dirty = open && (JSON.stringify(draft) !== JSON.stringify(opening) || splitsOf(splitDraft) !== splitsOf(openingSplits.map((sp) => ({ key: '', accountId: sp.accountId, account: '', pctText: String(sp.pct) }))));
  useFormWork(onWork, dirty, saving, unsure);

  const [value] = useState<ScheduledFormValue>(() => ({ openCreate, openEdit }));

  return (
    <ScheduledFormContext.Provider value={value}>
      {children}
      <FormSheet open={open} onLeave={leave} title={isNew ? t('form.newTitle') : t('form.editTitle')}>
        <FormBar
          title={isNew ? t('form.newTitle') : t('form.editTitle')}
          center={(
            <PillGroup
              aria-label={t('form.typeAria')}
              items={TYPES.map((tv) => ({ id: tv, label: t(`form.types.${tv}`) }))}
              value={draft.type}
              disabled={!isNew}
              onChange={(tv) => { if (isNew) setDraft({ ...draft, type: tv }); }}
              className="p-0.5"
              itemClassName={`${FORM_BAR_PILL} capitalize`}
            />
          )}
          onClose={leave}
          onSave={submit}
          saving={saving}
          saveLabel={isNew ? t('form.addButton') : undefined}
        />
        {leavePrompt}
        <div className={FORM_BODY} inert={saving || locked}>
          {error && <FormAlert>{error}</FormAlert>}
          <FormCard>
            <FormTextRow
              id="sch-name"
              icon={Tag}
              label={t('form.name')}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder={t('form.namePlaceholder')}
              data-autofocus
            />
            <FormTextRow
              id="sch-description"
              icon={Note}
              label={t('form.description')}
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              placeholder={t('form.descriptionPlaceholder')}
            />
            {privacy && !revealed ? <HiddenAmount label={t('form.amount')} onShow={() => setRevealed(true)} /> : (
              <FormTextRow
                id="sch-amount"
                icon={Banknote}
                tone="amount"
                label={t('form.amount')}
                value={draft.amount}
                inputMode="decimal"
                placeholder="0"
                className="tabular-nums"
                onChange={(e) => setDraft({ ...draft, amount: cleanAmount(e.target.value) })}
                trailing={draftCurrency ? <span className="text-muted-foreground text-[15px]">{draftCurrency}</span> : undefined}
              />
            )}
            {draft.type === 'transfer' ? (
              <>
                <AccountRow
                  label={t('form.fromAccount')}
                  icon={ArrowU}
                  ledgerId={activeId}
                  value={draft.fromAccountId}
                  onChange={(id) => setDraft({ ...draft, fromAccountId: id, from: accounts.find((a) => a.id === id)?.name ?? '' })}
                />
                <AccountRow
                  label={t('form.toAccount')}
                  icon={ArrowD}
                  ledgerId={activeId}
                  value={draft.accountId}
                  onChange={(id) => setDraft({ ...draft, accountId: id, account: accounts.find((a) => a.id === id)?.name ?? '' })}
                />
              </>
            ) : (
              <AccountRow
                ledgerId={activeId}
                value={draft.accountId}
                onChange={(id) => setDraft({ ...draft, accountId: id, account: accounts.find((a) => a.id === id)?.name ?? '' })}
              />
            )}
            <CategoryRow
              ledgerId={activeId}
              income={draft.type === 'income'}
              value={draft.category || null}
              onChange={(id) => setDraft({ ...draft, category: id ?? '' })}
              allowNone
            />
          </FormCard>

          <FormCard>
            <FormRow icon={Calendar} tone="date" label={t('form.date')} htmlFor="sch-date">
              <div className="flex flex-wrap gap-x-4">
                <input id="sch-date" type="date" value={draft.startDate} onChange={(e) => setDraft({ ...draft, startDate: e.target.value })} className="bg-transparent text-base outline-none md:text-[15px]" />
                <input aria-label={t('form.time')} type="time" value={draft.startTime} onChange={(e) => setDraft({ ...draft, startTime: e.target.value })} className="bg-transparent text-base outline-none md:text-[15px]" />
              </div>
            </FormRow>
            <FormControlRow
              icon={Sync}
              label={t('form.recurring')}
              control={<Switch aria-label={t('form.recurring')} checked={draft.isRecurring} onCheckedChange={(v) => setDraft({ ...draft, isRecurring: v })} />}
            />
            {draft.isRecurring && (
              <>
                <ChoiceRow
                  icon={Sync}
                  label={t('form.frequency')}
                  value={draft.frequency}
                  options={FREQUENCIES.map((f) => ({ id: f, label: t(`form.frequencies.${f}`) }))}
                  onChange={(v) => setDraft({ ...draft, frequency: v })}
                />
                {(draft.frequency === 'weekly' || draft.frequency === 'biweekly') ? (
                  <ChoiceRow
                    icon={Calendar}
                    tone="date"
                    label={t('form.dayOfWeek')}
                    value={draft.weekDay}
                    placeholder={t('form.selectPlaceholder')}
                    options={weekdays.map((name, i) => ({ id: String(i), label: name }))}
                    onChange={(v) => setDraft({ ...draft, weekDay: v })}
                  />
                ) : (draft.frequency === 'quarterly' || draft.frequency === 'yearly') ? null : (
                  // Quarterly and yearly recur on the start date's day (lib/recurrence.ts).
                  <FormTextRow
                    id="sch-day"
                    icon={Calendar}
                    tone="date"
                    label={t('form.dayOfMonth')}
                    value={draft.dayOfMonth}
                    type="number"
                    min={1}
                    max={31}
                    inputMode="numeric"
                    onChange={(e) => setDraft({ ...draft, dayOfMonth: e.target.value.replace(/[^0-9]/g, '') })}
                  />
                )}
                <FormTextRow
                  id="sch-repeat"
                  icon={Sync}
                  label={t('form.repeat')}
                  value={draft.maxExecutions}
                  type="number"
                  min={1}
                  inputMode="numeric"
                  placeholder={t('form.repeatPlaceholder')}
                  onChange={(e) => setDraft({ ...draft, maxExecutions: e.target.value.replace(/[^0-9]/g, '') })}
                />
                <FormRow icon={Calendar} tone="date" label={t('form.untilDate')} htmlFor="sch-until">
                  <input id="sch-until" type="datetime-local" value={draft.endDate} onChange={(e) => setDraft({ ...draft, endDate: e.target.value })} className="w-full bg-transparent text-base outline-none md:text-[15px]" />
                </FormRow>
                <FormTextRow
                  id="sch-installment"
                  icon={Sync}
                  label={t('form.installmentPlan')}
                  value={draft.installmentTotal}
                  type="number"
                  min={1}
                  inputMode="numeric"
                  placeholder={t('form.installmentPlaceholder')}
                  onChange={(e) => setDraft({ ...draft, installmentTotal: e.target.value.replace(/[^0-9]/g, '') })}
                  note={<span className="text-muted-foreground text-xs">{t('form.installmentHint')}</span>}
                />
              </>
            )}
            {draft.type !== 'transfer' && (
              <FormControlRow
                icon={Check}
                label={t('form.autoPost')}
                control={<Switch aria-label={t('form.autoPost')} checked={draft.autoPost} onCheckedChange={(v) => setDraft({ ...draft, autoPost: v })} />}
              />
            )}
            <FormRow icon={Tag} tone="tags" label={t('form.color')} htmlFor="rt-color">
              <input id="rt-color" type="color" value={draft.color} onChange={(e) => setDraft({ ...draft, color: e.target.value })} className="border-border size-9 cursor-pointer rounded-md border bg-transparent" />
            </FormRow>
            <PastDatesNote
              startDate={draft.startDate} recurring={draft.isRecurring} isNew={isNew} autoPost={draft.autoPost}
              generates={draft.amount.trim() !== '' && !(draft.type === 'income' && splitDraft.length > 0)}
            />
          </FormCard>

          {!isNew && draft.type === 'income' && (
            <section>
              <h3 className="text-muted-foreground mb-2 px-4 text-[13px] font-semibold">{t('form.splits')}</h3>
              <FormCard>
                {splitDraft.map((sp) => (
                  <div key={sp.key} className="flex min-h-12 items-center gap-2 py-1 pr-2 pl-4">
                    <span className="min-w-0 flex-1 truncate text-[15px]">{accounts.find((a) => a.id === sp.accountId)?.name ?? sp.accountId}</span>
                    <Input
                      type="number" inputMode="decimal" min={0} max={100} value={sp.pctText}
                      aria-label={t('form.splitPctAria', { account: accounts.find((a) => a.id === sp.accountId)?.name ?? sp.accountId })}
                      className="h-8 w-20 text-right text-[13px]"
                      onChange={(e) => {
                        const pctText = e.target.value;
                        setSplitDraft((rows) => rows.map((r) => (r.key === sp.key ? { ...r, pctText } : r)));
                      }}
                    />
                    <Button
                      variant="ghost" size="icon" className="text-muted-foreground size-8"
                      aria-label={t('form.splitRemoveAria', { account: accounts.find((a) => a.id === sp.accountId)?.name ?? sp.accountId })}
                      onClick={() => setSplitDraft((rows) => rows.filter((r) => r.key !== sp.key))}
                    >
                      <Trash size={14} />
                    </Button>
                  </div>
                ))}
                <div className="flex min-h-12 items-center gap-2 py-1 pr-2 pl-4">
                  <div className="min-w-0 flex-1">
                    <ChoiceRow
                      icon={Wallet}
                      tone="account"
                      label={t('form.splitAccount')}
                      value={newSplitAccount}
                      options={ledgerAccounts.map((a) => ({ id: a.id, label: a.name }))}
                      onChange={setNewSplitAccount}
                      stacked
                    />
                  </div>
                  <Input
                    type="number" inputMode="decimal" min={0} max={100} value={newSplitPct}
                    onChange={(e) => setNewSplitPct(e.target.value)} placeholder="%"
                    aria-label={t('form.splitPct')} className="h-8 w-20 text-right text-[13px]"
                  />
                  <Button
                    variant="outline" size="icon" className="size-8" aria-label={t('form.splitAdd')}
                    disabled={!newSplitAccount}
                    onClick={() => {
                      const acct = accounts.find((a) => a.id === newSplitAccount);
                      if (!acct) return;
                      setSplitDraft((rows) => [
                        ...rows,
                        { key: nextSplitKey(), accountId: acct.id, account: acct.name, pctText: newSplitPct },
                      ]);
                      setNewSplitAccount('');
                      setNewSplitPct('');
                    }}
                  >
                    <Plus size={14} />
                  </Button>
                </div>
                <p className="text-muted-foreground px-4 py-2 text-xs">{t('form.splitsHint')}</p>
              </FormCard>
            </section>
          )}
        </div>
      </FormSheet>
    </ScheduledFormContext.Provider>
  );
}
