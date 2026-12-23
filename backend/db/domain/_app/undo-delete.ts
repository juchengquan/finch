// Undo for a transaction delete: what a delete takes, and putting it back. The native
// app's `TransactionUndo` is the model. Who may undo, and until when, is in
// `_shared/undo-offer.ts`.
//
// A delete takes more than the entry that was named, and all of it comes back, under the
// ids it had:
//   - the entry with every leg, its tags and its receipts' rows; of a transfer between
//     ledgers both halves;
//   - what it cleared on rows that stay: `refunded_entry_id` of a refund of a deleted
//     purchase, `group_id` of a card left alone;
//   - the scheduled dates it marked as skipped. Only those: one skipped before stays so.
// Balances are worked out from the postings again, never copied back. The carry-over of
// budgets is copied back (`restoreDeleted` says why).
//
// The rows go in as they came out, past the rules that check a new transaction. Safe,
// because they are only ever read here, never taken from a request, and put back while
// nothing they rely on has changed. What the schema checks is checked: that each entry
// balances when it is sealed, account currencies, duplicates, and that what a row names
// exists.

import type { Exec, Row, SqlBind } from '../../core/repo';
import type { MutationOutcome } from '../../core/locked-entries';
import { interledgerPair, recomputeAccountFromPostings, resolveEntryRef } from '../../core/entries';
import { deferAttachmentCleanup } from '../_shared/attachment-cleanup';
import { loadSkips, saveSkips } from '../_shared/open-occurrence';
import { offerUndo, staleUndo } from '../_shared/undo-offer';

/** A row that stays, and what the delete cleared on it. */
interface Link {
  id: string;
  value: string;
}

interface Occurrence {
  templateId: string;
  date: string;
}

/** What a delete took. Rows are whole, every column as read, with the `rowid`. */
export interface DeletedTransactions {
  entries: Row[];
  postings: Row[];
  entryTags: Row[];
  attachments: Row[];
  refundLinks: Link[];
  groupLinks: Link[];
  /** The touched accounts' `updated_at`. */
  accounts: Row[];
  /** Every budget's figures that a new period or a recount changes. */
  budgets: Row[];
  skips: Occurrence[];
}

/** The key a row's rowid is kept under. The order of insertion decides between rows a
 *  list can't tell apart. */
const ROWID = '_rowid';
const IN_LIST = 'IN (SELECT value FROM json_each(?))';

/**
 * Run `del`, which deletes these transactions (each named by a row or its entry) and says
 * how many there were, so that it can be undone. The receipts' files stay until the offer
 * ends. An entry the ledger's checks wouldn't take back is deleted without an offer.
 */
export async function undoable(exec: Exec, ids: readonly string[], del: () => Promise<number>): Promise<MutationOutcome> {
  const before = await capture(exec, ids);
  const canReturn = await wouldBeTakenBack(exec, before.entries);
  const count = await del();
  if (before.entries.length === 0) return { skippedLocked: 0, count };
  if (!canReturn) {
    deferAttachmentCleanup(exec, before.attachments.map((a) => String(a.rel_path)));
    return { skippedLocked: 0, count };
  }
  return { skippedLocked: 0, count, undo: offerUndo(exec, await settle(exec, before)) };
}

const idsOf = (rows: readonly Row[]) => JSON.stringify(rows.map((r) => String(r.id)));

