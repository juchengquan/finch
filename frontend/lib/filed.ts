// The transactions filed under a category, a tag or a merchant: how many there are
// (the figure on a row of those pages) and which (the page that row opens). Both come
// from one rule here, so they can't disagree.

import { byPurchase, kindOf, merchantResolver, purchaseKey } from '@/shared/select';
import { roundSum } from '@/shared/round';
import type { Tx } from '@/shared/types/transactions';

export type FiledKind = 'category' | 'tag' | 'merchant';

type Merchants = readonly { id: string; name: string }[];

const ledgerOf = (t: Tx) => t.ledgerId ?? 'personal';

/** What a row is filed under. Split between categories, it is under each of them;
 *  with no merchant of its own, it is under the one it is named after. */
function filing(kind: FiledKind, merchants: Merchants): (t: Tx) => string[] {
  if (kind === 'tag') return (t) => t.tags ?? [];
  if (kind === 'category') {
    return (t) => (t.splits?.length ? t.splits.map((s) => s.categoryId) : [t.category]).filter((id): id is string => id != null);
  }
  const merchantOf = merchantResolver(merchants);
  return (t) => {
    const id = merchantOf(t);
    return id ? [id] : [];
  };
}

/** How many confirmed purchases of a ledger are under each category, tag or merchant
 *  (absent when none). One purchase counts once however many accounts paid it. A
 *  category counts its own, not its subcategories', as on iOS. */
export function filedCounts(kind: FiledKind, txns: readonly Tx[], ledgerId: string, merchants: Merchants = []): Map<string, number> {
  const idsOf = filing(kind, merchants);
  const purchases = new Map<string, Set<string>>();
  for (const t of txns) {
    if (t.pending || ledgerOf(t) !== ledgerId) continue;
    for (const id of idsOf(t)) {
      const seen = purchases.get(id);
      if (seen) seen.add(purchaseKey(t));
      else purchases.set(id, new Set([purchaseKey(t)]));
    }
  }
  return new Map([...purchases].map(([id, keys]) => [id, keys.size]));
}

/**
 * What is filed under one of them, newest first: a row per purchase, confirmed and
 * pending apart. `posted` has as many rows as `filedCounts` says.
 *
 * Under a category a split purchase shows only that category's part, so the pages of
 * its categories add up to what was spent. The rows keep their ids: opening one opens
 * the whole transaction. A transfer shows as the leg the money left from.
 */
export function filedTransactions(
  kind: FiledKind,
  id: string,
  txns: readonly Tx[],
  ledgerId: string,
  merchants: Merchants = [],
): { posted: Tx[]; pending: Tx[] } {
  const idsOf = filing(kind, merchants);
  const under = txns.filter((t) => ledgerOf(t) === ledgerId && idsOf(t).includes(id));
  const rows = kind === 'category' ? partOf(under, id) : under;
  const collapse = (list: Tx[]) => byPurchase(withoutArrivals(list))
    // The row is the whole purchase now, not "part of" one.
    .map((t) => ({ ...t, ...(kind === 'category' && { category: id }), ...(kindOf(t) !== 'transfer' && { accountLegCount: 1, groupId: undefined }) }))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.time ?? '').localeCompare(a.time ?? ''));
  return { posted: collapse(rows.filter((t) => !t.pending)), pending: collapse(rows.filter((t) => t.pending)) };
}

/** Each split row cut down to the category's part of it, in the ledger's currency:
 *  a part has no amount of its own in the account's. */
function partOf(rows: Tx[], categoryId: string): Tx[] {
  const done = new Set<string>();
  return rows.flatMap((t) => {
    if (!t.splits?.length) return [t];
    // The rows of one entry all carry the entry's whole split.
    const entry = t.entryId ?? t.id;
    if (done.has(entry)) return [];
    done.add(entry);
    const amount = roundSum(t.splits.filter((s) => s.categoryId === categoryId).reduce((sum, s) => sum + s.amountBase, 0));
    return [{ ...t, amount, nativeAmount: undefined, currency: undefined, accountAmount: undefined }];
  });
}

/** Leave out the arriving leg of a transfer: the two add up to nothing. */
function withoutArrivals(rows: Tx[]): Tx[] {
  const leaving = new Set(rows.filter((t) => kindOf(t) === 'transfer' && t.amount < 0).map(purchaseKey));
  return rows.filter((t) => !(kindOf(t) === 'transfer' && t.amount >= 0 && leaving.has(purchaseKey(t))));
}

/** What a row counts for in totals: a transfer between the ledger's own accounts is
 *  neither money in nor money out. */
export const filedAmountOf = (t: Tx): number => (kindOf(t) === 'transfer' ? 0 : t.amount);

/** The sum of the rows and the average of those that count; null with none. */
export function filedTotals(posted: Tx[]): { total: number; average: number | null } {
  const total = roundSum(posted.reduce((sum, t) => sum + filedAmountOf(t), 0));
  const counted = posted.filter((t) => kindOf(t) !== 'transfer').length;
  return { total, average: counted ? total / counted : null };
}
