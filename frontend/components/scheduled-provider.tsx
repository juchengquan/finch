'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { useAddExpense } from '@/components/add-expense-dialog';
import { useLedger } from '@/components/ledger-provider';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useLookups } from '@/components/use-lookups';
import { useMoney } from '@/components/use-money';
import { useScheduledWords } from '@/components/use-scheduled-words';
import { useToday } from '@/components/use-today';
import { scheduledStart } from '@/lib/add-start';
import { localDateTime } from '@/shared/local-today';
import { balanceChanges, postBlock, postsFromForm, scheduledItem, type ScheduledContext, type ScheduledItem } from '@/lib/scheduled';
import { scheduledCurrencyLookup, scheduledPostedMap } from '@/shared/select';
import { useFinanceStore } from '@/lib/store';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import type { SyncResult } from '@/lib/store/hydrate';

/** After an action the row speaks for its next date, with the same buttons in the same
 *  place, or has gone and left the next item's there. For this long the item takes no
 *  other action, and the second click of a double click does nothing at all. */
const HOLD_MS = 700;

type Act = (template: ScheduledTemplate, date: string) => void;

interface ScheduledValue {
  /** The user's day; null until it is known, so draw a skeleton. */
  today: string | null;
  /** The active ledger's items. */
  items: ScheduledItem[];
  /** What dates are read against, for `monthOccurrences` and an item of any ledger. */
  context: ScheduledContext;
  /** The month the calendar is on, 'YYYY-MM', and the day picked in it. Kept here, in
   *  the section's layout: the calendar itself goes away while an item is open. */
  month: string;
  setMonth: (month: string) => void;
  day: string | null;
  setDay: (day: string | null) => void;
  /** Each acts on the date it is given and no other. A date still to come is asked
   *  about before it is posted. An item without an amount opens the add form for it. */
  post: Act;
  /** Open the add form filled in for the date, to change something before it is posted. */
  change: Act;
  skip: Act;
  unskip: Act;
  /** Ask, then delete. */
  remove: (template: ScheduledTemplate) => void;
  /** The item is being posted, skipped or unskipped, or just was. */
  isBusy: (id: string) => boolean;
  /** The currency the item's amount is in. */
  currencyOf: (template: ScheduledTemplate) => string;
}

const ScheduledContextObject = createContext<ScheduledValue | null>(null);

export function useScheduled(): ScheduledValue {
  const value = useContext(ScheduledContextObject);
  if (!value) throw new Error('useScheduled must be used within ScheduledProvider');
  return value;
}

/** Posting or skipping can move the row that had the focus to another month. Give the
 *  focus back to it there, or to the list when the item is gone. */
function restoreFocus(id: string) {
  if (document.activeElement && document.activeElement !== document.body) return;
  const rows = [...document.querySelectorAll<HTMLElement>('a[href]')].filter((a) => a.getAttribute('href')!.endsWith(`/scheduled/${id}`));
  const target = rows.find((row) => row.getClientRects().length > 0) ?? document.querySelector<HTMLElement>('[data-slot="column-frame"] > section');
  target?.focus({ preventScroll: true });
}

type Question = { ask: 'delete' | 'post'; template: ScheduledTemplate; date: string };

/** What the list, the calendar and the open item share: the items with their dates, the
 *  calendar's place, and the actions that write. */