/** Everything deleting `ids` could take or change. */
async function capture(exec: Exec, ids: readonly string[]): Promise<DeletedTransactions> {
  const entryIds = new Set<string>();
  for (const id of ids) {
    const ref = await resolveEntryRef(exec, id);
    if (!ref) continue;
    entryIds.add(ref.entryId);
    for (const half of await interledgerPair(exec, ref.entryId)) entryIds.add(half);
  }
  const list = JSON.stringify([...entryIds]);
  const rowsOf = (table: string, column: string) =>
    exec(`SELECT rowid AS ${ROWID}, * FROM ${table} WHERE ${column} ${IN_LIST} ORDER BY rowid`, [list]);
  const linked = async (column: string, where: string) =>
    (await exec(`SELECT id, ${column} AS value FROM entries WHERE ${where} AND NOT id ${IN_LIST} ORDER BY id`, [list, list]))
      .map((r) => ({ id: String(r.id), value: String(r.value) }));

  const entries = await rowsOf('entries', 'id');
  return {
    entries,
    postings: await rowsOf('postings', 'entry_id'),
    entryTags: await rowsOf('entry_tags', 'entry_id'),
    attachments: await rowsOf('entry_attachments', 'entry_id'),
    refundLinks: await linked('refunded_entry_id', `refunded_entry_id ${IN_LIST}`),
    groupLinks: await linked('group_id', `group_id IN (SELECT group_id FROM entries WHERE id ${IN_LIST} AND group_id IS NOT NULL)`),
    accounts: await exec(
      `SELECT id, updated_at FROM accounts
        WHERE id IN (SELECT account_id FROM postings WHERE entry_id ${IN_LIST} AND account_id IS NOT NULL) ORDER BY id`,
      [list],
    ),
    budgets: await exec('SELECT id, amount, pending_amount, last_rolled_period, carry_forward, updated_at FROM budgets ORDER BY id'),
    // The dates the delete may skip: those that aren't skipped yet.
    skips: await notSkipped(exec, entries),
  };
}

async function notSkipped(exec: Exec, entries: readonly Row[]): Promise<Occurrence[]> {
  const from = entries.filter((e) => e.source_template_id != null);
  if (from.length === 0) return [];
  const skipped = await loadSkips(exec);
  return from
    .map((e) => ({ templateId: String(e.source_template_id), date: String(e.occurrence_date ?? e.date) }))
    .filter((o) => !skipped[o.templateId]?.includes(o.date));
}

/** Whether these entries would pass the checks of putting them back. One an older file
 *  brought in may not, and offering Undo for it would be a promise finch can't keep. */
async function wouldBeTakenBack(exec: Exec, entries: readonly Row[]): Promise<boolean> {
  const failing = await exec(
    `SELECT 1 FROM entries e
      WHERE e.id ${IN_LIST} AND e.sealed = 1 AND (
            (SELECT COUNT(*) FROM postings p WHERE p.entry_id = e.id) < 2
         OR (SELECT COUNT(*) FROM postings p WHERE p.entry_id = e.id AND p.account_id IS NOT NULL) < 1
         OR ROUND((SELECT COALESCE(SUM(p.amount_base), 0) FROM postings p WHERE p.entry_id = e.id), 2) != 0
         OR EXISTS (SELECT 1 FROM postings p JOIN accounts a ON a.id = p.account_id
                     WHERE p.entry_id = e.id AND p.currency != a.currency))
      LIMIT 1`,
    [idsOf(entries)],
  );
  return failing.length === 0;
}

/** After the delete: only what it really cleared and skipped. */
async function settle(exec: Exec, before: DeletedTransactions): Promise<DeletedTransactions> {
  // A card's group goes only when one card is left.
  const alone = new Set(
    (await exec(`SELECT id FROM entries WHERE id ${IN_LIST} AND group_id IS NULL`, [JSON.stringify(before.groupLinks.map((l) => l.id))]))
      .map((r) => String(r.id)),
  );
  const skipped = before.skips.length > 0 ? await loadSkips(exec) : {};
  return {
    ...before,
    groupLinks: before.groupLinks.filter((l) => alone.has(l.id)),
    skips: before.skips.filter((o) => skipped[o.templateId]?.includes(o.date)),
  };
}

/**
 * Put it all back, in the write that is open: all of it, or it throws and the write is
 * rolled back. Refused when anything it needs has changed, as by the native engine. The
 * offer has ended long before that, so this is a second lock on the same door.
 */
