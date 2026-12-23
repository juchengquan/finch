import type { Exec, Row } from '../../core/repo';
import type { ActionName, Args } from '../_args';
import { I18nError } from '@/lib/i18n-error';
import { newId } from '../_shared/ids';
import { nowIso } from '../_shared/clock';
import { txTouches } from '../_shared/tx-touches';
import { postSingle } from '../_shared/post-helpers';
import { postTransfer, postSimple, postEntry, type EntryStatus, type LegInput } from '../../core/entries';
import { resolveCounterpartyIdByName } from '../counterparties/queries';
import { occurrencesUpTo } from '@/lib/recurrence';
import { bookedShares } from '@/lib/scheduled-shares';
import type { ScheduledTemplate } from '@/lib/store';
import { parseInstallmentTotal } from '@/lib/installment';
import { invalidateRollover, type Touched } from '@/lib/budgets/rollover';
import {
  createScheduled as qCreateScheduled,
  updateScheduled as qUpdateScheduled,
  deleteScheduled as qDeleteScheduled,
  addScheduledSplit as qAddScheduledSplit,
  removeScheduledSplit as qRemoveScheduledSplit,
  getScheduled as qGetScheduled,
  type ScheduledPatch,
} from './queries';
import { withTrimmedName } from '../_shared/trimmed-name';
import { resolveTemplateLedger } from './_helpers';
import { isYMD, loadFloor, recordRefused, recordRun } from './auto-post-mark';
import { getAppState, setAppState } from '../../queries/appState';
import { deleteTransactionsWhole } from '../transactions/mutations';
import { resolveEntryRef } from '../../core/entries';
import type { MutationOutcome } from '../../core/locked-entries';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void | MutationOutcome>;

const str = (v: unknown) => String(v);

// start_time is 'HH:mm' or NULL (unspecified). The form sends '' to clear it,
// so an empty value normalizes to NULL rather than being stored as ''. Anything
// else is refused: the column is shared with the native app, which parses it as
// a time of day.
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const startTimeOrNull = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).trim();
  if (!s) return null;
  if (!HHMM.test(s)) throw new I18nError('error.scheduled.timeFormat', {}, 'startTime must be HH:mm');
  return s;
};

// start_date is a DATE. Old web builds stored the whole datetime-local value
// ('2026-06-03T18:45') there; the time now belongs to start_time, so only the
// date part is kept. Otherwise clearing start_time would not stick: the form
// falls back to the time still embedded in start_date.
const datePart = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).trim();
  return s ? s.slice(0, 10) : null;
};

// The time a posting carries: an explicitly requested one, else the template's
// intended time-of-day, else the moment it fires.
//
// Never null, and that is the point: an entry with a NULL time sinks to the BOTTOM
// of its day, since the feed orders by `date DESC, time DESC` and SQLite sorts NULLs
// last. `explicit` is what keeps it deterministic — the app omits it and gets the
// firing moment, the parity fixture pins it, exactly as `date` already works.
function postingTime(explicit?: string, templateTime?: string | null): string {
  if (explicit) return explicit;
  // The template's intended time-of-day, shared with the native app.
  if (templateTime) return templateTime.slice(0, 5);
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// One generated occurrence's post; whether it was refused for want of an
// exchange rate. Skipped, not thrown: rates are per day, so the template's other
// occurrences may still post, and this one stays unposted and so still due —
// posting it by hand says why. The refusal comes from the leg conversion, before
// anything is written. Mirrors the native `Scheduled.materializeDue`.
async function refusedForNoRate(post: () => Promise<unknown>): Promise<boolean> {
  try {
    await post();
    return false;
  } catch (e) {
    if (!(e instanceof I18nError && e.code === 'error.fx.noRate')) throw e;
    return true;
  }
}

// Skipped occurrences: app_state 'scheduledSkips', { templateId: [date, …] },
// keys and dates sorted. The native app wrote it first (FinchCore
// `ScheduledSkips`); the web now honours and records it too, so a cancelled
// occurrence stays cancelled instead of being generated again on the next load.
const SKIPS_KEY = 'scheduledSkips';

async function loadSkips(exec: Exec): Promise<Record<string, string[]>> {
  const raw = await getAppState(exec, SKIPS_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    // Sanitize like the projection does: a stored {"x": 5} or [1, null] must not
    // reach `.includes` / spread as if it were a list of dates.
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) out[k] = v.filter((d): d is string => typeof d === 'string');
    }
    return out;
  } catch {
    return {}; // a malformed blob must not stop generation
  }
}

