// An add whose entry id the caller chose, so it can be sent again safely.
import type { Exec } from '../../core/repo';
import { I18nError } from '@/shared/i18n-error';
import { sameStoredAmount } from '@/shared/round';
import { allocateByLargestRemainder } from '@/shared/split-allocation';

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
  /** The tags asked for: these and no others, unless a rule put more on. */
  tagIds?: readonly string[];
  /** The parts it was split into, in the currency of its one account leg. Always
   *  compared: what the person split is written over what a rule did. */
  splits?: readonly { categoryId: string | null; amount: number }[];
  /** The entry of the purchase it refunds. */
  refundOf?: string;
  /** The scheduled item and the date of it that this fulfils. */
  scheduled?: { templateId: string; date: string };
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
    && (said.refundOf === undefined || said.refundOf === entry.refunded_entry_id)
    && (said.scheduled === undefined
      || (said.scheduled.templateId === entry.source_template_id && said.scheduled.date === (entry.occurrence_date ?? entry.date)))
    && await hasTags(exec, id, said.tagIds, { orMore: entry.applied_rule_ids != null })
    && (said.splits === undefined || await sameSplit(exec, entry, said.splits))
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

async function hasTags(exec: Exec, id: string, wanted: readonly string[] | undefined, { orMore }: { orMore: boolean }): Promise<boolean> {
  if (wanted === undefined) return true;
  const on = new Set((await exec('SELECT tag_id FROM entry_tags WHERE entry_id = ?', [id])).map((r) => String(r.tag_id)));
  return wanted.every((tagId) => on.has(tagId)) && (orMore || on.size === new Set(wanted).size);
}

/** The parts of an entry: its category legs, without what only balances it. */
const partsOf = (exec: Exec, id: string) => exec(
  `SELECT p.category_id, p.amount_base FROM postings p LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.entry_id = ? AND p.account_id IS NULL AND COALESCE(c.kind, '') <> 'equity' ORDER BY p.sort_order`,
  [id],
);

/** Whether an entry is split as said. The parts are stored in the ledger's base, so what
 *  was said is shared out over the booked amount again, as the save did it. */
async function sameSplit(exec: Exec, entry: Record<string, unknown>, splits: NonNullable<AddSaid['splits']>): Promise<boolean> {
  const id = String(entry.id);
  const parts = await partsOf(exec, id);
  if (parts.length !== splits.length) return false;
  const [ledger] = await exec('SELECT base_currency FROM ledgers WHERE id = ?', [String(entry.ledger_id)]);
  const base = String(ledger?.base_currency ?? 'USD');
  const [{ total }] = await exec('SELECT SUM(amount_base) AS total FROM postings WHERE entry_id = ? AND account_id IS NOT NULL', [id]);
  const shares = allocateByLargestRemainder(splits.map((s) => s.amount), Math.abs(Number(total)), base);
  return parts.every((part, i) =>
    (part.category_id ?? null) === splits[i].categoryId && sameStoredAmount(Math.abs(Number(part.amount_base)), shares[i], base));
}

async function sameWords(exec: Exec, id: string, entry: Record<string, unknown>, said: AddSaid): Promise<boolean> {
  if ((entry.notes ?? '') !== (said.note ?? '')) return false;
  if (said.kind !== undefined && said.kind !== entry.kind) return false;
  if (said.merchant !== undefined && said.merchant !== entry.description) return false;
  if (said.categoryId === undefined || said.splits !== undefined) return true;
  if ((await partsOf(exec, id)).length > 1) return false;
  const [leg] = await exec('SELECT category_id FROM postings WHERE entry_id = ? AND account_id IS NULL ORDER BY sort_order LIMIT 1', [id]);
  return (leg?.category_id ?? null) === said.categoryId;
}
