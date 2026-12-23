'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useFinanceStore } from '@/lib/store';
import type { Tx } from '@/shared/types/transactions';
import { useLedger } from '@/components/ledger-provider';
import { memoLast } from '@/lib/memo-last';
import { rowLinker, rowLinkText } from '@/lib/row-link';

// Shared by every row on a page: indexed once per store change.
const linkerFor = memoLast(rowLinker);

/** The label a row shows under its name when it is tied to other rows: half of
 *  a transfer between ledgers, or part of a split purchase (#905). Null for
 *  every other row. Reads every ledger's transactions, since a transfer's other
 *  half lives in the other ledger. */
export function useRowLinkLabel(): (tx: Tx) => string | null {
  const txns = useFinanceStore((s) => s.transactions);
  const { ledgers } = useLedger();
  const t = useTranslations('rowLink');
  const link = linkerFor(txns, ledgers);
  return useCallback((tx: Tx) => rowLinkText(link(tx), t), [link, t]);
}