async function saveSkips(exec: Exec, map: Record<string, string[]>): Promise<void> {
  const sorted: Record<string, string[]> = {};
  for (const k of Object.keys(map).sort()) sorted[k] = [...map[k]].sort();
  await setAppState(exec, SKIPS_KEY, JSON.stringify(sorted));
}

function templateOf(r: Row): ScheduledTemplate {
  return {
    startDate: r.start_date == null ? undefined : String(r.start_date),
    nextRun: String(r.next_run ?? ''),
    endDate: r.end_date == null ? null : String(r.end_date),
    frequency: String(r.frequency),
    dayOfMonth: Number(r.day_of_month ?? 1),
    weekDay: r.day_of_week == null ? undefined : Number(r.day_of_week),
  } as ScheduledTemplate;
}

// Record a skip for one occurrence, when there is one to record: the template
// exists, the date is one of its occurrences, and no row fulfils it.
// FinchCore `Scheduled.skip` with its "nothing to skip" refusals as no-ops.
async function skipIfOccurrence(exec: Exec, templateId: string, date: string): Promise<void> {
  const [t] = await exec('SELECT * FROM scheduled_templates WHERE id = ?', [templateId]);
  if (!t) return;
  if (occurrencesUpTo(templateOf(t), date).at(-1) !== date) return;
  const [{ n }] = await exec(
    'SELECT COUNT(*) AS n FROM entries WHERE source_template_id = ? AND COALESCE(occurrence_date, date) = ?',
    [templateId, date],
  );
  if (Number(n) > 0) return;
  const skips = await loadSkips(exec);
  const dates = new Set(skips[templateId] ?? []);
  if (dates.has(date)) return;
  dates.add(date);
  skips[templateId] = [...dates];
  await saveSkips(exec, skips);
}

/** How many rows a template has booked, pending or confirmed — what an
 *  installment plan has spent. Rows, not distinct occurrences: two posts on the
 *  same day are two payments. */
async function installmentsBooked(exec: Exec, templateId: string): Promise<number> {
  const [r] = await exec('SELECT COUNT(*) AS n FROM entries WHERE source_template_id = ?', [templateId]);
  return Number(r?.n ?? 0);
}

/** Delete transactions and count the scheduled occurrences they fulfilled as
 *  skipped, so the generator doesn't post them again on the next load (it used
 *  to: cancel deleted the pending row, the next load re-created it). Only an
 *  occurrence dated on or before `today`; one posted early and deleted goes
 *  back to upcoming. Same as FinchCore `Scheduled.deleteSkippingOccurrence`.
 *  Gives back how many were there to delete. */
async function deleteSkippingOccurrences(exec: Exec, ids: readonly string[], today: string): Promise<number> {
  const fulfilled: Row[] = [];
  for (const id of ids) {
    const ref = await resolveEntryRef(exec, id);
    if (!ref) continue;
    fulfilled.push(...await exec(
      `SELECT source_template_id AS t, COALESCE(occurrence_date, date) AS d
         FROM entries WHERE id = ? AND source_template_id IS NOT NULL`,
      [ref.entryId],
    ));
  }
  const count = await deleteTransactionsWhole(exec, ids);
  // After the last one: an occurrence is skipped once nothing is booked for it.
  for (const o of fulfilled) {
    if (String(o.d) <= today) await skipIfOccurrence(exec, String(o.t), String(o.d));
  }
  return count;
}

