'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Money } from '@/components/primitives';
import { Amount } from '@/components/ui/amount';
import { amountKindFor } from '@/lib/amount';
import { Chev, ChevL, Plus, Trash } from '@/components/icons';
import { MobilePage } from '@/components/mobile-page';
import { ScreenHeader } from '@/components/ui/screen-header';
import { IconButton } from '@/components/ui/icon-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label, labelClassName } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { RowActions } from '@/components/row-actions';
import { StatusBadge } from '@/components/ui/status-badge';
import { useLedger } from '@/components/ledger-provider';
import { useFinanceStore } from '@/lib/store';
import type { ScheduledTemplate } from '@/lib/store';
import { activeSkips, resumeOccurrence, scheduledPostedMap, scheduledSummary, skippedOn, upcomingOccurrences } from '@/lib/select';
import { parseInstallmentTotal } from '@/lib/installment';
import { occurrenceDaysInMonth } from '@/lib/recurrence';
import { categoryPath } from '@/lib/db/domain/categories/queries';
import { cn } from '@/lib/utils';
import { localToday } from '@/lib/local-today';
import { startFieldsFromTemplate, startArgsFromDraft } from '@/lib/scheduled-start';
import { useToday } from '@/components/use-today';
import { useMoney } from '@/components/use-money';

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const WEEKDAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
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

