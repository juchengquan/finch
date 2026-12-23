// An add whose entry id the caller chose, so it can be sent again safely.
import type { Exec } from '../../core/repo';
import { I18nError } from '@/lib/i18n-error';
import { sameStoredAmount } from '@/lib/round';

/** What the add says, to compare with the entry an earlier try left. */
export interface AddSaid {
  /** The account legs, in the order they are booked, amounts signed. What the caller
   *  leaves to the server (`undefined`) is not compared. */
  legs: { accountId?: string; amount?: number; currency?: string }[];
  date: string;
  time?: string | null;
  note?: string | null;
  status?: string;
  /** Of a purchase: a rule may have changed these on the way in, so they are only
   *  compared when none did. */
  kind?: string;
  merchant?: string;
  categoryId?: string | null;
  /** The tags asked for. A rule can only have put more on. */
  tagIds?: readonly string[];
}

/** Whether the entry with this caller-minted id is there already: an earlier try
 *  went through and its answer got lost. When it says something else than this try,
 *  because the form was changed in between, the add is refused: answering "added"
 *  would leave the old values without a word. The id ends up in receipt paths, so
 *  it has to be one of ours (`newId('e')`). */
export async function alreadyAdded(exec: Exec, id: string | undefined, said: AddSaid): Promise<boolean> {
  if (id === undefined) return false;
  if (typeof id !== 'string' || !/^e-[a-z0-9]{1,16}-[a-f0-9]{12}$/.test(id)) {
    throw new I18nError('error.invalidArgs', {}, 'Invalid entry id');
  }
  const [entry] = await exec('SELECT * FROM entries WHERE id = ?', [id]);
  if (!entry) return false;
  // Both halves of a transfer between ledgers, the outgoing one first.
  const legs = await exec(
    `SELECT p.account_id, COALESCE(p.orig_amount, p.amount) AS amount, COALESCE(p.orig_currency, p.currency) AS currency
       FROM postings p JOIN entries e ON e.id = p.entry_id
      WHERE p.account_id IS NOT NULL AND (e.id = ? OR e.interledger_link_id = ?)
      ORDER BY e.id <> ?, p.sort_order`,
    [id, entry.interledger_link_id == null ? null : String(entry.interledger_link_id), id],
  );
  const text = (v: unknown) => (v == null ? '' : String(v));
  const same = legs.length === said.legs.length
    && said.legs.every((leg, i) =>
      (leg.accountId === undefined || leg.accountId === String(legs[i].account_id))
      && (leg.currency === undefined || leg.currency === String(legs[i].currency))
      && (leg.amount === undefined || sameStoredAmount(leg.amount, Number(legs[i].amount), String(legs[i].currency))))
    && text(entry.date) === said.date
    && text(entry.time) === text(said.time)
    && (said.status === undefined || said.status === entry.status)
    && await hasTags(exec, id, said.tagIds)
    && (entry.applied_rule_ids != null || await sameWords(exec, id, entry, said));
  if (!same) {
    throw new I18nError(
      'error.transaction.savedBefore',
      {},
      'This was saved by an earlier try, with other values. Close the form and edit that transaction.',
    );
  }
  return true;
}

async function hasTags(exec: Exec, id: string, wanted: readonly string[] = []): Promise<boolean> {
  if (wanted.length === 0) return true;
  const on = new Set((await exec('SELECT tag_id FROM entry_tags WHERE entry_id = ?', [id])).map((r) => String(r.tag_id)));
  return wanted.every((tagId) => on.has(tagId));
}

async function sameWords(exec: Exec, id: string, entry: Record<string, unknown>, said: AddSaid): Promise<boolean> {
  if ((entry.notes ?? '') !== (said.note ?? '')) return false;
  if (said.kind !== undefined && said.kind !== entry.kind) return false;
  if (said.merchant !== undefined && said.merchant !== entry.description) return false;
  if (said.categoryId === undefined) return true;
  const [leg] = await exec('SELECT category_id FROM postings WHERE entry_id = ? AND account_id IS NULL ORDER BY sort_order LIMIT 1', [id]);
  return (leg?.category_id ?? null) === said.categoryId;
}
