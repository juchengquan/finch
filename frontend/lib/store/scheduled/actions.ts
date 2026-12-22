// frontend/lib/store/scheduled/actions.ts — scheduled template action creators.
// Extracted from lib/store.ts:834-861 (updateScheduledSplit, addScheduledSplit,
// removeScheduledSplit) + lib/store.ts:1008-1045 (createScheduled, updateScheduled,
// deleteScheduled).

import { newId } from '../_shared/ids';
import { syncMutation, trySync, type SyncResult } from '../hydrate';
import type { SetState, GetState } from '../_shared/types';
import type { ScheduledTemplate } from './state';
import { localToday } from '@/lib/local-today';
import { occurrencesUpTo } from '@/lib/recurrence';

/** Once an item is saved, book today's date if it has one. The next load may come on a
 *  later day, and starts after the day the generator last ran, so today would never be
 *  booked. Ambient, like the run on load. The native sheet does the same on Save. */
async function bookIfDueToday(get: GetState, id: string, saved: Promise<SyncResult>): Promise<void> {
  if (!(await saved).ok) return;
  const today = localToday();
  const item = get().scheduled.find((t) => t.id === id);
  if (!item || occurrencesUpTo(item, today).at(-1) !== today) return;
  await trySync('generateDueScheduled', { today }, { origin: 'ambient' });
}

export const scheduledActions = (set: SetState, get: GetState) => ({
  createScheduled: (input: {
    name: string;
    description?: string | null;
    type?: string;
    amount?: number | null;
    frequency?: string;
    dayOfMonth?: number;
    weekDay?: number;
    accountId: string;
    account?: string;
    fromAccountId?: string;
    from?: string;
    autoPost?: boolean;
    color?: string | null;
    category?: string | null;
    startDate?: string;
    startTime?: string | null;
    endDate?: string | null;
    maxExecutions?: number | null;
    installmentTotal?: number | null;
    ledgerId?: string;
  }): string => {
    const id = newId('sch', { long: false });
    const ledgerId = input.ledgerId ?? 'personal';
    const type = input.type ?? 'expense';
    const frequency = input.frequency ?? 'monthly';
    const dayOfMonth = input.dayOfMonth ?? 1;
    const weekDay = input.weekDay;
    const autoPost = input.autoPost ? 1 : 0;
    const amount = input.amount ?? null;
    const color = input.color ?? null;
    const description = input.description ?? null;
    const accountId = input.accountId;
    const account = input.account ?? '';
    const fromAccountId = input.fromAccountId;
    const category = input.category ?? null;
    const startDate = input.startDate ?? '';
    const startTime = input.startTime ?? null;
    const endDate = input.endDate ?? null;
    const maxExecutions = input.maxExecutions ?? null;
    const installmentTotal = input.installmentTotal ?? null;
    set((s) => ({
      scheduled: [
        ...s.scheduled,
        { id, ledgerId, name: input.name, description, type, amount, frequency, dayOfMonth, weekDay, accountId, account, fromAccountId, from: input.from, autoPost, nextRun: '', lastRun: '', color, category, startDate, startTime, endDate, maxExecutions, installmentTotal, installmentPaid: 0 },
      ],
    }));
    const synced = syncMutation('createScheduled', { id, ledgerId, name: input.name, description, type, amount, frequency, dayOfMonth, weekDay: weekDay ?? null, accountId, fromAccountId: fromAccountId ?? null, autoPost: !!input.autoPost, color, category, startDate, startTime, endDate, maxExecutions, installmentTotal });
    void bookIfDueToday(get, id, synced);
    return id;
  },

  updateScheduled: (
    id: string,
    patch: {
      name?: string;
      description?: string | null;
      amount?: number | null;
      frequency?: string;
      dayOfMonth?: number;
      weekDay?: number;
      accountId?: string;
      fromAccountId?: string | null;
      autoPost?: number;
      color?: string | null;
      category?: string | null;
      startDate?: string;
      startTime?: string | null;
      endDate?: string | null;
      maxExecutions?: number | null;
      installmentTotal?: number | null;
    },
  ): void => {
    set((s) => ({
      scheduled: s.scheduled.map((t) => {
        if (t.id !== id) return t;
        const next: ScheduledTemplate = {
          ...t,
          ...(patch as Omit<typeof patch, 'fromAccountId'>),
          ...('fromAccountId' in patch ? { fromAccountId: patch.fromAccountId ?? undefined } : {}),
        };
        return next;
      }),
    }));
    void bookIfDueToday(get, id, syncMutation('updateScheduled', { id, patch }));
  },

  deleteScheduled: (id: string) => {
    set((s) => {
      const scheduledSkips = { ...s.scheduledSkips };
      delete scheduledSkips[id];
      return { scheduled: s.scheduled.filter((t) => t.id !== id), scheduledSkips };
    });
    return syncMutation('deleteScheduled', { id });
  },

  updateScheduledSplit: (templateId: string, index: number, pct: number) => {
    set((s) => ({
      scheduled: s.scheduled.map((t) =>
        t.id === templateId && t.splits
          ? { ...t, splits: t.splits.map((sp, i) => (i === index ? { ...sp, pct } : sp)) }
          : t,
      ),
    }));
    return syncMutation('updateScheduledSplit', { templateId, index, pct });
  },

  addScheduledSplit: (templateId: string, accountId: string, account: string, pct: number) => {
    set((s) => ({
      scheduled: s.scheduled.map((t) =>
        t.id === templateId ? { ...t, splits: [...(t.splits ?? []), { accountId, account, pct, abs: null, label: '' }] } : t,
      ),
    }));
    return syncMutation('addScheduledSplit', { templateId, accountId, pct });
  },

  removeScheduledSplit: (templateId: string, index: number) => {
    set((s) => ({
      scheduled: s.scheduled.map((t) =>
        t.id === templateId && t.splits ? { ...t, splits: t.splits.filter((_, i) => i !== index) } : t,
      ),
    }));
    return syncMutation('removeScheduledSplit', { templateId, index });
  },

  postScheduled: (templateId: string, date: string) => {
    // The server posts and returns the projected state, so there is nothing to
    // apply optimistically: the occurrence's new entry arrives with the reply.
    // Returned, like the skips below, so the caller can toast only once it
    // resolves ok. `expectOpen`: another tab may have skipped the date meanwhile.
    return syncMutation('postScheduled', { templateId, date, occurrenceDate: date, expectOpen: true });
  },

  skipScheduledOccurrence: (templateId: string, date: string) => {
    set((s) => {
      const dates = s.scheduledSkips[templateId] ?? [];
      if (dates.includes(date)) return s;
      return { scheduledSkips: { ...s.scheduledSkips, [templateId]: [...dates, date].sort() } };
    });
    return syncMutation('skipScheduledOccurrence', { templateId, date });
  },

  unskipScheduledOccurrence: (templateId: string, date: string) => {
    set((s) => {
      const dates = s.scheduledSkips[templateId];
      if (!dates?.includes(date)) return s;
      const left = dates.filter((d) => d !== date);
      const scheduledSkips = { ...s.scheduledSkips };
      if (left.length) scheduledSkips[templateId] = left;
      else delete scheduledSkips[templateId];
      return { scheduledSkips };
    });
    return syncMutation('unskipScheduledOccurrence', { templateId, date });
  },
});