export default function ScheduledPage() {
  // The calendar opens on this month (it was pinned to June 2026, the demo
  // data's month). Until today is known (server render, hydration) that month
  // stands in; once the user navigates, their pick holds.
  const today = useToday();
  const [picked, setView] = useState<{ y: number; m: number } | null>(null);
  const view = picked ?? (today ? { y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) - 1 } : { y: 2026, m: 5 });
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const t = useTranslations('scheduled');
  const tCommon = useTranslations('common');
  const { active, activeId } = useLedger();
  const allScheduled = useFinanceStore((s) => s.scheduled);
  const allTxns = useFinanceStore((s) => s.transactions);
  const accounts = useFinanceStore((s) => s.accounts);
  const exchangeRates = useFinanceStore((s) => s.exchangeRates);
  // Only this ledger's templates render, total and mark the calendar — the
  // account pickers offer this ledger's accounts only.
  const scheduled = allScheduled.filter((item) => (item.ledgerId ?? 'personal') === activeId);
  const categories = useFinanceStore((s) => s.categories);
  const createScheduled = useFinanceStore((s) => s.createScheduled);
  const updateScheduled = useFinanceStore((s) => s.updateScheduled);
  const deleteScheduled = useFinanceStore((s) => s.deleteScheduled);
  const postScheduled = useFinanceStore((s) => s.postScheduled);
  const skipScheduledOccurrence = useFinanceStore((s) => s.skipScheduledOccurrence);
  const unskipScheduledOccurrence = useFinanceStore((s) => s.unskipScheduledOccurrence);
  const addScheduledSplit = useFinanceStore((s) => s.addScheduledSplit);
  const removeScheduledSplit = useFinanceStore((s) => s.removeScheduledSplit);
  const scheduledSkips = useFinanceStore((s) => s.scheduledSkips);

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DraftForm>(EMPTY_DRAFT);
  const [isNew, setIsNew] = useState(true);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const [saving, setSaving] = useState(false);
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

  const openCreate = () => { setIsNew(true); setDraft(newDraft()); setOpen(true); };

  const openEdit = (t: ScheduledTemplate) => {
    setIsNew(false);
    setDraft(templateToDraft(t));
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

  const summary = scheduledSummary(scheduled, activeId, active.base, { accounts, rates: exchangeRates });
  const totalOutgoing = summary.outgoing;
  const totalIncoming = summary.incoming;
  const netTotal = summary.net;

  const firstDow = new Date(view.y, view.m, 1).getDay();
  const daysInMonth = new Date(view.y, view.m + 1, 0).getDate();

  const shift = (delta: number) =>
    setView(() => {
      const d = new Date(view.y, view.m + delta, 1);
      setSelectedDay(null);
      return { y: d.getFullYear(), m: d.getMonth() };
    });

  const goTo = (y: number, m: number) => {
    setSelectedDay(null);
    setView({ y, m });
  };
  // A range centered on the current view year so the selected value is always present.
  const YEARS = Array.from({ length: 13 }, (_, i) => view.y - 6 + i);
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

  const monthItems = daysForMonth(scheduled, view.y, view.m);
  const onSelectedDay = selectedDay != null ? monthItems.filter((i) => i.day === selectedDay) : [];
  const afterSelectedDay = selectedDay != null ? monthItems.filter((i) => i.day > selectedDay) : [];

  // Status of an occurrence = the status of its auto-generated transaction
  // (linked by sourceTemplateId + occurrenceDate). Not-yet-generated →
  // "upcoming". `scheduledPostedMap` keys on the occurrence the transaction
  // FULFILS, not the day it was recorded — they differ when the user posts a
  // missed item on a later date. `occurrenceDate` is undefined on rows written
  // before that column existed, so falling back to `date` there reproduces the
  // pre-2026-07-22 behaviour with no backfill needed. (Mirrors FinchCore's
  // `Selectors.scheduledPostedMap`, unit-tested in lib/select.test.ts.)
  const pad = (n: number) => String(n).padStart(2, '0');
  const isoOf = (day: number) => `${view.y}-${pad(view.m + 1)}-${pad(day)}`;
  const occPending = scheduledPostedMap(allTxns);
  // A skipped occurrence keeps its row, marked, but is no longer money about to
  // move: it loses its calendar dot. Posting it anyway wins over the skip.
  const isSkipped = (templateId: string, day: number) =>
    skippedOn(templateId, isoOf(day), occPending, scheduledSkips);
  const dotsByDay = buildDotsByDay(scheduled, view.y, view.m, isSkipped);
  // Detail dialog: the next occurrences of one template, its skips still in
  // effect, and what a bare "Post now" would post. Empty until today resolves.
  const todayIso = today ?? '';
  const detail = detailId ? scheduled.find((s) => s.id === detailId) : undefined;
  // The same date/time fields the form edits: a legacy start_date's embedded
  // time shows here too, instead of the raw datetime.
  const detailStart = detail ? startFieldsFromTemplate(detail) : null;
  const detailSkips = detail ? scheduledSkips[detail.id] : undefined;
  const detailUpcoming = detail && todayIso ? upcomingOccurrences(detail, occPending, detailSkips, todayIso) : [];
  const detailSkipped = detail ? activeSkips(detail, occPending, detailSkips) : [];
  const detailPostTarget = detail && todayIso ? resumeOccurrence(detail, occPending, detailSkips, todayIso) : null;
  // Why Post now can't run: nothing left, a future target (a silent post would
  // book it with no confirmation), a variable amount, or a transfer with no
  // source account. A missing FX rate is only known to the server, so that one
  // surfaces from the failed mutation instead.
  const detailPostBlocked = !detailPostTarget
    ? t('detail.nothingToPost')
    : detailPostTarget > todayIso
      ? t('detail.futureTarget', { date: detailPostTarget })
      : detail && detail.amount == null && detail.type !== 'transfer'
        ? t('detail.variableAmount')
        : detail && detail.type === 'transfer' && !detail.fromAccountId
          ? t('detail.missingAccount')
          : null;
  const occStatus = (templateId: string, day: number): OccurrenceStatus => {
    if (isSkipped(templateId, day)) return 'skipped';
    const v = occPending.get(`${templateId}|${isoOf(day)}`);
    return v === undefined ? 'upcoming' : v ? 'pending' : 'done';
  };
  // The day an undated list row speaks for: its first occurrence this month (what
  // the engine posts on: a day-31 item lands on the 30th in a 30-day month) that
  // isn't skipped, else its start day (quarterly/yearly) or day of month. The row
  // is the whole item's, so it reads as skipped only when every occurrence is.
  const listDay = (it: ScheduledTemplate) => {
    const days = occurrenceDaysInMonth(it, view.y, view.m);
    return days.find((day) => !isSkipped(it.id, day))
      ?? days[0]
      ?? (recursOnStartDay(it.frequency) ? startDayOf(it.startDate) : it.dayOfMonth || 0);
  };

  return (
    <MobilePage
      header={<ScreenHeader title={t('title')} trailing={<IconButton icon={Plus} aria-label={t('newAria')} onClick={openCreate} />} />}
    >
      <div className="px-5 pb-[22px]">
        <div className="text-muted-foreground text-[10px] tracking-wider uppercase">{t('upcoming')}</div>
        <div className="mt-1.5">
          <Money
            value={netTotal}
            mono={false}
            className="font-sans text-4xl leading-none font-normal -tracking-[1.5px] sm:text-5xl sm:-tracking-[2px]"
          />
          <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
            <span className="text-success whitespace-nowrap">
              {t.rich('incoming', {
                amount: () => <Money value={totalIncoming} />,
              })}
            </span>
            <span className="text-muted-foreground whitespace-nowrap">
              {t.rich('outgoing', {
                amount: () => <Money value={totalOutgoing} />,
              })}
            </span>
          </div>
          {summary.skipped.length > 0 && (
            <div className="text-warning mt-1.5 text-[11px]">
              {t('unconverted', { names: summary.skipped.map((s) => `${s.name} (${s.currency})`).join(', ') })}
            </div>
          )}
        </div>
      </div>

      <div className="md:grid md:grid-cols-[1.6fr_1fr] md:items-start md:gap-6 md:px-8">
      <div className="px-5 pb-5 md:px-0">
        <div className="bg-card border-border rounded-xl border p-4 md:p-5">
          <div className="mb-3 flex items-center justify-between">
            <div className="-ml-1.5 flex items-center gap-0.5">
              <Select
                value={String(view.m)}
                onValueChange={(v) => goTo(view.y, Number(v))}
                items={Object.fromEntries(MONTH_NAMES.map((m, i) => [String(i), m]))}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={t('month')}
                  className="h-7 gap-1 border-0 bg-transparent px-1.5 font-sans text-base italic shadow-none focus-visible:ring-0"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MONTH_NAMES.map((m, i) => (
                    <SelectItem key={i} value={String(i)}>{m}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={String(view.y)}
                onValueChange={(v) => goTo(Number(v), view.m)}
                items={Object.fromEntries(YEARS.map((y) => [String(y), String(y)]))}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={t('year')}
                  className="h-7 gap-1 border-0 bg-transparent px-1.5 font-sans text-base italic shadow-none focus-visible:ring-0"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {YEARS.map((y) => (
                    <SelectItem key={y} value={String(y)}>{y}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button" aria-label={t('prevMonth')} onClick={() => shift(-1)}
                className="border-border text-muted-foreground hover:text-foreground flex size-7 cursor-pointer items-center justify-center rounded-md border"
              >
                <ChevL size={14} />
              </button>
              <button
                type="button" aria-label={t('nextMonth')} onClick={() => shift(1)}
                className="border-border text-muted-foreground hover:text-foreground flex size-7 cursor-pointer items-center justify-center rounded-md border"
              >
                <Chev size={14} />
              </button>
            </div>
          </div>
          <div className="text-muted-foreground mb-1 grid grid-cols-7 text-center font-mono text-[10px]">
            {WEEKDAYS.map((d, i) => <div key={i}>{d}</div>)}
          </div>
          <div className="grid grid-cols-7 gap-y-1">
            {Array.from({ length: firstDow }).map((_, i) => <div key={`b${i}`} />)}
            {Array.from({ length: daysInMonth }).map((_, i) => {
              const day = i + 1;
              const dots = dotsByDay.get(day);
              const isSelected = day === selectedDay;
              return (
                <button
                  key={day}
                  type="button" aria-label={t('calendarDayAria', { month: MONTH_NAMES[view.m], day })} aria-pressed={isSelected}
                  onClick={() => setSelectedDay((prev) => (prev === day ? null : day))}
                  className={cn(
                    'flex cursor-pointer flex-col items-center gap-1 rounded-md py-1 md:py-2.5',
                    isSelected ? 'bg-primary text-primary-foreground' : 'hover:bg-secondary',
                  )}
                >
                  <span className="text-[15px] tabular-nums">{day}</span>
                  <span className="flex h-1.5 gap-0.5">
                    {dots?.slice(0, 3).map((d, j) => (
                      <span key={j} className="size-1.5 rounded-full" style={{ background: d.color }} />
                    ))}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-2.5 px-5 pb-[120px] md:px-0 md:pb-12">
        <div className="flex items-center justify-between px-1">
          <div className="text-muted-foreground font-mono text-[10px] tracking-wider uppercase">
            {selectedDay != null ? `${MONTH_NAMES[view.m]} ${selectedDay}` : t('upcoming')}
          </div>
          <Button variant="outline" size="sm" className="h-7" onClick={openCreate}>
            <Plus size={13} />{t('newButton')}
          </Button>
        </div>
        {selectedDay != null ? (
          <>
            {onSelectedDay.length > 0 ? (
              onSelectedDay.map((item) => (
                <ScheduledCard
                  key={`${item.id}|${item.day}`}
                  item={item}
                  status={occStatus(item.id, item.day)}
                  onOpen={() => setDetailId(item.id)}
                  onEdit={openEdit}
                  onDelete={() => { deleteScheduled(item.id); toast.success(t('toasts.deleted'), { description: item.name }); }}
                />
              ))
            ) : (
              <div className="text-muted-foreground rounded-xl border border-dashed border-border py-4 text-center text-[12px]">
                {t('nothingOnDay')}
              </div>
            )}
            {afterSelectedDay.length > 0 && (
              <>
                <div className="text-muted-foreground mt-3 px-1 font-mono text-[10px] tracking-wider uppercase">{t('upcoming')}</div>
                {afterSelectedDay.map((item) => (
                  <ScheduledCard
                    key={`${item.id}|${item.day}`}
                    item={item}
                    status={occStatus(item.id, item.day)}
                    onOpen={() => setDetailId(item.id)}
                    onEdit={openEdit}
                    onDelete={() => { deleteScheduled(item.id); toast.success(t('toasts.deleted'), { description: item.name }); }}
                  />
                ))}
              </>
            )}
          </>
        ) : (
          [...scheduled]
            .sort((a, b) => listDay(a) - listDay(b))
            .map((item) => (
              <ScheduledCard
                key={item.id}
                item={{
                  id: item.id,
                  name: item.name,
                  amount: item.amount,
                  type: item.type,
                  frequency: item.frequency,
                  day: listDay(item),
                  dayOfMonth: item.dayOfMonth || 0,
                  weekDay: item.weekDay,
                  account: item.account ?? '',
                  from: item.from,
                  time: startFieldsFromTemplate(item).startTime || undefined,
                  autoPost: item.autoPost,
                  color: item.color ?? 'var(--primary)',
                  category: item.category ?? null,
                  installmentTotal: item.installmentTotal ?? null,
                  installmentPaid: item.installmentPaid ?? 0,
                }}
                status={occStatus(item.id, listDay(item))}
                onOpen={() => setDetailId(item.id)}
                onEdit={openEdit}
                onDelete={() => { deleteScheduled(item.id); toast.success('Scheduled item deleted', { description: item.name }); }}
              />
            ))
        )}
      </div>
      </div>

      <Dialog open={!!detail} onOpenChange={(o) => { if (!o) setDetailId(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{detail?.name}</DialogTitle>
            {detailStart?.startDate ? (
              <div className="text-muted-foreground font-mono text-[11px] tabular-nums">
                {detailStart.startDate}{detailStart.startTime ? ` · ${detailStart.startTime}` : ''}
              </div>
            ) : null}
          </DialogHeader>
          {detail && (
            <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-1">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[12px] font-medium">{t('detail.postNow')}</div>
                  <div className="text-muted-foreground truncate text-[11px]">
                    {detailPostBlocked ?? t('detail.postTarget', { date: detailPostTarget ?? '' })}
                  </div>
                </div>
                <Button
                  size="sm"
                  disabled={detailPostBlocked !== null || posting}
                  onClick={async () => {
                    if (!detailPostTarget || detailPostBlocked || posting) return;
                    setPosting(true);
                    try {
                      // Toast only once the server took it: a refused post (no
                      // FX rate, a raced duplicate) must not claim success.
                      const r = await postScheduled(detail.id, detailPostTarget, detailPostTarget);
                      if (r.ok) toast.success(t('toasts.posted'), { description: detail.name });
                    } finally {
                      setPosting(false);
                    }
                  }}
                >
                  {t('detail.postNow')}
                </Button>
              </div>
              <div className="flex flex-col gap-1.5">
                <div className="text-muted-foreground font-mono text-[10px] tracking-wider uppercase">{t('detail.upcoming')}</div>
                {detailUpcoming.length === 0 ? (
                  <div className="text-muted-foreground text-[12px]">{t('detail.noUpcoming')}</div>
                ) : detailUpcoming.map((o) => (
                  <div key={o.date} className="border-border flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5">
                    <span className="font-mono text-[12px] tabular-nums">{o.date}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground text-[10px] uppercase">
                        {o.status === 'upcoming' ? t('detail.statusUpcoming') : o.status === 'pending' ? t('detail.statusPending') : t('detail.statusDone')}
                      </span>
                      {o.status === 'upcoming' && (
                        <Button
                          variant="outline" size="sm" className="h-6 px-2 text-[11px]"
                          onClick={() => skipScheduledOccurrence(detail.id, o.date)}
                        >
                          {t('detail.skip')}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {detailSkipped.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div className="text-muted-foreground font-mono text-[10px] tracking-wider uppercase">{t('detail.skipped')}</div>
                  {detailSkipped.map((d) => (
                    <div key={d} className="border-border flex items-center justify-between gap-2 rounded-md border border-dashed px-2.5 py-1.5">
                      <span className="font-mono text-[12px] tabular-nums line-through">{d}</span>
                      <Button
                        variant="outline" size="sm" className="h-6 px-2 text-[11px]"
                        onClick={() => unskipScheduledOccurrence(detail.id, d)}
                      >
                        {t('detail.unskip')}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{isNew ? t('form.newTitle') : t('form.editTitle')}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3 max-h-[60vh] overflow-y-auto pr-1">
            <div className="flex items-center gap-0.5 rounded-lg bg-secondary p-0.5">
              {TYPES.map((tv) => (
                <button
                  key={tv}
                  type="button"
                  disabled={!isNew}
                  onClick={() => { if (isNew) setDraft({ ...draft, type: tv }); }}
                  className={cn(
                    'flex-1 rounded-md py-1.5 text-[13px] font-medium transition-colors',
                    draft.type === tv ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
                    !isNew && 'cursor-not-allowed opacity-60',
                  )}
                >
                  {t(`form.types.${tv}`)}
                </button>
              ))}
            </div>
            <Field className="flex flex-col gap-1.5">
              <Label>{t('form.name')}</Label>
              <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder={t('form.namePlaceholder')} autoFocus />
            </Field>
            <Field className="flex flex-col gap-1.5">
              <Label>{t('form.description')} <span className="text-muted-foreground font-normal">{t('form.descriptionOptional')}</span></Label>
              <Input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder={t('form.descriptionPlaceholder')} />
            </Field>
            <Field className="flex flex-col gap-1.5">
              <Label>{t('form.amount')}{draftCurrency ? <span className="text-muted-foreground font-normal">{t('form.amountSuffix', { currency: draftCurrency })}</span> : null}</Label>
              <Input type="number" inputMode="decimal" value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} placeholder="0.00" />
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
                    <SelectTrigger className="w-full"><SelectValue placeholder={t('form.selectAccount')} /></SelectTrigger>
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
                    <SelectTrigger className="w-full"><SelectValue placeholder={t('form.selectAccount')} /></SelectTrigger>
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
                  <SelectTrigger className="w-full"><SelectValue placeholder={t('form.selectAccount')} /></SelectTrigger>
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
                <SelectTrigger className="w-full"><SelectValue placeholder={t('form.categoryNone')} /></SelectTrigger>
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
                    <span className="truncate text-[12px]">{sp.account || sp.accountId}</span>
                    <Input
                      type="number" inputMode="decimal" min={0} max={100} value={sp.pctText}
                      aria-label={t('form.splitPctAria', { account: sp.account })}
                      className="h-8 text-right font-mono text-[12px]"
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
                    aria-label={t('form.splitPct')} className="h-8 text-right font-mono text-[12px]"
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
                <p className="text-muted-foreground text-[11px]">{t('form.splitsHint')}</p>
              </div>
            )}
            <div className="grid grid-cols-[1fr_110px] gap-3">
              <Field className="flex flex-col gap-1.5">
                <Label>{t('form.date')}</Label>
                <Input type="date" value={draft.startDate} onChange={(e) => setDraft({ ...draft, startDate: e.target.value })} />
              </Field>
              <Field className="flex flex-col gap-1.5">
                <Label>{t('form.time')}</Label>
                <Input type="time" value={draft.startTime} onChange={(e) => setDraft({ ...draft, startTime: e.target.value })} />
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
                  <p className="text-muted-foreground text-[11px]">{t('form.installmentHint')}</p>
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
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">{tCommon('cancel')}</Button>
            </DialogClose>
            <Button onClick={submit} disabled={saving}>{isNew ? t('form.addButton') : tCommon('save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MobilePage>
  );
}

type OccurrenceStatus = 'pending' | 'done' | 'upcoming' | 'skipped';

interface CalendarItem {
  id: string;
  name: string;
  amount: number | null;
  type: string;
  frequency: string;
  day: number;
  dayOfMonth: number;
  weekDay?: number;
  account: string;
  from?: string;
  /** Intended time-of-day, 'HH:mm', when the template sets one. */
  time?: string;
  autoPost: number;
  color: string;
  category?: string | null;
  installmentTotal?: number | null;
  installmentPaid?: number;
}

// Each item's days in the viewed month come from the engine's recurrence
// (`occurrenceDaysInMonth` → `occurrencesUpTo`), so a dot lands where the
// occurrence will actually post. The page used to work them out itself: it
// ignored start and end dates, dropped a day-31 item from shorter months, and
// put biweekly items on the wrong weeks.
function daysForMonth(items: ScheduledTemplate[], viewYear: number, viewMonth: number): CalendarItem[] {
  const result: CalendarItem[] = [];
  for (const it of items) {
    const base = {
      id: it.id,
      name: it.name,
      amount: it.amount,
      type: it.type,
      frequency: it.frequency === 'once' ? 'once' : it.frequency,
      dayOfMonth: it.dayOfMonth || 0,
      weekDay: it.weekDay,
      account: it.account ?? '',
      from: it.from,
      time: startFieldsFromTemplate(it).startTime || undefined,
      autoPost: it.autoPost,
      color: it.color ?? 'var(--primary)',
      category: it.category ?? null,
      installmentTotal: it.installmentTotal ?? null,
      installmentPaid: it.installmentPaid ?? 0,
    };
    for (const day of occurrenceDaysInMonth(it, viewYear, viewMonth)) result.push({ ...base, day });
  }
  return result;
}

function buildDotsByDay(
  items: ScheduledTemplate[],
  viewYear: number,
  viewMonth: number,
  isSkipped: (templateId: string, day: number) => boolean,
) {
  const map = new Map<number, { color: string }[]>();
  for (const it of items) {
    const color = it.color ?? 'var(--primary)';
    for (const day of occurrenceDaysInMonth(it, viewYear, viewMonth)) {
      if (isSkipped(it.id, day)) continue;
      const arr = map.get(day) ?? [];
      arr.push({ color });
      map.set(day, arr);
    }
  }
  return map;
}

function ScheduledCard({ item, status = 'upcoming', onOpen, onEdit, onDelete }: {
  item: CalendarItem;
  status?: OccurrenceStatus;
  onOpen: () => void;
  onEdit: (t: ScheduledTemplate) => void;
  onDelete: () => void;
}) {
  const scheduled = useFinanceStore((s) => s.scheduled);
  const accounts = useFinanceStore((s) => s.accounts);
  const categories = useFinanceStore((s) => s.categories);
  const { base } = useMoney();
  const tpl = scheduled.find((r) => r.id === item.id);
  const amountAccountId = tpl?.type === 'transfer' ? (tpl?.fromAccountId ?? tpl?.accountId) : tpl?.accountId;
  const currency = accounts.find((a) => a.id === amountAccountId)?.currency ?? base;
  // Template amounts are stored unsigned: the direction is the type's. A transfer
  // is neither money in nor out, so it carries no sign.
  const signed = item.amount == null
    ? null
    : item.type === 'expense' ? -Math.abs(item.amount) : Math.abs(item.amount);
  const tCard = useTranslations('scheduled.card');
  const tForm = useTranslations('scheduled.form');
  const freqLabel = item.frequency === 'once'
    ? tCard('once')
    : (() => {
        try {
          return tForm(`frequencies.${item.frequency as 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly'}`);
        } catch {
          return item.frequency;
        }
      })();
  return (
    <div className="bg-card border-border flex items-center gap-3.5 rounded-xl border p-3.5">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 text-left">
        <div className="w-11 shrink-0 text-center">
          <div className="text-muted-foreground font-mono text-[9px] tracking-wide uppercase">{freqLabel}</div>
          <div className="mt-0.5 font-sans text-[22px] leading-none -tracking-[0.4px]">{item.day}</div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">{item.name}</span>
            <StatusBadge status={status} />
          </div>
          <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-[11px]">
            <span className="size-1.5 rounded-full" style={{ background: item.color }} />
            {tForm(`types.${item.type as 'expense' | 'income' | 'transfer'}`)}
            {item.category ? <> · {categories.find(c => c.id === item.category)?.name ?? item.category}</> : null}
            {item.account ? <> · {item.account}</> : null}
            {item.time ? <span className="font-mono tabular-nums">· {item.time}</span> : null}
            {item.autoPost ? <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[9px] tracking-[0.6px] text-secondary-foreground">{tCard('autoChip')}</span> : null}
            {item.installmentTotal != null && (
              <span
                className={cn(
                  'rounded px-1.5 py-0.5 font-mono text-[9px] tracking-[0.6px]',
                  (item.installmentPaid ?? 0) >= item.installmentTotal
                    ? 'bg-success/10 text-success'
                    : 'bg-secondary text-secondary-foreground',
                )}
              >
                {item.installmentPaid ?? 0}/{item.installmentTotal}
              </span>
            )}
          </div>
        </div>
      </button>
      {signed == null ? (
        <span className="text-muted-foreground text-xs">{tCard('variable')}</span>
      ) : (
        <Amount
          value={signed}
          currency={currency}
          kind={amountKindFor(item.type, signed)}
          signed={item.type === 'income'}
          mono={false}
          className={cn('text-sm font-medium', status === 'skipped' && 'text-muted-foreground line-through')}
        />
      )}
      <div className="flex items-center gap-0.5">
        <RowActions
          onEdit={() => {
            if (tpl) onEdit(tpl);
          }}
          onDelete={onDelete}
          confirmTitle={tCard('deleteTitle', { name: item.name })}
          confirmDescription={tCard('deleteDescription')}
        />
      </div>
    </div>
  );
}
