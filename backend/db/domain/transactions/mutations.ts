import type { Exec } from '../../core/repo';
import type { ActionName, Args } from '@/shared/api/actions';
import { I18nError } from '@/shared/i18n-error';
import { withDedupMessage } from '../_shared/with-dedup-message';
import { txTouches } from '../_shared/tx-touches';
import { deferAttachmentCleanup } from '../_shared/attachment-cleanup';
import { invalidateRollover, type Touched } from '@/backend/budgets/rollover';
import {
  addTransaction as qAddTransaction,
  updateTransaction as qUpdateTransaction,
  confirmTransaction as qConfirmTransaction,
  confirmPendingWithMerchant as qConfirmPendingWithMerchant,
} from './queries';
import type { AddInput } from '@/shared/types/transactions';
import {
  getAttachmentFile,
  deleteAttachment,
} from '../attachments/queries';
import {
  deleteEntry,
  postAdjustment,
  rebuildEntry,
  resolveEntryRef,
  recomputeAccountFromPostings,
  interledgerPair,
  type LegInput,
  SPENDING_CATEGORY_LEGS_SQL,
} from '../../core/entries';
import type { MutationOutcome } from '../../core/locked-entries';
import { roundSum, roundToMinorUnits, sameStoredAmount } from '@/shared/round';
import { halfMinorUnit } from '@/shared/currency';
import { nowIso } from '../_shared/clock';
import { checkAmount, checkDate, checkTime, isCalendarDate, isTimeOfDay } from '../_shared/accepted';
import { alreadyAdded } from '../_shared/caller-id';
import { refuseUnlessOpen } from '../_shared/open-occurrence';
import { ensureTags } from '../_shared/new-tags';
import { undoable } from '../_app/undo-delete';
import { keepPickedMerchant } from '../_shared/picked-merchant';
import { allocateByLargestRemainder, isSplitPart, splitSumOutOfTolerance } from '@/shared/split-allocation';

type Handler<A extends ActionName> = (exec: Exec, args: Args[A]) => Promise<void | MutationOutcome>;

const str = (v: unknown) => String(v);

/** A cross-ledger half is one side of a pair: a generic edit of it would
 *  rewrite one book and leave the other saying something else (each half
 *  balances alone, so the audit would not even catch it). The pair has its own
 *  action, which changes both halves together (#951). */
async function refuseInterledgerEdit(exec: Exec, id: string): Promise<void> {
  const ref = await resolveEntryRef(exec, id);
  if (!ref) return;
  const [row] = await exec('SELECT kind FROM entries WHERE id = ?', [ref.entryId]);
  if (row && String(row.kind) === 'interledger') {
    throw new I18nError(
      'error.interledger.editAsPair',
      {},
      'This is one half of a transfer between ledgers. Edit it from the Transfers page.',
    );
  }
}

/** A budget period that closed without this transaction counts it from now on. */
async function invalidateForEntry(exec: Exec, id: string): Promise<void> {
  await invalidateRollover(exec, [await txTouches(exec, id)]);
}

/**
 * Delete transactions, each named by one of its rows or its entry, and give back how
 * many were still there. A transaction goes whole, whichever leg names it. Half of a
 * transfer between ledgers takes the other half along, or the survivor would claim
 * money came from nowhere (#951). A member of a grouped purchase is an ordinary entry:
 * only it goes (Decision 19), and deleteEntry clears the link when one is left
 * (Decision 20).
 *
 * Balances and budget carry-overs are worked out once, after the last one.
 *
 * Only inside `undoable`, which has read what goes, and sees to the receipts' files.
 */
export async function deleteTransactionsWhole(exec: Exec, ids: readonly string[]): Promise<number> {
  const touched: (Touched | null)[] = [];
  const accounts = new Set<string>();
  let count = 0;
  for (const id of ids) {
    const ref = await resolveEntryRef(exec, id);
    if (!ref) continue;
    count += 1;
    const pair = await interledgerPair(exec, ref.entryId);
    for (const entryId of pair.length ? pair : [ref.entryId]) {
      touched.push(await txTouches(exec, entryId));
      await deleteEntry(exec, entryId, { deferRecompute: accounts });
    }
  }
  for (const id of accounts) await recomputeAccountFromPostings(exec, id);
  await invalidateRollover(exec, touched);
  return count;
}

