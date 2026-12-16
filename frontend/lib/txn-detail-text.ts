// What a transaction's detail page says in its hero, and on its category line
// when the row's kind decides it (#909). Pure, so a test can read it the way
// the page renders it.
//
// Half of a transfer between ledgers (`kind = 'interledger'`, written only by
// iOS) is money moved, not spent or received: the hero heads it with the
// transfer's own label ("Transfer to Travel"), and its category line says
// "Between ledgers". Its category is iOS's interledger equity category, which
// the web's category list leaves out, and the server refuses to change it
// (locked-entries.ts), so there is nothing to pick. Every other row reads as
// before: spent / received / refund by its sign and kind, with the row's link
// label (a split purchase) under its name.
//
// A card of a split purchase (`groupId` set, also written only by iOS) is
// locked the same way (#918), so its category line is text too: the category's
// name, "Uncategorized", or, for a card spread over several categories, the
// same "Split across N categories" an unlocked split row shows.

import type { Tx } from '@/lib/store';

export interface TxnDetailText {
  /** The line above the row's name. */
  label: string;
  /** The line under the row's name, or null for none. */
  sublabel: string | null;
  /** The category line's fixed text, or null to show the category picker. */
  category: string | null;
}

/** The `txnDetail` namespace's translator, as `useTranslations('txnDetail')` gives. */
type DetailT = {
  (key: 'heroLabels.refundFrom' | 'heroLabels.received' | 'heroLabels.spent' | 'rows.uncategorized'): string;
  (key: 'rows.splitSummary', values: { count: number }): string;
};
/** The `rowLink` namespace's translator, for its one fixed label. */
type RowLinkT = (key: 'betweenLedgers') => string;

/** `linkText` is the row's link label (`useRowLinkLabel`, from row-link.ts):
 *  for an interledger half, "Transfer to/from «ledger»", or "Between ledgers"
 *  when the other half is gone. `categoryName` is the name of the row's
 *  category as the page lists it, or null when it has none. */
export function txnDetailText(tx: Tx, linkText: string | null, categoryName: string | null, t: DetailT, tLink: RowLinkT): TxnDetailText {
  if (tx.kind === 'interledger') {
    const betweenLedgers = tLink('betweenLedgers');
    // The link label already names the other ledger; a half with no link id
    // has none to name, so it says only what it is.
    return { label: linkText ?? betweenLedgers, sublabel: null, category: betweenLedgers };
  }
  const label = tx.kind === 'refund'
    ? t('heroLabels.refundFrom')
    : tx.amount > 0 ? t('heroLabels.received') : t('heroLabels.spent');
  let category: string | null = null;
  if (tx.groupId != null) {
    category = tx.splits?.length
      ? t('rows.splitSummary', { count: tx.splits.length })
      : categoryName ?? t('rows.uncategorized');
  }
  return { label, sublabel: linkText, category };
}
