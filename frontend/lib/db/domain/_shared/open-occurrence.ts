// Whether one date of a scheduled item can still be posted. Asked by every way of
// posting it: Post itself (`postScheduled`), and the Add form filled in from the item,
// which books an ordinary transaction or transfer linked to it. One rule, so neither
// can book a date the other would refuse.
import type { Exec } from '../../core/repo';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import { I18nError } from '@/shared/i18n-error';
import { occurrencesUpTo } from '@/shared/recurrence';
import { getAppState, setAppState } from '../../queries/appState';
import { getScheduled } from '../scheduled/queries';

// Skipped occurrences: app_state 'scheduledSkips', { templateId: [date, …] },
// keys and dates sorted. The native app wrote it first (FinchCore
// `ScheduledSkips`); the web now honours and records it too, so a cancelled
// occurrence stays cancelled instead of being generated again on the next load.
const SKIPS_KEY = 'scheduledSkips';

export async function loadSkips(exec: Exec): Promise<Record<string, string[]>> {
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

export async function saveSkips(exec: Exec, map: Record<string, string[]>): Promise<void> {
  const sorted: Record<string, string[]> = {};
  for (const k of Object.keys(map).sort()) sorted[k] = [...map[k]].sort();
  await setAppState(exec, SKIPS_KEY, JSON.stringify(sorted));
}

/** How many rows a template has booked, pending or confirmed — what an
 *  installment plan has spent. Rows, not distinct occurrences: two posts on the
 *  same day are two payments. */
async function installmentsBooked(exec: Exec, templateId: string): Promise<number> {
  const [r] = await exec('SELECT COUNT(*) AS n FROM entries WHERE source_template_id = ?', [templateId]);
  return Number(r?.n ?? 0);
}

/** Refuses a date of `t` that can't be posted: its plan is finished, or something
 *  posted that date already. With `expectOpen` also one that isn't the item's any more,
 *  or that is skipped. */
export async function refuseUnlessPostable(
  exec: Exec, t: ScheduledTemplate, occurrenceDate: string, { expectOpen = false }: { expectOpen?: boolean } = {},
): Promise<void> {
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
  if (!expectOpen) return;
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

/** What an add says about the scheduled date it fulfils. */
export interface OccurrenceLink {
  sourceTemplateId?: string | null;
  /** Its due date; left out, the transaction's own. */
  occurrenceDate?: string | null;
  /** Check that the date is still open, as Post does. The web's form always asks for
   *  it. Without it nothing is checked: an entry may be linked to a date by hand. */
  expectOpen?: boolean;
}

/** The same check for an add that is linked to a scheduled date: `accountId` is where
 *  it books, which has to be in the item's ledger. In the write that books it, so of
 *  two that ask at the same time the second is refused. */
export async function refuseUnlessOpen(
  exec: Exec, { sourceTemplateId, occurrenceDate, expectOpen, date, accountId }: OccurrenceLink & { date: string; accountId?: string },
): Promise<void> {
  if (!expectOpen || !sourceTemplateId) return;
  const t = await getScheduled(exec, sourceTemplateId);
  if (!t) throw new I18nError('error.notFound.template', {}, 'Template not found');
  if (accountId !== undefined) {
    const [account] = await exec('SELECT ledger_id FROM accounts WHERE id = ?', [accountId]);
    if (account && String(account.ledger_id) !== t.ledgerId) {
      throw new I18nError('error.invalidArgs', {}, 'The account is in another ledger than the scheduled item');
    }
  }
  await refuseUnlessPostable(exec, t, occurrenceDate ?? date, { expectOpen });
}