export function ScheduledProvider({ children }: { children: ReactNode }) {
  const t = useTranslations('scheduled');
  const tCommon = useTranslations('common');
  const words = useScheduledWords();
  const today = useToday();
  const { native, base } = useMoney();
  const { acctById } = useLookups();
  const { activeId } = useLedger();
  const { openAddExpense } = useAddExpense();
  const templates = useFinanceStore((s) => s.scheduled);
  const transactions = useFinanceStore((s) => s.transactions);
  const accounts = useFinanceStore((s) => s.accounts);
  const rates = useFinanceStore((s) => s.exchangeRates);
  const skips = useFinanceStore((s) => s.scheduledSkips);
  const postScheduled = useFinanceStore((s) => s.postScheduled);
  const skipOccurrence = useFinanceStore((s) => s.skipScheduledOccurrence);
  const unskipOccurrence = useFinanceStore((s) => s.unskipScheduledOccurrence);
  const deleteScheduled = useFinanceStore((s) => s.deleteScheduled);

  const [pickedMonth, setPickedMonth] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  // Read by the press itself: a second one can come before the first has been drawn.
  const held = useRef(new Set<string>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const pending = timers.current;
    const onClick = (e: MouseEvent) => {
      if (e.detail < 2 || held.current.size === 0) return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      pending.forEach(clearTimeout);
    };
  }, []);

  const posted = useMemo(() => scheduledPostedMap(transactions), [transactions]);
  const context = useMemo<ScheduledContext>(() => ({ posted, skips, today: today ?? '' }), [posted, skips, today]);
  const items = useMemo(
    () => (context.today ? templates.filter((s) => (s.ledgerId ?? 'personal') === activeId).map((s) => scheduledItem(s, context)) : []),
    [templates, activeId, context],
  );
  const { currencyOf } = useMemo(() => scheduledCurrencyLookup(base, { accounts }), [base, accounts]);

  const hold = (id: string) => {
    held.current.add(id);
    setBusy(new Set(held.current));
  };
  const release = (id: string) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      held.current.delete(id);
      setBusy(new Set(held.current));
      restoreFocus(id);
    }, HOLD_MS);
    timers.current.add(timer);
  };

  /** One write per item at a time. A refusal is told by the store, which also takes
   *  back what it showed (StoreHydration). */
  const send = async (template: ScheduledTemplate, write: () => Promise<SyncResult>, done: string, about = template.name) => {
    if (held.current.has(template.id)) return;
    hold(template.id);
    try {
      if ((await write()).ok) toast.success(done, { description: about });
    } finally {
      release(template.id);
    }
  };
  const about = (template: ScheduledTemplate, date: string) => `${template.name} · ${words.day(date)}`;
  const postNow: Act = (template, date) => void send(template, () => postScheduled(template.id, date), t('toasts.posted'), about(template, date));

  const ask = (next: Question) => {
    if (held.current.has(next.template.id)) return;
    // The second half of a double press must not answer the question it opened.
    hold(next.template.id);
    release(next.template.id);
    setQuestion(next);
    setAsking(true);
  };

  // The form is the question here, so a date still to come isn't asked about as well.
  // The server checks the date again when it is saved (`expectOpen`).
  const change: Act = (template, date) => {
    if (!postsFromForm(template) || held.current.has(template.id)) return;
    hold(template.id);
    release(template.id);
    openAddExpense(scheduledStart(template, date, currencyOf(template), localDateTime().slice(11)));
  };

  const value: ScheduledValue = {
    today,
    items,
    context,
    month: pickedMonth ?? (today ?? '2026-01').slice(0, 7),
    setMonth: (month) => { setPickedMonth(month); setDay(null); },
    day,
    setDay,
    post: (template, date) => {
      if (postBlock(template)) return;
      if (template.amount == null) change(template, date);
      else if (date > context.today) ask({ ask: 'post', template, date });
      else postNow(template, date);
    },
    change,
    skip: (template, date) => void send(template, () => skipOccurrence(template.id, date), t('toasts.skipped'), about(template, date)),
    unskip: (template, date) => void send(template, () => unskipOccurrence(template.id, date), t('toasts.unskipped'), about(template, date)),
    remove: (template) => ask({ ask: 'delete', template, date: '' }),
    isBusy: (id) => busy.has(id),
    currencyOf,
  };

  const answer = () => {
    if (!question || held.current.has(question.template.id)) return;
    setAsking(false);
    const { template, date } = question;
    if (question.ask === 'post') postNow(template, date);
    else void send(template, () => deleteScheduled(template.id), t('toasts.deleted'));
  };

  /** "Everyday −$25.00": each account a post would change, and by how much. */
  const changes = ({ template, date }: Question) =>
    balanceChanges(template, date, { accounts, rates })
      .map(({ accountId, amount, currency }) => [acctById(accountId).name, amount != null && native(amount, currency, { signed: true })].filter(Boolean).join(' '))
      .join(', ');

  return (
    <ScheduledContextObject.Provider value={value}>
      {children}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={question && t(`confirm.${question.ask}Title`, { name: question.template.name })}
        description={question && (question.ask === 'delete' ? t('confirm.deleteDescription') : t('confirm.postDescription', {
          date: words.day(question.date),
          changes: changes(question),
        }))}
        confirmLabel={question?.ask === 'post' ? t('actions.post') : tCommon('delete')}
        destructive={question?.ask === 'delete'}
        waiting={question !== null && busy.has(question.template.id)}
        onConfirm={answer}
      />
    </ScheduledContextObject.Provider>
  );
}
