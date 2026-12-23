// backend/db/domain/_shared/tx-touches.ts — capture a transaction's date and
// every category/account it touches, so mutation cases can feed
// invalidateRollover() with the before/after state of an edit. Now
// entries-based (B3b) — resolves the entry ref first, then reads the
// postings.
import { resolveEntryRef } from '../../core/entries';
import type { Exec } from '../../core/repo';
import type { Touched } from '@/backend/budgets/rollover';

/** Null for a transaction no rollover counts: anything but an expense or a refund. */
export async function txTouches(exec: Exec, id: string): Promise<Touched | null> {
  const ref = await resolveEntryRef(exec, id);
  if (!ref) return null;
  const { entryId } = ref;
  const [e] = await exec("SELECT date FROM entries WHERE id = ? AND kind IN ('expense','refund')", [entryId]);
  if (!e) return null;
  const postings = await exec(
    'SELECT account_id, category_id FROM postings WHERE entry_id = ?',
    [entryId],
  );
  const categoryIds = new Set<string>();
  // Every account that paid: a budget may cover only the second one (#1053).
  const accountIds = new Set<string>();
  for (const p of postings) {
    if (p.account_id != null) accountIds.add(String(p.account_id));
    if (p.category_id != null) categoryIds.add(String(p.category_id));
  }
  if (!accountIds.size) return null;
  return { date: String(e.date), accountIds: [...accountIds], categoryIds: [...categoryIds] };
}
