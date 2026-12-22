'use client';

import type { Ledger } from '@/components/ledger-provider';
import { useMoney } from '@/components/use-money';
import { useToday } from '@/components/use-today';
import { netWorthTotals, savingsRate } from '@/lib/select';
import { useFinanceStore } from '@/lib/store';

/** What a ledger is worth and did this month, each in that ledger's own display
 *  currency: pass `currency` on to Amount with the figure. For any ledger, active or
 *  not. The same figures as on its Accounts page and in its Insights. */
export function useLedgerFigures() {
  const { convert } = useMoney();
  const today = useToday();
  const accounts = useFinanceStore((s) => s.accounts);
  const transactions = useFinanceStore((s) => s.transactions);
  const displayCurrencies = useFinanceStore((s) => s.displayCurrencyByLedger);

  return (ledger: Ledger) => {
    const currency = displayCurrencies[ledger.id] ?? ledger.base;
    const shown = (inBase: number) => convert(inBase, ledger.base, currency);
    const month = savingsRate(transactions, ledger.id, today?.slice(0, 7) ?? '');
    return {
      currency,
      netWorth: shown(netWorthTotals(accounts, ledger.id, (amount, from) => convert(amount, from, ledger.base), ledger.base).netWorth),
      income: shown(month.income),
      spent: shown(month.spent),
    };
  };
}