export const handlers = {
  deleteTransactionSkippingOccurrence: async (exec, args: Args['deleteTransactionSkippingOccurrence']) => {
    const today = str(args.today ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) {
      throw new I18nError('error.invalidArgs', {}, 'deleteTransactionSkippingOccurrence requires today as YYYY-MM-DD');
    }
    await deleteSkippingOccurrences(exec, [str(args.id)], today);
  },
  // The rows picked on the Transactions page, in one write: the server wraps every
  // action in a transaction, so a refusal leaves all of them.
  deleteTransactions: async (exec, args: Args['deleteTransactions']) => {
    const today = str(args.today ?? '');
    if (!Array.isArray(args.ids) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) {
      throw new I18nError('error.invalidArgs', {}, 'deleteTransactions requires ids as a list and today as YYYY-MM-DD');
    }
    return { skippedLocked: 0, count: await deleteSkippingOccurrences(exec, args.ids.map(str), today) };
  },
  createScheduled: async (exec, args: Args['createScheduled']) => {
    const name = str(args.name).trim();
    if (!name) throw new I18nError('error.required.templateName', {}, 'Template name is required');
    const type = str(args.type || 'expense');
    if (!['income', 'expense', 'transfer'].includes(type)) throw new I18nError('error.account.splitTypeUnknown', { type }, `Unknown type "${type}"`);
    const frequency = str(args.frequency || 'monthly');
    if (!['once', 'daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'].includes(frequency)) {
      throw new I18nError('error.account.splitFreqUnknown', { freq: frequency }, `Unknown frequency "${frequency}"`);
    }
    const accountId = str(args.accountId ?? '').trim();
    if (!accountId) throw new I18nError('error.required.account', {}, 'An account is required');
    await qCreateScheduled(exec, {
      id: str(args.id || newId('sch')),
      ledgerId: str(args.ledgerId || 'personal'),
      name,
      description: args.description ? str(args.description).trim() : null,
      type,
      amount: args.amount == null || args.amount === '' ? null : Number(args.amount),
      frequency,
      dayOfMonth: Number(args.dayOfMonth) || 1,
      weekDay: args.weekDay != null ? Number(args.weekDay) : null,
      accountId,
      fromAccountId: type === 'transfer' && args.fromAccountId ? str(args.fromAccountId).trim() : null,
      autoPost: args.autoPost ? 1 : 0,
      color: args.color ? str(args.color) : null,
      category: args.category ? str(args.category) : null,
      startDate: args.startDate ? str(args.startDate) : new Date().toISOString().slice(0, 10),
      startTime: startTimeOrNull(args.startTime),
      endDate: args.endDate ? str(args.endDate) : null,
      maxExecutions: args.maxExecutions != null ? Number(args.maxExecutions) : null,
      installmentTotal: parseInstallmentTotal(args.installmentTotal),
    });
  },
  updateScheduled: async (exec, args: Args['updateScheduled']) => {
    const patch = withTrimmedName(args.patch as (ScheduledPatch & { installmentTotal?: unknown }) | undefined);
    if (patch.name !== undefined && !str(patch.name).trim()) throw new I18nError('error.required.templateName', {}, 'Template name is required');
    if (patch.accountId !== undefined) {
      const accountId = str(patch.accountId).trim();
      if (!accountId) throw new I18nError('error.required.account', {}, 'An account is required');
      patch.accountId = accountId;
    }
    if ('fromAccountId' in patch) {
      patch.fromAccountId = patch.fromAccountId == null ? null : str(patch.fromAccountId).trim() || null;
    }
    if ('installmentTotal' in patch) {
      patch.installmentTotal = parseInstallmentTotal(patch.installmentTotal);
    }
    if (patch.startDate !== undefined) patch.startDate = datePart(patch.startDate) ?? undefined;
    if ('startTime' in patch) {
      patch.startTime = startTimeOrNull(patch.startTime);
      // A legacy start_date carried the time; strip it when start_time changes
      // without an explicit new date, so a cleared time cannot come back.
      if (patch.startDate === undefined) {
        const [row] = await exec('SELECT start_date FROM scheduled_templates WHERE id = ?', [str(args.id)]);
        if (row?.start_date != null) patch.startDate = String(row.start_date).slice(0, 10);
      }
    }
    await qUpdateScheduled(exec, str(args.id), patch);
  },
  deleteScheduled: async (exec, args: Args['deleteScheduled']) => {
    const id = str(args.id);
    await qDeleteScheduled(exec, id);
    // The template's skip list goes with it (FinchCore `Scheduled.delete`
    // removes the key too); a later template reusing the id must not inherit it.
    const skips = await loadSkips(exec);
    if (skips[id] !== undefined) {
      delete skips[id];
      await saveSkips(exec, skips);
    }
  },
  addScheduledSplit: async (exec, args: Args['addScheduledSplit']) => {
    const accountId = str(args.accountId).trim();
    if (!accountId) throw new I18nError('error.required.splitAccount', {}, 'A split needs an account');
    await qAddScheduledSplit(exec, str(args.templateId), accountId, Number(args.pct) || 0);
  },
  updateScheduledSplit: async (exec, args: Args['updateScheduledSplit']) => {
    await exec(
      `UPDATE scheduled_splits SET amount_pct = ?
        WHERE id = (SELECT id FROM scheduled_splits WHERE template_id = ? ORDER BY sort_order LIMIT 1 OFFSET ?)`,
      [Number(args.pct), str(args.templateId), Number(args.index)],
    );
  },
  removeScheduledSplit: (exec, args: Args['removeScheduledSplit']) =>
    qRemoveScheduledSplit(exec, str(args.templateId), Number(args.index)),
  postScheduled: async (exec, args: Args['postScheduled']) => {
    const templateId = str(args.templateId);
    const t = await qGetScheduled(exec, templateId);
    if (!t) throw new I18nError('error.notFound.template', {}, 'Template not found');
    const ledgerId = await resolveTemplateLedger(exec, templateId);
    // Every row booked spends the plan, pending ones too: an auto-posted payment
    // waiting to be confirmed is a payment. `installmentPaid` counts confirmed rows
    // only (it is the "3 of 12 paid" figure), so a plan of 3 with 3 pending rows
    // took a fourth. Mirrors FinchCore `Scheduled.installmentsBooked`.
    if (t.installmentTotal != null && (await installmentsBooked(exec, t.id)) >= t.installmentTotal) {
      throw new I18nError(
        'error.scheduled.installmentDone',
        { name: t.name, total: t.installmentTotal },
        `"${t.name}" has finished its ${t.installmentTotal}-payment plan`,
      );
    }
    // Explicit date wins; otherwise today (unchanged legacy behaviour). The
    // occurrence defaults to the posting date, so a plain post still resolves
    // its own cell.
    const date = args.date ? str(args.date) : new Date().toISOString().slice(0, 10);
    const occurrenceDate = args.occurrenceDate ? str(args.occurrenceDate) : date;
    // One occurrence posts once. The UI can double-fire (a second click before
    // the first reply), and resolution keys on occurrenceDate ?? date, so this
    // is the same "already posted" test the skip handler uses.
    const [posted] = await exec(
      'SELECT COUNT(*) AS n FROM entries WHERE source_template_id = ? AND COALESCE(occurrence_date, date) = ?',
      [t.id, occurrenceDate],
    );
    if (Number(posted?.n ?? 0) > 0) {
      throw new I18nError(
        'error.scheduled.alreadyPosted',
        { name: t.name, date: occurrenceDate },
        `"${t.name}" was already posted for ${occurrenceDate}`,
      );
    }
    if (args.expectOpen) {
      if (occurrencesUpTo(t, occurrenceDate).at(-1) !== occurrenceDate) {
        throw new I18nError(
          'error.scheduled.notAnOccurrence',
          { name: t.name, date: occurrenceDate },
          `${occurrenceDate} is not an occurrence of "${t.name}"`,
        );
      }
      if ((await loadSkips(exec))[t.id]?.includes(occurrenceDate)) {
        throw new I18nError(
          'error.scheduled.skipped',
          { name: t.name, date: occurrenceDate },
          `"${t.name}" is skipped on ${occurrenceDate}`,
        );
      }
    }
    const desc = t.description || t.name;
    const postTime = postingTime(args.time ? str(args.time) : undefined, t.startTime);

    if (t.amount == null) throw new I18nError('error.scheduled.variableAmount', { name: t.name }, `"${t.name}" has a variable amount — add it manually`);

    if (t.type === 'transfer') {
      if (!t.fromAccountId || !t.accountId) throw new I18nError('error.scheduled.missingAccount', { name: t.name }, `"${t.name}" is missing an account`);
      await postTransfer(exec, {
        fromAccountId: t.fromAccountId,
        toAccountId: t.accountId,
        fromAmount: Math.abs(Number(t.amount)),
        date,
        time: postTime,
        note: desc,
        sourceTemplateId: t.id,
        occurrenceDate,
      });
      return;
    }
    const sign = t.type === 'income' ? 1 : -1;

    if (t.type === 'income' && t.splits?.length) {
      // ONE transaction with an account leg per split — the same shape the Add
      // sheet produces for a split payment (mirrors ios/.../Scheduled.swift). This
      // used to call postSingle once per split, so a salary paid into two accounts
      // became two unrelated transactions while the identical split entered by
      // hand became one.
      //
      // A single entry has a single `description`, so each split's own
      // `description` has no per-row home any more. It is carried onto that leg's
      // `memo` instead of being dropped — reproducing EXACTLY the string the old
      // per-split loop used to stamp as that row's own `description`
      // (`${desc} · ${sp.label}`), so an existing split template looks unchanged
      // in the feed after this ships. `memo ?? description` is what the
      // projection shows, so a split with no label gets no memo at all (falls
      // through to the entry's own description) rather than a dangling " · " or
      // a redundant duplicate.
      const legs: LegInput[] = bookedShares(t).map(({ accountId, amount, label }) =>
        ({ accountId, amount, memo: label ? `${desc} · ${label}` : null }));
      if (!legs.length) throw new I18nError('error.scheduled.noSplits', { name: t.name }, `No split amounts to post for "${t.name}"`);
      await postEntry(exec, {
        ledgerId, date, time: postTime, description: desc, kind: 'income',
        legs, autoBalanceCategoryId: t.category ?? null,
        sourceTemplateId: t.id, occurrenceDate,
      });
      return;
    }

    const { entryId } = await postSingle(exec, ledgerId, t.accountId, sign * t.amount, desc, date, t.id, t.category ?? null, occurrenceDate, postTime);
    await invalidateRollover(exec, [await txTouches(exec, entryId)]);
  },
  // Skip ONE occurrence: it stops being due, is not generated and the caps do
  // not count it. Refuses a date that is not an occurrence of this template, and
  // one already posted (that money has moved; skipping it would only hide the
  // record of it). Skipping twice is a no-op. Mirrors FinchCore `Scheduled.skip`.
  skipScheduledOccurrence: async (exec, args: Args['skipScheduledOccurrence']) => {
    const templateId = str(args.templateId);
    const date = str(args.date);
    const [t] = await exec('SELECT * FROM scheduled_templates WHERE id = ?', [templateId]);
    if (!t) throw new I18nError('error.notFound.template', {}, 'Template not found');
    const name = String(t.name ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || occurrencesUpTo(templateOf(t), date).at(-1) !== date) {
      throw new I18nError(
        'error.scheduled.notAnOccurrence',
        { name, date },
        `${date} is not an occurrence of "${name}"`,
      );
    }
    const [posted] = await exec(
      'SELECT COUNT(*) AS n FROM entries WHERE source_template_id = ? AND COALESCE(occurrence_date, date) = ?',
      [templateId, date],
    );
    if (Number(posted?.n ?? 0) > 0) {
      throw new I18nError(
        'error.scheduled.skipAlreadyPosted',
        { name, date },
        `"${name}" was already posted for ${date}`,
      );
    }
    const skips = await loadSkips(exec);
    const dates = new Set(skips[templateId] ?? []);
    if (!dates.has(date)) {
      dates.add(date);
      skips[templateId] = [...dates];
      await saveSkips(exec, skips);
    }
  },
  // Undo a skip: the occurrence is due again. Un-skipping one that isn't
  // skipped is a no-op, so a stale button can't fail. The template key goes
  // when its last date does. Mirrors FinchCore `Scheduled.unskip`.
  unskipScheduledOccurrence: async (exec, args: Args['unskipScheduledOccurrence']) => {
    const templateId = str(args.templateId);
    const date = str(args.date);
    const skips = await loadSkips(exec);
    const dates = skips[templateId];
    if (!dates?.includes(date)) return;
    const left = dates.filter((d) => d !== date);
    if (left.length) skips[templateId] = left;
    else delete skips[templateId];
    await saveSkips(exec, skips);
  },
  // Books what has fallen due since the last run, on either app: never a date before
  // the stored mark (`auto-post-mark.ts`), which this run then moves to `today`. So
  // a changed day or start, or a ledger the native app already settled, books
  // nothing old. A ledger with no mark is caught up from each template's start.
  //
  // A date refused here (no exchange rate) does not hold the mark back, so it isn't
  // tried again. It is written down (`recordRefused`) and the Scheduled page names it
  // until it is posted by hand or skipped. Mirrors FinchCore's `generateDue`.
  generateDueScheduled: async (exec, args: Args['generateDueScheduled']) => {
    const today = args.today ? str(args.today) : new Date().toISOString().slice(0, 10);
    const explicitTime = args.time ? str(args.time) : undefined;
    const rows = await exec('SELECT * FROM scheduled_templates WHERE is_active = 1');
    const skips = await loadSkips(exec);
    const floor = await loadFloor(exec, today);
    const ts = nowIso();
    const refused: Record<string, string[]> = {};
    for (const r of rows) {
      // Each template in its own SAVEPOINT: one that throws (only imported data can
      // hold one, e.g. a transfer from an account to itself) rolls back its own rows
      // and is passed over, instead of failing the sweep — every other template's
      // rows with it, on every load. Mirrors the native `Scheduled.materializeDue`.
      const sp = `gd_${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
      await exec(`SAVEPOINT ${sp}`);
      try {
        const templateTime = r.start_time == null ? null : String(r.start_time);
        const without = await generateDueForTemplate(exec, r, { today, floor }, postingTime(explicitTime, templateTime), ts, skips[String(r.id)] ?? []);
        await exec(`RELEASE ${sp}`);
        if (without.length) refused[String(r.id)] = without;
      } catch {
        await exec(`ROLLBACK TO ${sp}`);
        await exec(`RELEASE ${sp}`);
      }
    }
    // What this run booked (all stamped `ts`) may fall in a budget period that has
    // closed (#1063). A pending row counts once it is confirmed, which does this itself.
    const booked = await exec(
      "SELECT id FROM entries WHERE source_template_id IS NOT NULL AND created_at = ? AND status = 'confirmed'",
      [ts],
    );
    const touched: (Touched | null)[] = [];
    for (const e of booked) touched.push(await txTouches(exec, String(e.id)));
    await invalidateRollover(exec, touched);
    if (!isYMD(today)) return;
    await recordRun(exec, today, floor);
    await recordRefused(exec, refused, skips);
  },
} satisfies Partial<{ [K in ActionName]: Handler<K> }>;

// One template row's due occurrences from `floor` (null = its start) through `today`,
// posted; the ones without an exchange rate are returned. `generateDueScheduled` runs it.
async function generateDueForTemplate(
  exec: Exec, r: Row, { today, floor }: { today: string; floor: string | null }, genTime: string, ts: string, skipped: string[],
): Promise<string[]> {
  const type = String(r.kind);
  if (r.amount == null) return [];
  if (Number(r.splits_enabled)) return [];
  if (type === 'transfer' && r.from_account_id == null) return [];

  // Skipped occurrences leave the list before the caps below, so they spend
  // none of them: a skip is not an execution (FinchCore `dueOccurrences`).
  const skippedSet = new Set(skipped);
  let dates = occurrencesUpTo(templateOf(r), today)
    .filter((d) => !skippedSet.has(d) && (floor === null || d >= floor));
  if (!dates.length) return [];

  // Resolution keys on occurrenceDate ?? date (see Resolvers), so "already
  // posted" must key on the same coalesce — not the raw posting date —
  // or an occurrence posted under a different transaction date (e.g. paid
  // late) is not recognised and gets regenerated as a duplicate.
  const existing = await exec(
    'SELECT COALESCE(occurrence_date, date) AS date FROM entries WHERE source_template_id = ?',
    [String(r.id)],
  );
  const have = new Set(existing.map((e) => String(e.date)));
  dates = dates.filter((d) => !have.has(d));
  const max = r.max_executions == null ? null : Number(r.max_executions);
  if (max != null) dates = dates.slice(0, Math.max(0, max - have.size));
  const installmentTotal = r.installment_total == null ? null : Number(r.installment_total);
  if (installmentTotal != null) dates = dates.slice(0, Math.max(0, installmentTotal - have.size));
  if (!dates.length) return [];

  const ledgerId = String(r.ledger_id);
  const acctId = String(r.account_id);
  const description = String(r.description ?? r.name ?? '');
  const refused: string[] = [];
  // auto_post=1 books the occurrence confirmed (balances move at once);
  // auto_post=0 materializes it as a pending row for the user to confirm.
  const status: EntryStatus = Number(r.auto_post) ? 'confirmed' : 'pending';

  if (type === 'transfer') {
    const fromAccountId = String(r.from_account_id);
    const fromAmount = Math.abs(Number(r.amount));
    const sourceTemplateId = String(r.id);
    for (const date of dates) {
      if (await refusedForNoRate(() => postTransfer(exec, {
        fromAccountId, toAccountId: acctId, fromAmount, date, time: genTime,
        note: description || null, status, sourceTemplateId, occurrenceDate: date, timestamp: ts,
      }))) refused.push(date);
    }
    return refused;
  }

  const amount = (type === 'income' ? 1 : -1) * Number(r.amount);
  const categoryId = r.category_id == null ? null : String(r.category_id);
  const cpId = await resolveCounterpartyIdByName(exec, description);
  for (const date of dates) {
    if (await refusedForNoRate(() => postSimple(exec, {
      ledgerId, accountId: acctId, date, time: genTime,
      amount, description, categoryId,
      kind: type === 'income' ? 'income' : 'expense',
      status,
      sourceTemplateId: String(r.id),
      occurrenceDate: date,
      counterpartyId: cpId,
      timestamp: ts,
    }))) refused.push(date);
  }
  return refused;
}
