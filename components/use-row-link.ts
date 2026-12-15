'use client';

import { useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useFinanceStore, type Tx } from '@/lib/store';
import { useLedger } from '@/components/ledger-provider';
import { rowLinker, rowLinkText } from '@/lib/row-link';

/** The label a row shows under its name when it is tied to other rows: half of
 *  a transfer between ledgers, or part of a split purchase (#905). Null for
 *  every other row. Reads every ledger's transactions, since a transfer's other
 *  half lives in the other ledger. */
export function useRowLinkLabel(): (tx: Tx) => string | null {
  const txns = useFinanceStore((s) => s.transactions);
  const { ledgers } = useLedger();
  const t = useTranslations('rowLink');
  const link = useMemo(() => rowLinker(txns, ledgers), [txns, ledgers]);
  return useCallback((tx: Tx) => rowLinkText(link(tx), t), [link, t]);
}