export const handlers = {
  addTransaction: async (exec, { newTags, splits: parts, ...args }: Args['addTransaction']) => {
    const splits = parts?.length ? parts : undefined;
    // What a rule sees of a split is its first part, as on iOS.
    const categoryId = splits ? splits[0].categoryId : args.categoryId ?? null;
    // Before the comparison below, which needs their ids; a refusal takes them back.
    const tagIds = [...new Set([...(args.tagIds ?? []), ...await ensureTags(exec, args.ledgerId, newTags)])];
    const said = {
      legs: args.accounts?.length
        ? args.accounts
        : [{ accountId: args.accountId, amount: args.amount, currency: args.currency }],
      date: args.date, time: args.time, note: args.note, status: args.status, merchant: args.merchant,
      kind: args.kind ?? (args.amount > 0 ? 'income' : 'expense'), categoryId, tagIds, splits,
      refundOf: args.refundedTransactionId ? (await resolveEntryRef(exec, args.refundedTransactionId))?.entryId : undefined,
      scheduled: args.sourceTemplateId ? { templateId: args.sourceTemplateId, date: args.occurrenceDate ?? args.date } : undefined,
    };
    if (await alreadyAdded(exec, args.id, said)) return { skippedLocked: 0, entryId: args.id };
    checkDate(args.date);
    checkTime(args.time);
    if (args.occurrenceDate != null) checkDate(args.occurrenceDate);
    // Several accounts are all in one ledger (`postEntry`), so the first tells.
    await refuseUnlessOpen(exec, { ...args, accountId: args.accountId ?? args.accounts?.[0]?.accountId });
    if (splits && args.accounts?.length) {
      throw new I18nError('error.split.multiAccount', {}, 'A purchase paid from several accounts takes a single category');
    }
    await keepPickedMerchant(exec, args.merchant, args);
    const id = await withDedupMessage(() => qAddTransaction(exec, { ...args, categoryId, tagIds } as unknown as AddInput));
    // Over what a rule made of its category: the person said how it is divided. In the
    // same write, so a split that doesn't add up takes the transaction back with it.
    if (splits) {
      await handlers.setTransactionSplits(exec, {
        id, splits: splits.map((part) => ({ categoryId: part.categoryId, amount: part.amount, description: part.description ?? null })),
      });
    }
    // In the same write, so it doesn't depend on the client knowing the new id
    // (it doesn't: it mints its own, and a follow-up setCleared matched nothing).
    if (args.cleared === true) {
      const ref = await resolveEntryRef(exec, id);
      if (ref) {
        await exec(
          "UPDATE postings SET cleared_at = datetime('now') WHERE entry_id = ? AND account_id IS NOT NULL",
          [ref.entryId],
        );
      }
    }
    await invalidateForEntry(exec, id);
    // Hand the entry id back so a follow-up write (a receipt upload) can name
    // the row that was just created: the client's optimistic id is its own and
    // never reaches the server.
    return { skippedLocked: 0, entryId: id };
  },
  adjustAccountBalance: async (exec, args: Args['adjustAccountBalance']) => {
    const accountId = str(args.accountId);
    const date = args.date ? str(args.date) : new Date().toISOString().slice(0, 10);
    // The amount isn't said: it was worked out from the balance of that moment.
    if (await alreadyAdded(exec, args.id, { legs: [{ accountId }], date, time: args.time, note: args.note, kind: 'adjustment' })) {
      return { skippedLocked: 0, entryId: args.id };
    }
    checkDate(date);
    if (args.time) checkTime(args.time);
    const target = Number(args.targetBalance);
    if (!Number.isFinite(target)) throw new I18nError('error.adjust.targetRequired', {}, 'Enter a target balance');
    const [acct] = await exec('SELECT ledger_id, currency, current_balance FROM accounts WHERE id = ?', [accountId]);
    if (!acct) throw new I18nError('error.notFound.account', {}, 'Account not found');
    checkAmount(target, String(acct.currency), { zero: true });
    // In the account's currency, to its own precision (#926).
    const delta = roundToMinorUnits(target - Number(acct.current_balance), String(acct.currency));
    const source = args.source === 'reconcile' ? 'reconcile' : 'manual';
    const booked = await postAdjustment(exec, {
      id: args.id,
      ledgerId: String(acct.ledger_id),
      accountId,
      delta,
      date,
      time: args.time ? str(args.time) : undefined,
      note: args.note ? str(args.note) : undefined,
      source,
    });
    // Only a caller that chose the id asks for it back.
    return args.id && booked ? { skippedLocked: 0, entryId: booked.entryId } : undefined;
  },
  updateTransaction: async (exec, args: Args['updateTransaction']) => {
    const id = str(args.id);
    await refuseInterledgerEdit(exec, id);
    const before = await txTouches(exec, id);
    // Wrapped like the add path: editing an entry into an exact duplicate of
    // another trips the UNIQUE dedup index, and that should read as "this looks
    // like a duplicate", not as a raw SQLite constraint error.
    const { oldAccountId } = await withDedupMessage(() =>
      qUpdateTransaction(exec, id, args.patch as Parameters<typeof qUpdateTransaction>[2]));
    if (oldAccountId) {
      await recomputeAccountFromPostings(exec, oldAccountId);
    }
    await invalidateRollover(exec, [before, await txTouches(exec, id)]);
    return;
  },
  setCleared: async (exec, args: Args['setCleared']) => {
    const id = str(args.id);
    const cleared = args.cleared === true;
    const ref = await resolveEntryRef(exec, id);
    const postingId = ref?.postingId ?? id;
    await exec(
      cleared
        ? "UPDATE postings SET cleared_at = datetime('now') WHERE id = ?"
        : 'UPDATE postings SET cleared_at = NULL WHERE id = ?',
      [postingId],
    );
    return;
  },
  setReviewed: async (exec, args: Args['setReviewed']) => {
    const id = str(args.id);
    const reviewed = args.reviewed === true;
    const ref = await resolveEntryRef(exec, id);
    const entryId = ref?.entryId ?? id;
    await exec(
      reviewed
        ? "UPDATE entries SET reviewed_at = datetime('now') WHERE id = ?"
        : 'UPDATE entries SET reviewed_at = NULL WHERE id = ?',
      [entryId],
    );
    return;
  },
  markAllReviewed: async (exec, args: Args['markAllReviewed']) => {
    const ledgerId = str(args.ledgerId || 'personal');
    const accountId = args.accountId ? str(args.accountId) : null;
    if (args.entryIds !== undefined) {
      // Never "no list, so everything": what is named is all that is marked.
      if (!Array.isArray(args.entryIds)) {
        throw new I18nError('error.invalidArgs', {}, 'markAllReviewed takes entryIds as a list');
      }
      await exec(
        `UPDATE entries SET reviewed_at = datetime('now')
          WHERE ledger_id = ? AND reviewed_at IS NULL AND status = 'confirmed'
            AND id IN (SELECT value FROM json_each(?))`,
        [ledgerId, JSON.stringify(args.entryIds.map(str))],
      );
    } else if (accountId) {
      await exec(
        `UPDATE entries SET reviewed_at = datetime('now')
          WHERE ledger_id = ? AND reviewed_at IS NULL
            AND EXISTS (SELECT 1 FROM postings p WHERE p.entry_id = entries.id AND p.account_id = ?)`,
        [ledgerId, accountId],
      );
    } else {
      await exec(
        `UPDATE entries SET reviewed_at = datetime('now') WHERE ledger_id = ? AND reviewed_at IS NULL`,
        [ledgerId],
      );
    }
    return;
  },
  reconcileAccount: async (exec, args: Args['reconcileAccount']) => {
    const accountId = str(args.accountId);
    const statementBalance = Number(args.statementBalance);
    if (!Number.isFinite(statementBalance)) throw new I18nError('error.reconcile.statementBalance', {}, 'Statement balance is required');
    const statementDate = args.statementDate ? str(args.statementDate) : new Date().toISOString().slice(0, 10);
    // The moment the statement was cut. '00:00' is midnight, which is what a
    // date-only checkpoint already means — normalised away so the stored value
    // stays byte-identical for everyone who never sets a time.
    const rawTime = args.statementTime ? str(args.statementTime) : '';
    const statementTime = rawTime && rawTime !== '00:00' ? rawTime : null;
    checkDate(statementDate);
    if (statementTime && !(isTimeOfDay(statementTime) && statementTime.length === 5)) {
      throw new I18nError('error.reconcile.timeFormat', {}, 'statementTime must be HH:mm');
    }
    const doPostAdjustment = args.postAdjustment === true;

    if (doPostAdjustment || args.expectedAdjustment != null) {
      const [acct] = await exec('SELECT ledger_id, currency FROM accounts WHERE id = ?', [accountId]);
      if (!acct) throw new I18nError('error.notFound.account', {}, 'Account not found');
      const [sum] = await exec(
        `SELECT COALESCE(SUM(p.amount), 0) AS s
           FROM postings p JOIN entries e ON e.id = p.entry_id
          WHERE p.account_id = ?
            AND e.status = 'confirmed'
            AND p.cleared_at IS NOT NULL`,
        [accountId],
      );
      // The gap is stored, so it is rounded to the account currency's own
      // precision (#926); the cleared sum only loses its float dust.
      const cleared = roundSum(Number(sum.s));
      checkAmount(statementBalance, String(acct.currency), { zero: true });
      const delta = roundToMinorUnits(statementBalance - cleared, String(acct.currency));
      // The ledger may have moved since the caller worked out the gap it showed
      // (another tab, a sync). Save what was agreed to, or nothing.
      if (args.expectedAdjustment != null && !sameStoredAmount(delta, Number(args.expectedAdjustment), String(acct.currency))) {
        throw new I18nError('error.reconcile.adjustmentChanged', {}, 'The cleared balance has changed, so nothing was saved. Check the new difference.');
      }
      // The gap is in the account's currency, so it counts once it reaches half
      // that currency's smallest unit (#758): a yen account carrying a sub-yen
      // remainder from a converted purchase is not off its statement.
      if (doPostAdjustment && Math.abs(delta) >= halfMinorUnit(String(acct.currency))) {
        const adjResult = await postAdjustment(exec, {
          ledgerId: String(acct.ledger_id),
          accountId,
          delta,
          date: statementDate,
          // Dated to the statement, so timed to it too — without a time it sinks to
          // the bottom of that day's feed, below the transactions it accounts for.
          time: statementTime,
          source: 'reconcile',
        });
        if (adjResult) {
          await exec(
            `UPDATE postings SET cleared_at = datetime('now')
              WHERE entry_id = ? AND account_id IS NOT NULL`,
            [adjResult.entryId],
          );
        }
      }
    }
    await exec(
      `UPDATE accounts
          SET last_reconciled_at = ?,
              last_reconciled_balance = ?,
              updated_at = datetime('now')
        WHERE id = ?`,
      // The column is `_at`, a moment: it carries the time when there is one. Every
      // reader already slices to 10 chars, so a date-only checkpoint is unchanged
      // and a timed one still reads as the same day wherever it is read as a day.
      [statementTime ? `${statementDate} ${statementTime}` : statementDate, statementBalance, accountId],
    );
    return;
  },
  bulkRecategorize: async (exec, args: Args['bulkRecategorize']) => {
    const ids = Array.isArray(args.ids) ? args.ids.map(str) : [];
    const categoryId = args.categoryId == null ? null : str(args.categoryId);
    if (!ids.length) return;

    const touched: (Touched | null)[] = [];
    // How many were changed, not how many were named: what is skipped below is left
    // as it is, and the user is told so. lib/activity.ts `recategorizableIds` has the rule.
    let count = 0;

    for (const id of ids) {
      const ref = await resolveEntryRef(exec, id);
      if (!ref) continue;
      const { entryId } = ref;

      const [entry] = await exec('SELECT kind FROM entries WHERE id = ?', [entryId]);
      if (!entry) continue;
      // An opening balance or adjustment books against the ledger's own equity
      // category; it has no spending category to change. A cross-ledger half is
      // the same shape (one account leg against an equity category), now that
      // the web can write it. Skip it, like a split: the rebuild below would
      // refuse the shape and abort the whole batch.
      if (entry.kind === 'opening' || entry.kind === 'adjustment' || entry.kind === 'interledger') continue;

      const catLegs = await exec(
        SPENDING_CATEGORY_LEGS_SQL,
        [entryId],
      );
      if (catLegs.length >= 2) continue;

      // A purchase paid from several accounts carries exactly one category leg by
      // design, so the check above does not skip it — but the rebuild below still
      // reads a single account leg (LIMIT 1) and would silently drop every other
      // payment. Skip it instead: a bulk operation should skip what it cannot
      // safely do, not abort the whole batch (mirrored on iOS). Checked before any
      // leg fetch, like the iOS port, so a skip costs one COUNT query, not a
      // fetch-then-discard.
      const [{ n: acctLegCount }] = await exec(
        'SELECT COUNT(*) AS n FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
        [entryId],
      );
      if (Number(acctLegCount) > 1) continue;

      const [acctLeg] = await exec(
        `SELECT id, account_id, amount, amount_base, exchange_rate, currency,
                orig_amount, orig_currency, cleared_at, memo
           FROM postings WHERE entry_id = ? AND account_id IS NOT NULL LIMIT 1`,
        [entryId],
      );
      if (!acctLeg) continue;

      const legs: LegInput[] = [
        {
          id: String(acctLeg.id),
          accountId: String(acctLeg.account_id),
          amount: Number(acctLeg.amount),
          amountBase: Number(acctLeg.amount_base),
          exchangeRate: Number(acctLeg.exchange_rate ?? 1),
          origAmount: acctLeg.orig_amount == null ? null : Number(acctLeg.orig_amount),
          origCurrency: acctLeg.orig_currency == null ? null : String(acctLeg.orig_currency),
          clearedAt: acctLeg.cleared_at == null ? null : String(acctLeg.cleared_at),
          memo: acctLeg.memo == null ? null : String(acctLeg.memo),
        },
      ];
      legs.push({ categoryId: categoryId ?? null, amountBase: -Number(acctLeg.amount_base) });
      touched.push(await txTouches(exec, entryId));
      await rebuildEntry(exec, entryId, { legs }, { skipRules: true });
      touched.push(await txTouches(exec, entryId));
      count += 1;
    }
    await invalidateRollover(exec, touched);
    return { skippedLocked: 0, count };
  },
  deleteTransaction: (exec, args: Args['deleteTransaction']) => {
    const ids = [str(args.id)];
    return undoable(exec, ids, () => deleteTransactionsWhole(exec, ids));
  },
  removeAttachment: async (exec, args: Args['removeAttachment']) => {
    const id = str(args.id);
    const row = await getAttachmentFile(exec, id);
    if (!row) return;
    await deleteAttachment(exec, id);
    deferAttachmentCleanup(exec, [row.relPath]);
    return;
  },
  confirmTransaction: async (exec, args: Args['confirmTransaction']) => {
    await qConfirmTransaction(exec, str(args.id));
    await invalidateForEntry(exec, str(args.id));
    return;
  },
  confirmPendingWithMerchant: async (exec, args: Args['confirmPendingWithMerchant']) => {
    await qConfirmPendingWithMerchant(exec, str(args.id), {
      counterpartyId: args.counterpartyId != null ? str(args.counterpartyId) : null,
      newCounterpartyName: args.newCounterpartyName != null ? str(args.newCounterpartyName) : null,
    });
    await invalidateForEntry(exec, str(args.id));
    return;
  },
  // One ledger's pending rows — the ones the Pending screen lists. It used to
  // confirm every ledger's at once, so "Confirm all" in one ledger moved money in
  // ledgers the user wasn't looking at. The one thing it reaches there is the
  // other half of a transfer between ledgers that it confirms here.
  //
  // `dueAsOf` leaves out rows dated after that day, whose money hasn't moved yet.
  // It compares `date`, not `pending_kind`: that column is a cache, and nothing on
  // the web rewrites it when a future row's date arrives. The day is the caller's,
  // because the server's clock can be on a different one. Without it, every pending
  // row is confirmed: the shared default, pinned by the write-parity sequence.
  //
  // `entryIds` confirms the pending ones among those entries and says how many: the
  // rows picked on the Transactions page.
  confirmAllPending: async (exec, args: Args['confirmAllPending']) => {
    const ledgerId = str(args.ledgerId || 'personal');
    const dueAsOf = args.dueAsOf == null ? null : str(args.dueAsOf);
    if (dueAsOf !== null && !isCalendarDate(dueAsOf)) {
      throw new I18nError('error.invalidArgs', {}, 'confirmAllPending requires dueAsOf as a real YYYY-MM-DD date');
    }
    // Never "no list, so everything", as in markAllReviewed.
    if (args.entryIds !== undefined && !Array.isArray(args.entryIds)) {
      throw new I18nError('error.invalidArgs', {}, 'confirmAllPending takes entryIds as a list');
    }
    const named = args.entryIds?.map(str);
    const due = [
      'ledger_id = ?',
      ...(dueAsOf === null ? [] : ['date <= ?']),
      ...(named ? ['id IN (SELECT value FROM json_each(?))'] : []),
    ].join(' AND ');
    const dueArgs = [ledgerId, ...(dueAsOf === null ? [] : [dueAsOf]), ...(named ? [JSON.stringify(named)] : [])];
    // The due rows, and the other halves of the transfers between ledgers among
    // them (#1044), whatever date those carry: a half is due when the row being
    // confirmed is.
    const confirming = `status = 'pending' AND ((${due}) OR interledger_link_id IN (
        SELECT interledger_link_id FROM entries
         WHERE status = 'pending' AND ${due} AND interledger_link_id IS NOT NULL))`;
    const confirmingArgs = [...dueArgs, ...dueArgs];
    const pendingAccts = await exec(
      `SELECT DISTINCT account_id FROM postings
        WHERE account_id IS NOT NULL AND entry_id IN (SELECT id FROM entries WHERE ${confirming})`,
      confirmingArgs,
    );
    const confirmed = await exec(`SELECT id FROM entries WHERE ${confirming}`, confirmingArgs);
    await exec(
      `UPDATE entries SET status = 'confirmed', confirmed_at = ?, updated_at = datetime('now') WHERE ${confirming}`,
      [nowIso(), ...confirmingArgs],
    );
    for (const r of pendingAccts) await recomputeAccountFromPostings(exec, String(r.account_id));
    const touched: (Touched | null)[] = [];
    for (const r of confirmed) touched.push(await txTouches(exec, String(r.id)));
    await invalidateRollover(exec, touched);
    if (!named) return;
    const asked = new Set(named);
    return { skippedLocked: 0, count: confirmed.filter((r) => asked.has(String(r.id))).length };
  },
  setTransactionTags: async (exec, args: Args['setTransactionTags']) => {
    const txId = str(args.id);
    const tagIds = Array.isArray(args.tagIds) ? (args.tagIds as unknown[]).map(str) : [];
    // Resolve account-posting id → entry id.
    const ref = await resolveEntryRef(exec, txId);
    if (!ref) throw new I18nError('error.notFound.transaction', {}, 'Transaction not found');
    const entryId = ref.entryId;
    const [entry] = await exec('SELECT ledger_id FROM entries WHERE id = ?', [entryId]);
    if (!entry) throw new I18nError('error.notFound.transaction', {}, 'Transaction not found');
    const ledgerId = String(entry.ledger_id);
    // Validate every tag before touching the entry's tags: a cross-ledger or
    // unknown tag used to be written, and the audit then refused the entry's
    // own backup on import.
    for (const tagId of new Set(tagIds)) {
      const [tag] = await exec('SELECT ledger_id FROM tags WHERE id = ?', [tagId]);
      if (!tag) throw new I18nError('error.notFound.tag', {}, 'Tag does not exist');
      if (String(tag.ledger_id) !== ledgerId) {
        throw new I18nError('error.tag.otherLedger', {}, 'Tag belongs to a different ledger');
      }
    }
    await exec('DELETE FROM entry_tags WHERE entry_id = ?', [entryId]);
    for (const tagId of tagIds) {
      await exec('INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)', [entryId, tagId]);
    }
    return;
  },
  setTransactionSplits: async (exec, args: Args['setTransactionSplits']) => {
    const txId = str(args.id);
    // The split rebuild would point plain category legs at the interledger
    // equity category, a shape the audit rejects (and the native import gate
    // then refuses the user's own backup).
    await refuseInterledgerEdit(exec, txId);
    const rawSplits = Array.isArray(args.splits) ? (args.splits as unknown[]) : [];
    type SplitInput = { categoryId: string | null; amount: number; description: string | null };
    const splits: SplitInput[] = rawSplits.map((s) => {
      const o = s as Record<string, unknown>;
      return {
        categoryId: o.categoryId == null ? null : str(o.categoryId),
        amount: Number(o.amount),
        description: o.description == null ? null : str(o.description),
      };
    });

    const before = await txTouches(exec, txId);
    const ref = await resolveEntryRef(exec, txId);
    if (ref) {
      const { entryId } = ref;
      // A purchase paid from several accounts carries one category leg by design, and
      // the rebuild below reads a single account leg (LIMIT 1) — running it here would
      // drop every other payment silently, leaving a balanced entry that no trigger and
      // no audit rule flags. Refuse instead (mirrored on iOS).
      const [{ n: acctLegCount }] = await exec(
        'SELECT COUNT(*) AS n FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
        [entryId],
      );
      if (Number(acctLegCount) > 1) {
        throw new I18nError(
          'error.split.multiAccount',
          {},
          'A purchase paid from several accounts takes a single category',
        );
      }
      // An adjustment's balancing leg is the ledger's own adjustment equity
      // category; splitting it would replace that with spending categories and
      // break the entry shape. The detail page offers no Split on it either.
      const [entryKindRow] = await exec('SELECT kind FROM entries WHERE id = ?', [entryId]);
      if (entryKindRow && String(entryKindRow.kind) === 'adjustment') {
        throw new I18nError('error.split.adjustment', {}, 'An adjustment entry cannot be split');
      }
      // Load the account leg — forwarded verbatim apart from the category side
      // (amounts/account/orig fields don't change).
      const [acctLeg] = await exec(
        `SELECT id, account_id, amount, currency, amount_base, exchange_rate,
                orig_amount, orig_currency, cleared_at, memo
           FROM postings WHERE entry_id = ? AND account_id IS NOT NULL LIMIT 1`,
        [entryId],
      );
      if (acctLeg) {
        const totalBase = Math.abs(Number(acctLeg.amount_base));
        const legs: LegInput[] = [
          {
            id: String(acctLeg.id),
            accountId: String(acctLeg.account_id),
            amount: Number(acctLeg.amount),
            amountBase: Number(acctLeg.amount_base),
            exchangeRate: Number(acctLeg.exchange_rate ?? 1),
            origAmount: acctLeg.orig_amount == null ? null : Number(acctLeg.orig_amount),
            origCurrency: acctLeg.orig_currency == null ? null : String(acctLeg.orig_currency),
            clearedAt: acctLeg.cleared_at == null ? null : String(acctLeg.cleared_at),
            memo: acctLeg.memo == null ? null : String(acctLeg.memo),
          },
        ];

        if (splits.length === 0) {
          // Clear splits: rebuild with a single uncategorised category leg.
          legs.push({ categoryId: null, amountBase: -Number(acctLeg.amount_base) });
        } else {
          // Must have at least two split rows to be meaningful.
          if (splits.length === 1) {
            throw new I18nError('error.split.minTwo', {}, 'Splits require at least two rows');
          }
          // Splits are in the transaction's own currency: the typed currency
          // when it was entered in another one, else the account's — the same
          // currency the split editor shows. Validate the sum against the
          // account leg's amount in that currency, to half its smallest unit
          // per split (#758), then convert each split proportionally into the
          // ledger base for the category legs.
          const hasTyped = acctLeg.orig_currency != null && acctLeg.orig_amount != null;
          const splitCcy = hasTyped
            ? String(acctLeg.orig_currency) : String(acctLeg.currency);
          const splitTarget = Math.abs(hasTyped
            ? Number(acctLeg.orig_amount) : Number(acctLeg.amount));
          const whole = Number(hasTyped ? acctLeg.orig_amount : acctLeg.amount);
          for (const { amount } of splits) {
            checkAmount(amount, splitCcy, { zero: true });
            if (!isSplitPart(amount, splitCcy)) {
              throw new I18nError('error.split.zeroPart', {}, 'Each part of a split needs an amount');
            }
          }
          // Either plain sizes, or signed as the whole is. Anything else says that some of it
          // went the other way, which a split can't hold: that is a refund, on its own.
          if (splits.some((sp) => sp.amount < 0) && !(whole < 0 && splits.every((sp) => sp.amount < 0))) {
            throw new I18nError('error.split.signMismatch', {}, 'The parts of a split go the same way as the whole');
          }
          const splitTotal = splits.reduce((acc, sp) => acc + Math.abs(sp.amount), 0);
          const [ledger] = await exec(
            'SELECT l.base_currency FROM ledgers l JOIN entries e ON e.ledger_id = l.id WHERE e.id = ?',
            [entryId],
          );
          const base = String(ledger?.base_currency ?? 'USD');
          if (splitTotal > 0 && splitSumOutOfTolerance(splitTarget, splitTotal, splitCcy, splits.length)) {
            throw new I18nError('error.split.sumMismatch', {}, 'Split amounts must sum to the transaction total');
          }
          // Scale each split into the ledger base proportionally by largest
          // remainder, so the legs sum to -acctBase exactly (zero fx residue)
          // and no single leg absorbs all the rounding dust.
          const baseMags = allocateByLargestRemainder(splits.map((sp) => sp.amount), totalBase, base);
          // The account leg keeps its stored base figure (#1100). One finer than the
          // ledger's precision, a legacy yen ledger's cents, leaves a rest: the last
          // part takes it, or it would be booked as an fx leg.
          const last = baseMags.length - 1;
          baseMags[last] = roundSum(baseMags[last] + totalBase - baseMags.reduce((sum, m) => sum + m, 0));
          const baseSign = -Math.sign(Number(acctLeg.amount_base));
          for (let i = 0; i < splits.length; i++) {
            const sp = splits[i];
            legs.push({
              categoryId: sp.categoryId,
              amountBase: baseSign * baseMags[i],
              memo: sp.description,
            });
          }
        }
        await rebuildEntry(exec, entryId, { legs }, { skipRules: true });
      }
    }
    await invalidateRollover(exec, [before, await txTouches(exec, txId)]);
    return;
  },
} satisfies Partial<{ [K in ActionName]: Handler<K> }>;
