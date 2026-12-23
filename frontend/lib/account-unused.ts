// Whether an account can be deleted outright instead of archived.

import type { Condition } from '@/lib/rules/types';
import type { FinanceState } from '@/lib/store/state';

type State = Pick<FinanceState, 'transactions' | 'holdings' | 'scheduled' | 'budgets' | 'rules'>;

const names = (condition: Condition, accountId: string): boolean => {
  if ('all' in condition) return condition.all.some((c) => names(c, accountId));
  if ('any' in condition) return condition.any.some((c) => names(c, accountId));
  if ('not' in condition) return names(condition.not, accountId);
  if (condition.field !== 'account_id') return false;
  return condition.op === 'in' ? condition.value.includes(accountId) : condition.value === accountId;
};

/**
 * Nothing refers to the account: no transaction, posted or pending, no holding, no
 * scheduled item, budget or rule. An opening balance alone doesn't count, and is deleted
 * with it.
 *
 * The server refuses the first three by itself. It would leave a budget or a rule with an
 * account that is gone, so those are only checked here.
 */
export function accountUnused(state: State, accountId: string): boolean {
  return !(
    state.transactions.some((t) => t.account === accountId)
    || state.holdings.some((h) => h.accountId === accountId)
    || state.scheduled.some((s) => s.accountId === accountId || s.fromAccountId === accountId || s.splits?.some((split) => split.accountId === accountId))
    || state.budgets.some((b) => b.accountIds?.includes(accountId))
    || state.rules.some((r) => names(r.condition, accountId))
  );
}
