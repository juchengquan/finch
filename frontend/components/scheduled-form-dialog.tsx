'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Plus, Trash } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label, labelClassName } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { FORM_BAR_PILL, FORM_BODY, FormBar, FormSheet } from '@/components/form-sheet';
import { FormCard } from '@/components/ui/form-row';
import { useFormWork, useLeaveGuard } from '@/components/use-leave-guard';
import { PillGroup } from '@/components/ui/pill-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useLedger } from '@/components/ledger-provider';
import { PastDatesNote } from '@/components/past-dates-note';
import { useFinanceStore } from '@/lib/store';
import type { ScheduledTemplate } from '@/lib/store';
import { parseInstallmentTotal } from '@/lib/installment';
import { categoryPath } from '@/lib/db/domain/categories/queries';
import { localToday } from '@/lib/local-today';
import { startFieldsFromTemplate, startArgsFromDraft } from '@/lib/scheduled-start';

const WEEKDAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TYPES = ['expense', 'income', 'transfer'];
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
  const { activeId } = useLedger();
  const allScheduled = useFinanceStore((s) => s.scheduled);
  const accounts = useFinanceStore((s) => s.accounts);
  const scheduled = allScheduled.filter((item) => (item.ledgerId ?? 'personal') === activeId);
  const categories = useFinanceStore((s) => s.categories);
  const createScheduled = useFinanceStore((s) => s.createScheduled);
  const updateScheduled = useFinanceStore((s) => s.updateScheduled);
  const addScheduledSplit = useFinanceStore((s) => s.addScheduledSplit);
  const removeScheduledSplit = useFinanceStore((s) => s.removeScheduledSplit);

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DraftForm>(EMPTY_DRAFT);
  const [isNew, setIsNew] = useState(true);
  const [saving, setSaving] = useState(false);
  const [opening, setOpening] = useState<DraftForm | null>(null);
  const { leave, prompt: leavePrompt, onWork } = useLeaveGuard({ open, onLeave: () => setOpen(false) });
  // Split edits are staged here and reconciled on Save, so Cancel really cancels.
  const [splitDraft, setSplitDraft] = useState<SplitDraft[]>([]);
  const [newSplitAccount, setNewSplitAccount] = useState('');
  const [newSplitPct, setNewSplitPct] = useState('');
  // Native currency of the amount — a template's amount is in its account's
  // currency, or a transfer's FROM account currency (what posting moves).
  const amountAccountId = draft.type === 'transfer' ? draft.fromAccountId : draft.accountId;
  const draftCurrency = accounts.find((a) => a.id === amountAccountId)?.currency ?? '';
  // The saved template behind an edit draft: its splits are the baseline the
  // staged rows are reconciled against on Save.
  const editedTemplate = !isNew ? scheduled.find((s) => s.id === draft.id) : undefined;

  const openCreate = () => { setIsNew(true); const d = newDraft(); setDraft(d); setOpening(d); setOpen(true); };

  const openEdit = (t: ScheduledTemplate) => {
    setIsNew(false);
    const d = templateToDraft(t); setOpening(d); setDraft(d);
    setSplitDraft(
      (t.splits ?? []).map((sp) => ({ key: nextSplitKey(), accountId: sp.accountId, account: sp.account, pctText: String(sp.pct) })),
    );
    setNewSplitAccount('');
    setNewSplitPct('');
    setOpen(true);
  };

  const submit = async () => {
    if (saving) return;
    const name = draft.name.trim();
    if (!name) return void toast.error(t('errors.nameRequired'));
    const amount = draft.amount.trim() === '' ? null : Number(draft.amount);
    const weekDay = draft.weekDay !== '' ? Number(draft.weekDay) : undefined;
    const type = draft.type;
    const frequency = draft.isRecurring ? draft.frequency : 'once';
    // Quarterly and yearly store their start's day, so the column says what the
    // engine does; their day-of-month input is hidden and would send a stale 1.
    const dayOfMonth = (recursOnStartDay(frequency) ? startDayOf(draft.startDate) : Number(draft.dayOfMonth)) || 1;
    const category = draft.category || null;
    // start_date is a date; the time the user picked goes to start_time.
    const { startDate, startTime } = startArgsFromDraft(draft);
    const endDate = draft.endDate || null;
    const maxExecutions = draft.maxExecutions ? Number(draft.maxExecutions) : null;
    let installmentTotal: number | null;
    try {
      installmentTotal = parseInstallmentTotal(draft.installmentTotal);
    } catch (err) {
      return void toast.error(err instanceof Error ? err.message : t('errors.invalidInstallment'));
    }
    const description = draft.description.trim() || null;
    if (isNew) {
      if (!draft.accountId) return void toast.error(t('errors.accountRequired'));
      if (type === 'transfer' && !draft.fromAccountId) return void toast.error(t('errors.fromAccountRequired'));
      const acctName = accounts.find((a) => a.id === draft.accountId)?.name ?? '';
      const fromName = accounts.find((a) => a.id === draft.fromAccountId)?.name;
      createScheduled({
        name,
        description,
        type,
        amount,
        frequency,
        dayOfMonth,
        weekDay,
        accountId: draft.accountId,
        account: acctName,
        fromAccountId: type === 'transfer' ? draft.fromAccountId : undefined,
        from: type === 'transfer' ? fromName : undefined,
        autoPost: draft.autoPost,
        color: draft.color,
        category,
        startDate,
        startTime,
        endDate,
        maxExecutions,
        installmentTotal,
        ledgerId: activeId,
      });
      toast.success(t('toasts.added'), { description: name });
    } else {
      setSaving(true);
      try {
        // Reconcile the staged split rows with what is saved. Replace the list
        // (remove from the end, then add in order) so the final order is exactly
        // what the editor showed; each call is awaited so the server's projected
        // state settles between them instead of racing. A refusal stops the
        // reconciliation and keeps the dialog open (the sync error already said
        // why); the server's state is reloaded either way.
        const baseline = editedTemplate?.splits ?? [];
        const pctOf = (text: string) => {
          const n = Number(text);
          return Number.isFinite(n) ? n : 0;
        };
        const changed = baseline.length !== splitDraft.length
          || splitDraft.some((r, i) => r.accountId !== baseline[i]?.accountId || pctOf(r.pctText) !== baseline[i]?.pct);
        if (draft.type === 'income' && changed) {
          for (let i = baseline.length - 1; i >= 0; i--) {
            if (!(await removeScheduledSplit(draft.id, i)).ok) return;
          }
          for (const row of splitDraft) {
            if (!(await addScheduledSplit(draft.id, row.accountId, row.account, pctOf(row.pctText))).ok) return;
          }
        }
        updateScheduled(draft.id, {
          name,
          description,
          amount,
          frequency,
          dayOfMonth,
          weekDay,
          accountId: draft.accountId,
          ...(draft.type === 'transfer' ? { fromAccountId: draft.fromAccountId || null } : {}),
          autoPost: draft.autoPost ? 1 : 0,
          color: draft.color,
          category,
          startDate,
          startTime,
          endDate,
          maxExecutions,
          installmentTotal,
        });
        toast.success(t('toasts.updated'), { description: name });
        setOpen(false);
      } finally {
        setSaving(false);
      }
      return;
    }
    setOpen(false);
  };

  const ledgerAccounts = accounts.filter((a) => a.ledgerId === activeId && a.isActive !== false);
  const ledgerAccountItems = Object.fromEntries(ledgerAccounts.map((a) => [a.id, a.name]));
  const scheduleCategoryOptions = (() => {
    // Labels render as the full Parent › Child › Leaf path, so picks are
    // unambiguous at any depth.
    const filtered = categories.filter((c) => c.type === 'expense' || c.type === 'income');
    const byId = new Map(filtered.map((c) => [c.id, c]));
    return filtered
      .map((c) => ({ id: c.id, label: categoryPath(c, byId) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  })();
  const scheduleCategoryItems = Object.fromEntries(scheduleCategoryOptions.map((o) => [o.id, o.label]));

  // The first render's pair for good: they only call setters, and what reads them (the
  // whole list) must not be drawn again for every key typed in the form.
  const dirty = open && (isNew ? draft.name !== '' || draft.amount !== '' || splitDraft.length > 0 : !!opening && (JSON.stringify(draft) !== JSON.stringify(opening) || splitDraft.length !== (editedTemplate?.splits?.length ?? 0)));
  useFormWork(onWork, dirty, saving);

  const [value] = useState<ScheduledFormValue>(() => ({ openCreate, openEdit }));

  return (
    <ScheduledFormContext.Provider value={value}>
      {children}
      <FormSheet open={open} onLeave={leave} title={isNew ? t('form.newTitle') : t('form.editTitle')}>
        <FormBar
          title={isNew ? t('form.newTitle') : t('form.editTitle')}
          center={(
            <PillGroup
              aria-label={t('form.types.expense')}
              items={TYPES.map((tv) => ({ id: tv, label: t(`form.types.${tv}`) }))}
              value={draft.type}
              disabled={!isNew}
              onChange={(tv) => { if (isNew) setDraft({ ...draft, type: tv }); }}
              className="p-0.5"
              itemClassName={FORM_BAR_PILL}
            />
          )}
          onClose={leave}
          onSave={submit}
          saving={saving}
          saveLabel={isNew ? t('form.addButton') : undefined}
        />
        {leavePrompt}
        <div className={FORM_BODY}>
            <FormCard>
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="sch-name">{t('form.name')}</Label>
              <Input id="sch-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder={t('form.namePlaceholder')} data-autofocus />
            </Field>
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="sch-description">{t('form.description')} <span className="text-muted-foreground font-normal">{t('form.descriptionOptional')}</span></Label>
              <Input id="sch-description" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder={t('form.descriptionPlaceholder')} />
            </Field>
            <Field className="flex flex-col gap-1.5">
              <Label htmlFor="sch-amount">{t('form.amount')}{draftCurrency ? <span className="text-muted-foreground font-normal">{t('form.amountSuffix', { currency: draftCurrency })}</span> : null}</Label>
              <Input id="sch-amount" type="number" inputMode="decimal" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} placeholder="0.00" />
            </Field>
            {draft.type === 'transfer' ? (
              <>
                <Field className="flex flex-col gap-1.5">
                  <Label>{t('form.toAccount')}</Label>
                  <Select
                    value={draft.accountId}
                    onValueChange={(v) => setDraft({ ...draft, accountId: v })}
                    items={ledgerAccountItems}
                  >
                    <SelectTrigger aria-label={t('form.toAccount')} className="w-full"><SelectValue placeholder={t('form.selectAccount')} /></SelectTrigger>
                    <SelectContent>
                      {ledgerAccounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
                <Field className="flex flex-col gap-1.5">
                  <Label>{t('form.fromAccount')}</Label>
                  <Select
                    value={draft.fromAccountId}
                    onValueChange={(v) => setDraft({ ...draft, fromAccountId: v })}
                    items={ledgerAccountItems}
                  >
                    <SelectTrigger aria-label={t('form.fromAccount')} className="w-full"><SelectValue placeholder={t('form.selectAccount')} /></SelectTrigger>
                    <SelectContent>
                      {ledgerAccounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
              </>
            ) : (
              <Field className="flex flex-col gap-1.5">
                <Label>{t('form.account')}</Label>
                <Select
                  value={draft.accountId}
                  onValueChange={(v) => setDraft({ ...draft, accountId: v })}
                  items={ledgerAccountItems}
                >
                  <SelectTrigger aria-label={t('form.account')} className="w-full"><SelectValue placeholder={t('form.selectAccount')} /></SelectTrigger>
                  <SelectContent>
                    {ledgerAccounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
            )}
            <Field className="flex flex-col gap-1.5">
              <Label>{t('form.category')}</Label>
              <Select
                value={draft.category}
                onValueChange={(v) => setDraft({ ...draft, category: v })}
                items={scheduleCategoryItems}
              >
                <SelectTrigger aria-label={t('form.category')} className="w-full"><SelectValue placeholder={t('form.categoryNone')} /></SelectTrigger>
                <SelectContent>
                  {scheduleCategoryOptions.map((o) => (
                    <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {!isNew && draft.type === 'income' && (
              <div className="flex flex-col gap-1.5">
                <label data-slot="label" className={labelClassName}>{t('form.splits')}</label>
                {splitDraft.map((sp) => (
                  <div key={sp.key} className="grid grid-cols-[1fr_76px_32px] items-center gap-2">
                    <span className="truncate text-[13px]">{sp.account || sp.accountId}</span>
                    <Input
                      type="number" inputMode="decimal" min={0} max={100} value={sp.pctText}
                      aria-label={t('form.splitPctAria', { account: sp.account })}
                      className="h-8 text-right text-[13px]"
                      onChange={(e) => {
                        const pctText = e.target.value;
                        setSplitDraft((rows) => rows.map((r) => (r.key === sp.key ? { ...r, pctText } : r)));
                      }}
                    />
                    <Button
                      variant="ghost" size="icon" className="text-muted-foreground size-8"
                      aria-label={t('form.splitRemoveAria', { account: sp.account })}
                      onClick={() => setSplitDraft((rows) => rows.filter((r) => r.key !== sp.key))}
                    >
                      <Trash size={14} />
                    </Button>
                  </div>
                ))}
                <div className="grid grid-cols-[1fr_76px_32px] items-center gap-2">
                  <Select value={newSplitAccount} onValueChange={setNewSplitAccount} items={ledgerAccountItems}>
                    <SelectTrigger className="h-8 w-full" aria-label={t('form.splitAccount')}>
                      <SelectValue placeholder={t('form.selectAccount')} />
                    </SelectTrigger>
                    <SelectContent>
                      {ledgerAccounts.map((a) => (
                        <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    type="number" inputMode="decimal" min={0} max={100} value={newSplitPct}
                    onChange={(e) => setNewSplitPct(e.target.value)} placeholder="%"
                    aria-label={t('form.splitPct')} className="h-8 text-right text-[13px]"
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
                <p className="text-muted-foreground text-xs">{t('form.splitsHint')}</p>
              </div>
            )}
            </FormCard>
            <FormCard>
            <div className="grid grid-cols-[1fr_110px] gap-3">
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="sch-date">{t('form.date')}</Label>
                <Input id="sch-date" type="date" value={draft.startDate} onChange={(e) => setDraft({ ...draft, startDate: e.target.value })} />
              </Field>
              <Field className="flex flex-col gap-1.5">
                <Label htmlFor="sch-time">{t('form.time')}</Label>
                <Input id="sch-time" type="time" value={draft.startTime} onChange={(e) => setDraft({ ...draft, startTime: e.target.value })} />
              </Field>
            </div>
            <Field className="flex items-center justify-between">
              <Label htmlFor="sch-recurring">{t('form.recurring')}</Label>
              <Switch id="sch-recurring" checked={draft.isRecurring} onCheckedChange={(v) => setDraft({ ...draft, isRecurring: v })} />
            </Field>
            {draft.isRecurring && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field className="flex flex-col gap-1.5">
                    <Label>{t('form.frequency')}</Label>
                    <Select
                      value={draft.frequency}
                      onValueChange={(v) => setDraft({ ...draft, frequency: v })}
                      items={Object.fromEntries(FREQUENCIES.map((f) => [f, t(`form.frequencies.${f}`)]))}
                    >
                      <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {FREQUENCIES.map((f) => <SelectItem key={f} value={f}>{t(`form.frequencies.${f}`)}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                  {(draft.frequency === 'weekly' || draft.frequency === 'biweekly') ? (
                    <Field className="flex flex-col gap-1.5">
                      <Label>{t('form.dayOfWeek')}</Label>
                      <Select
                        value={draft.weekDay}
                        onValueChange={(v) => setDraft({ ...draft, weekDay: v })}
                        items={Object.fromEntries(WEEKDAY_LABELS.map((l, i) => [String(i), l]))}
                      >
                        <SelectTrigger className="w-full"><SelectValue placeholder={t('form.selectPlaceholder')} /></SelectTrigger>
                        <SelectContent>
                          {WEEKDAY_LABELS.map((l, i) => <SelectItem key={i} value={String(i)}>{l}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </Field>
                  ) : (draft.frequency === 'quarterly' || draft.frequency === 'yearly') ? null : (
                    // Quarterly and yearly recur on the start date's day (lib/recurrence.ts).
                    <Field className="flex flex-col gap-1.5">
                      <Label>{t('form.dayOfMonth')}</Label>
                      <Input type="number" inputMode="numeric" min={1} max={31} value={draft.dayOfMonth} onChange={(e) => setDraft({ ...draft, dayOfMonth: e.target.value })} />
                    </Field>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Field className="flex flex-col gap-1.5">
                    <Label>{t('form.repeat')}</Label>
                    <Input type="number" inputMode="numeric" min={1} value={draft.maxExecutions} onChange={(e) => setDraft({ ...draft, maxExecutions: e.target.value })} placeholder={t('form.repeatPlaceholder')} />
                  </Field>
                  <Field className="flex flex-col gap-1.5">
                    <Label>{t('form.untilDate')}</Label>
                    <Input type="datetime-local" value={draft.endDate} onChange={(e) => setDraft({ ...draft, endDate: e.target.value })} />
                  </Field>
                </div>
                <Field className="flex flex-col gap-1.5">
                  <Label>{t('form.installmentPlan')}</Label>
                  <Input type="number" inputMode="numeric" min={1} value={draft.installmentTotal} onChange={(e) => setDraft({ ...draft, installmentTotal: e.target.value })} placeholder={t('form.installmentPlaceholder')} />
                  <p className="text-muted-foreground text-xs">{t('form.installmentHint')}</p>
                </Field>
              </>
            )}
            <div className="flex items-center justify-between">
              <Field className="flex items-center gap-3">
                <Label htmlFor="rt-color">{t('form.color')}</Label>
                <input id="rt-color" type="color" value={draft.color} onChange={(e) => setDraft({ ...draft, color: e.target.value })} className="border-border size-9 cursor-pointer rounded-md border bg-transparent" />
              </Field>
              {draft.type !== 'transfer' && (
                <Field className="flex items-center gap-2">
                  <Label htmlFor="rt-autopost">{t('form.autoPost')}</Label>
                  <Switch id="rt-autopost" checked={draft.autoPost} onCheckedChange={(v) => setDraft({ ...draft, autoPost: v })} />
                </Field>
              )}
            </div>
            <PastDatesNote
              startDate={draft.startDate} recurring={draft.isRecurring} isNew={isNew} autoPost={draft.autoPost}
              generates={draft.amount.trim() !== '' && !(draft.type === 'income' && splitDraft.length > 0)}
            />
            </FormCard>
          </div>
      </FormSheet>
    </ScheduledFormContext.Provider>
  );
}
