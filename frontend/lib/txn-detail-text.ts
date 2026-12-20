// What a transaction's detail page says in its hero, and on its category line
// when the row's kind decides it (#909). Pure, so a test can read it the way
// the page renders it.
//
// Half of a transfer between ledgers (`kind = 'interledger'`) is money moved,
// not spent or received: the hero heads it with the transfer's own label
// ("Transfer to Travel"), and its category line says "Between ledgers". Its
// category is the ledger's interledger equity category, which the web's
// category list leaves out, and the server refuses to change it, so there is
// nothing to pick. Every other row reads as before: spent / received / refund
// by its sign and kind, with the row's link label (a split purchase) under its
// name. A card of a split purchase is an ordinary row now (#953), so it gets
// the same category picker as any other.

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
type DetailT = (key: 'heroLabels.refundFrom' | 'heroLabels.received' | 'heroLabels.spent') => string;
/** The `rowLink` namespace's translator, for its one fixed label. */
type RowLinkT = (key: 'betweenLedgers') => string;

/** `linkText` is the row's link label (`useRowLinkLabel`, from row-link.ts):
 *  for an interledger half, "Transfer to/from «ledger»", or "Between ledgers"
 *  when the other half is gone. `_categoryName` is kept for the callers'
 *  signature (the page's category list); no row uses it for fixed text now. */
export function txnDetailText(tx: Tx, linkText: string | null, _categoryName: string | null, t: DetailT, tLink: RowLinkT): TxnDetailText {
  if (tx.kind === 'interledger') {
    const betweenLedgers = tLink('betweenLedgers');
    // The link label already names the other ledger; a half with no link id
    // has none to name, so it says only what it is.
    return { label: linkText ?? betweenLedgers, sublabel: null, category: betweenLedgers };
  }
  const label = tx.kind === 'refund'
    ? t('heroLabels.refundFrom')
    : tx.amount > 0 ? t('heroLabels.received') : t('heroLabels.spent');
  return { label, sublabel: linkText, category: null };
}
