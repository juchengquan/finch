'use client';

import { useMemo } from 'react';
import { currenciesInUse, effectiveTrackedCurrencies, trackedAfterActivating } from '@/shared/currencies';
import { HUB_CURRENCY } from '@/shared/fx';
import { useFinanceStore } from '@/lib/store';

/** Which currencies are switched on in Currencies & rates, and how to change that. */
export function useTrackedCurrencies() {
  const stored = useFinanceStore((s) => s.trackedCurrencies);
  const accounts = useFinanceStore((s) => s.accounts);
  const ledgers = useFinanceStore((s) => s.ledgers);
  const rates = useFinanceStore((s) => s.exchangeRates);
  const setTracked = useFinanceStore((s) => s.setTrackedCurrencies);
  return useMemo(() => {
    const inUse = currenciesInUse(accounts, ledgers, rates);
    const tracked = effectiveTrackedCurrencies(stored, inUse);
    return {
      tracked,
      /** What lists put first: the hub, those that are on, and those in use though
       *  they were switched off. */
      first: new Set([HUB_CURRENCY, ...tracked, ...inUse]),
      setTracked,
      /** Switch `code` on if it isn't. What counts is how things were when this was
       *  drawn, so it can be called after the write that brings the currency into use. */
      activate: (code: string) => {
        const next = trackedAfterActivating(code, tracked);
        if (next) setTracked(next);
      },
    };
  }, [stored, accounts, ledgers, rates, setTracked]);
}
