'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Money } from '@/components/primitives';
import { Amount } from '@/components/ui/amount';
import { amountKindFor } from '@/lib/amount';
import { Chev, ChevL, Plus } from '@/components/icons';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { ScreenHeader } from '@/components/ui/screen-header';
import { HeaderButton } from '@/components/ui/header-button';
import { Card, ListCard } from '@/components/ui/list-card';
import { MoneyRow, RowDetails } from '@/components/ui/money-row';
import { PageHeader } from '@/components/ui/page-header';
import { SectionHeader } from '@/components/ui/section-header';
import { EmptyState } from '@/components/empty-state';
import { SearchButton } from '@/components/command-palette';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { RowActions } from '@/components/row-actions';
import { ScheduledFormProvider, useScheduledForm } from '@/components/scheduled-form-dialog';
import { useLedger } from '@/components/ledger-provider';
import { useFinanceStore } from '@/lib/store';
import type { ScheduledTemplate } from '@/lib/store';
import { activeSkips, resumeOccurrence, scheduledPostedMap, scheduledSummary, skippedOn, upcomingOccurrences } from '@/lib/select';
import { occurrenceDaysInMonth } from '@/lib/recurrence';
import { cn } from '@/lib/utils';
import { startFieldsFromTemplate } from '@/lib/scheduled-start';
import { useToday } from '@/components/use-today';
import { useMoney } from '@/components/use-money';

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
// Quarterly and yearly recur on the start date's day, not dayOfMonth (lib/recurrence.ts).
const recursOnStartDay = (frequency: string) => frequency === 'quarterly' || frequency === 'yearly';
const startDayOf = (startDate: string | undefined) => Number((startDate ?? '').slice(8, 10)) || 0;

export default function ScheduledPage() {
  return <ScheduledFormProvider><ScheduledPageBody /></ScheduledFormProvider>;
}