export async function restoreDeleted(exec: Exec, d: DeletedTransactions): Promise<void> {
  for (const [table, rows] of [['entries', d.entries], ['postings', d.postings], ['entry_attachments', d.attachments]] as const) {
    if ((await exec(`SELECT 1 FROM ${table} WHERE id ${IN_LIST} LIMIT 1`, [idsOf(rows)])).length > 0) throw staleUndo();
  }
  try {
    // Unsealed, because a sealed entry takes no postings; and without the purchase it
    // refunds, which may come back after it.
    await insertRows(exec, 'entries', d.entries, { sealed: 0, refunded_entry_id: null });
    await insertRows(exec, 'postings', d.postings);
    for (const e of d.entries) {
      // Sealing checks that it balances.
      await exec('UPDATE entries SET sealed = ?, refunded_entry_id = ? WHERE id = ?', [e.sealed, e.refunded_entry_id, e.id] as SqlBind);
    }
    await insertRows(exec, 'entry_tags', d.entryTags);
    await insertRows(exec, 'entry_attachments', d.attachments);
    await relink(exec, 'refunded_entry_id', d.refundLinks);
    await relink(exec, 'group_id', d.groupLinks);
  } catch (err) {
    if (isConstraint(err)) throw staleUndo();
    throw err;
  }

  for (const a of d.accounts) {
    await recomputeAccountFromPostings(exec, String(a.id));
    await exec('UPDATE accounts SET updated_at = ? WHERE id = ?', [a.updated_at, a.id] as SqlBind);
  }

  // As they were before the delete. A recount (`invalidateRollover`) would be wrong: it
  // applies today's amount and limit to every closed period, so a budget that was ever
  // changed would come back with another carry-over than it had. Only the delete and a
  // period that closed since can have moved these figures, as any change by the user ends
  // the offer; `withWrite` then closes that period again, now with these transactions.
  for (const b of d.budgets) {
    await exec(
      'UPDATE budgets SET amount = ?, pending_amount = ?, last_rolled_period = ?, carry_forward = ?, updated_at = ? WHERE id = ?',
      [b.amount, b.pending_amount, b.last_rolled_period, b.carry_forward, b.updated_at, b.id] as SqlBind,
    );
  }

  if (d.skips.length > 0) {
    const skipped = await loadSkips(exec);
    for (const { templateId, date } of d.skips) {
      const left = (skipped[templateId] ?? []).filter((day) => day !== date);
      if (left.length > 0) skipped[templateId] = left;
      else delete skipped[templateId];
    }
    await saveSkips(exec, skipped);
  }
}

async function relink(exec: Exec, column: 'refunded_entry_id' | 'group_id', links: readonly Link[]): Promise<void> {
  for (const { id, value } of links) {
    if ((await exec(`SELECT 1 FROM entries WHERE id = ? AND ${column} IS NULL`, [id])).length === 0) throw staleUndo();
    await exec(`UPDATE entries SET ${column} = ? WHERE id = ?`, [value, id]);
  }
}

/** Insert rows as they were read, at the rowid they had when it is free. The column names
 *  are the table's own, from `SELECT *`. */
async function insertRows(exec: Exec, table: string, rows: readonly Row[], instead: Row = {}): Promise<void> {
  for (const { [ROWID]: rowid, ...row } of rows) {
    const values = { ...row, ...instead };
    const columns = Object.keys(values).map((c) => `"${c}"`);
    const binds = Object.values(values);
    if ((await exec(`SELECT 1 FROM ${table} WHERE rowid = ?`, [rowid] as SqlBind)).length === 0) {
      columns.push('rowid');
      binds.push(rowid);
    }
    await exec(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, binds as SqlBind);
  }
}

/** Something it needs is gone, or something like it is there, or it no longer balances. */
const isConstraint = (err: unknown): boolean =>
  String((err as { code?: unknown } | null)?.code ?? '').startsWith('SQLITE_CONSTRAINT')
  || String((err as Error | null)?.message ?? '').includes('constraint failed');
