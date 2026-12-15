// What a transaction row says about the rows it is tied to (#905). Two links:
//   - half of a transfer between ledgers (`interledgerLinkId`, written only by
//     iOS): names the other ledger, and the direction the money went (just
//     "between ledgers" when the other half is gone);
//   - a purchase split across cards: one row per card. Either one entry with a
//     leg per card (`accountLegCount > 1`, which the web writes too, #908) or an
//     iOS grid, one entry per card tied by `groupId`. Never a transfer, though it
//     too is one entry with two account legs: iOS's `isPartOfOnePurchase`
//     (PurchaseCells.swift) is the same rule.
// Pure, so the list and the detail say the same thing and a test can check it.

import type { Tx } from '@/lib/store';
import { kindOf } from '@/lib/select';

export type RowLink =
  | { kind: 'transferTo'; ledger: string }
  | { kind: 'transferFrom'; ledger: string }
  | { kind: 'betweenLedgers' }
  | { kind: 'splitPurchase' };

/** Build the lookup once per list: indexes the interledger halves by link id,
 *  so each row resolves its partner without scanning every transaction.
 *  `txns` must span every ledger (the projection does): the partner half lives
 *  in the other one. */
export function rowLinker(
  txns: readonly Tx[],
  ledgers: readonly { id: string; name: string }[],
): (tx: Tx) => RowLink | null {
  const halves = new Map<string, Tx[]>();
  for (const t of txns) {
    if (!t.interledgerLinkId) continue;
    const list = halves.get(t.interledgerLinkId);
    if (list) list.push(t);
    else halves.set(t.interledgerLinkId, [t]);
  }
  const ledgerName = new Map(ledgers.map((l) => [l.id, l.name]));
  const entryOf = (t: Tx) => t.entryId ?? t.id;

  return (tx) => {
    if (tx.interledgerLinkId) {
      const partner = halves.get(tx.interledgerLinkId)?.find((t) => entryOf(t) !== entryOf(tx));
      const ledger = partner?.ledgerId ? ledgerName.get(partner.ledgerId) : undefined;
      // No partner: a file from an older iOS build whose ledger delete took it.
      // Say what the row is without naming a ledger that isn't there.
      if (ledger == null) return { kind: 'betweenLedgers' };
      return { kind: tx.amount < 0 ? 'transferTo' : 'transferFrom', ledger };
    }
    if (kindOf(tx) !== 'transfer' && ((tx.accountLegCount ?? 1) > 1 || tx.groupId != null)) {
      return { kind: 'splitPurchase' };
    }
    return null;
  };
}

/** The `rowLink` namespace's translator, as `useTranslations('rowLink')` gives. */
type RowLinkT = (key: RowLink['kind'], values?: { ledger: string }) => string;

/** The label for a link, or null when the row has none. */
export function rowLinkText(link: RowLink | null, t: RowLinkT): string | null {
  if (!link) return null;
  return link.kind === 'transferTo' || link.kind === 'transferFrom'
    ? t(link.kind, { ledger: link.ledger })
    : t(link.kind);
}
