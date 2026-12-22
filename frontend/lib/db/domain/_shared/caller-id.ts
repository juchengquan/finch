// An add whose entry id the caller chose, so it can be sent again safely.
import type { Exec } from '../../core/repo';
import { I18nError } from '@/lib/i18n-error';
import { sameStoredAmount } from '@/lib/round';

/** Whether the entry with this caller-minted id is there already: an earlier try
 *  went through and its answer got lost. When it says something else than this try,
 *  because the form was changed in between, the add is refused: answering "added"
 *  would leave the old figures without a word. The id ends up in receipt paths, so
 *  it has to be one of ours (`newId('e')`). */
export async function alreadyAdded(
  exec: Exec,
  id: string | undefined,
  add: { accountId?: string; amount: number; date: string },
): Promise<boolean> {
  if (id === undefined) return false;
  if (typeof id !== 'string' || !/^e-[a-z0-9]{1,16}-[a-f0-9]{12}$/.test(id)) {
    throw new I18nError('error.invalidArgs', {}, 'Invalid entry id');
  }
  const [row] = await exec(
    `SELECT e.date, p.account_id, COALESCE(p.orig_amount, p.amount) AS amount, COALESCE(p.orig_currency, p.currency) AS currency
       FROM entries e JOIN postings p ON p.entry_id = e.id AND p.account_id IS NOT NULL
      WHERE e.id = ? ORDER BY p.sort_order LIMIT 1`,
    [id],
  );
  if (!row) return false;
  const same = String(row.date) === add.date
    && (add.accountId === undefined || String(row.account_id) === add.accountId)
    && sameStoredAmount(Number(row.amount), add.amount, String(row.currency));
  if (!same) {
    throw new I18nError(
      'error.transaction.savedBefore',
      {},
      'This was saved by an earlier try, with other values. Close the form and edit that transaction.',
    );
  }
  return true;
}