function ScheduledPageBody() {
  // The calendar opens on this month (it was pinned to June 2026, the demo
  // data's month). Until today is known (server render, hydration) that month
  // stands in; once the user navigates, their pick holds.
  const today = useToday();
  const [picked, setView] = useState<{ y: number; m: number } | null>(null);
  const view = picked ?? (today ? { y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) - 1 } : { y: 2026, m: 5 });
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const t = useTranslations('scheduled');
  const { active, activeId } = useLedger();
  const allScheduled = useFinanceStore((s) => s.scheduled);
  const allTxns = useFinanceStore((s) => s.transactions);
  const accounts = useFinanceStore((s) => s.accounts);
  const exchangeRates = useFinanceStore((s) => s.exchangeRates);
  // Only this ledger's templates render, total and mark the calendar — the
  // account pickers offer this ledger's accounts only.
  const scheduled = allScheduled.filter((item) => (item.ledgerId ?? 'personal') === activeId);
  const deleteScheduled = useFinanceStore((s) => s.deleteScheduled);
  const postScheduled = useFinanceStore((s) => s.postScheduled);
  const skipScheduledOccurrence = useFinanceStore((s) => s.skipScheduledOccurrence);
  const unskipScheduledOccurrence = useFinanceStore((s) => s.unskipScheduledOccurrence);
  const scheduledSkips = useFinanceStore((s) => s.scheduledSkips);

  const { openCreate, openEdit } = useScheduledForm();
  const [detailId, setDetailId] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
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
      header={<ScreenHeader title={t('title')} trailing={<><SearchButton /><HeaderButton aria-label={t('newAria')} onClick={openCreate}><Plus size={18} /></HeaderButton></>} />}
    >
      <PageBody className="pb-0">
        <PageHeader
          label={t('upcoming')}
          value={<Money value={netTotal} />}
          sublabel={
            <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="text-success whitespace-nowrap">
                {t.rich('incoming', { amount: () => <Money value={totalIncoming} /> })}
              </span>
              <span className="text-destructive whitespace-nowrap">
                {t.rich('outgoing', { amount: () => <Money value={totalOutgoing} /> })}
              </span>
              {summary.skipped.length > 0 && (
                <span className="text-warning basis-full">
                  {t('unconverted', { names: summary.skipped.map((s) => `${s.name} (${s.currency})`).join(', ') })}
                </span>
              )}
            </span>
          }
        />
      </PageBody>

      <PageBody className="lg:grid lg:grid-cols-[1.4fr_1fr] lg:items-start lg:gap-6">
        <Card className="mb-5 md:p-5">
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
                  className="h-7 gap-1 border-0 bg-transparent px-1.5 text-base font-semibold shadow-none focus-visible:ring-0"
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
                  className="h-7 gap-1 border-0 bg-transparent px-1.5 text-base font-semibold shadow-none focus-visible:ring-0"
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
                className="border-border text-muted-foreground hover:text-foreground flex size-8 cursor-pointer items-center justify-center rounded-full border"
              >
                <ChevL size={14} />
              </button>
              <button
                type="button" aria-label={t('nextMonth')} onClick={() => shift(1)}
                className="border-border text-muted-foreground hover:text-foreground flex size-8 cursor-pointer items-center justify-center rounded-full border"
              >
                <Chev size={14} />
              </button>
            </div>
          </div>
          <div className="text-muted-foreground mb-1 grid grid-cols-7 text-center text-xs">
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
        </Card>

      <div className="min-w-0">
        <SectionHeader
          title={selectedDay != null ? `${MONTH_NAMES[view.m]} ${selectedDay}` : t('upcoming')}
          action={
            <Button variant="outline" size="sm" className="max-md:hidden" onClick={openCreate}>
              <Plus size={13} />{t('newButton')}
            </Button>
          }
        />
        {selectedDay != null ? (
          <>
            {onSelectedDay.length > 0 ? (
              <ListCard>{onSelectedDay.map((item) => (
                <ScheduledRow
                  key={`${item.id}|${item.day}`}
                  item={item}
                  status={occStatus(item.id, item.day)}
                  onOpen={() => setDetailId(item.id)}
                  onEdit={openEdit}
                  onDelete={() => { deleteScheduled(item.id); toast.success(t('toasts.deleted'), { description: item.name }); }}
                />
              ))}</ListCard>
            ) : (
              <EmptyState size="sm" title={t('nothingOnDay')} />
            )}
            {afterSelectedDay.length > 0 && (
              <>
                <SectionHeader className="mt-5" title={t('upcoming')} />
                <ListCard>{afterSelectedDay.map((item) => (
                  <ScheduledRow
                    key={`${item.id}|${item.day}`}
                    item={item}
                    status={occStatus(item.id, item.day)}
                    onOpen={() => setDetailId(item.id)}
                    onEdit={openEdit}
                    onDelete={() => { deleteScheduled(item.id); toast.success(t('toasts.deleted'), { description: item.name }); }}
                  />
                ))}</ListCard>
              </>
            )}
          </>
        ) : (
          scheduled.length > 0 && <ListCard>{[...scheduled]
            .sort((a, b) => listDay(a) - listDay(b))
            .map((item) => (
              <ScheduledRow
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
                onDelete={() => { deleteScheduled(item.id); toast.success(t('toasts.deleted'), { description: item.name }); }}
              />
            ))}</ListCard>
        )}
      </div>
      </PageBody>

      <Dialog open={!!detail} onOpenChange={(o) => { if (!o) setDetailId(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{detail?.name}</DialogTitle>
            {detailStart?.startDate ? (
              <div className="text-muted-foreground text-xs tabular-nums">
                {detailStart.startDate}{detailStart.startTime ? ` · ${detailStart.startTime}` : ''}
              </div>
            ) : null}
          </DialogHeader>
          {detail && (
            <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-1">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium">{t('detail.postNow')}</div>
                  <div className="text-muted-foreground truncate text-xs">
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
                <div className="text-muted-foreground text-[13px] font-semibold">{t('detail.upcoming')}</div>
                {detailUpcoming.length === 0 ? (
                  <div className="text-muted-foreground text-[13px]">{t('detail.noUpcoming')}</div>
                ) : detailUpcoming.map((o) => (
                  <div key={o.date} className="border-border flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5">
                    <span className="text-[13px] tabular-nums">{o.date}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground text-xs">
                        {o.status === 'upcoming' ? t('detail.statusUpcoming') : o.status === 'pending' ? t('detail.statusPending') : t('detail.statusDone')}
                      </span>
                      {o.status === 'upcoming' && (
                        <Button
                          variant="outline" size="sm" className="h-6 px-2 text-xs"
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
                  <div className="text-muted-foreground text-[13px] font-semibold">{t('detail.skipped')}</div>
                  {detailSkipped.map((d) => (
                    <div key={d} className="border-border flex items-center justify-between gap-2 rounded-md border border-dashed px-2.5 py-1.5">
                      <span className="text-[13px] tabular-nums line-through">{d}</span>
                      <Button
                        variant="outline" size="sm" className="h-6 px-2 text-xs"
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

function ScheduledRow({ item, status = 'upcoming', onOpen, onEdit, onDelete }: {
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
  const tBadges = useTranslations('badges');
  const freqLabel = item.frequency === 'once'
    ? tCard('once')
    : (() => {
        try {
          return tForm(`frequencies.${item.frequency as 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly'}`);
        } catch {
          return item.frequency;
        }
      })();
  const chip = 'bg-secondary text-secondary-foreground shrink-0 rounded-full px-2 text-xs leading-[18px]';
  return (
    <MoneyRow
      onPress={onOpen}
      leading={
        <span className="w-7 shrink-0 text-center text-xl leading-none font-semibold tabular-nums">{item.day}</span>
      }
      title={item.name}
      badges={
        <>
          {item.autoPost ? <span className={chip}>{tCard('autoChip')}</span> : null}
          {item.installmentTotal != null && (
            <span className={cn(chip, (item.installmentPaid ?? 0) >= item.installmentTotal && 'bg-success/10 text-success')}>
              {item.installmentPaid ?? 0}/{item.installmentTotal}
            </span>
          )}
        </>
      }
      subtitle={
        <RowDetails
          lines={2}
          when={
            <>
              <span data-slot="row-status" className={cn(status === 'pending' && 'text-warning')}>{tBadges(status)}</span>
              {' · '}
              <span className="inline-block first-letter:uppercase">{freqLabel}</span>
              {item.time && ` · ${item.time}`}
            </>
          }
          account={item.account}
          note={item.category && (categories.find((c) => c.id === item.category)?.name ?? item.category)}
        />
      }
      amount={signed == null ? (
        <span className="text-muted-foreground text-[13px] font-normal">{tCard('variable')}</span>
      ) : (
        <Amount
          value={signed}
          currency={currency}
          className={cn(status === 'skipped' && 'text-muted-foreground line-through')}
        />
      )}
      stripe={amountKindFor(item.type, signed ?? 0)}
      trailing={
        <RowActions
          onEdit={() => {
            if (tpl) onEdit(tpl);
          }}
          onDelete={onDelete}
          confirmTitle={tCard('deleteTitle', { name: item.name })}
          confirmDescription={tCard('deleteDescription')}
        />
      }
    />
  );
}
