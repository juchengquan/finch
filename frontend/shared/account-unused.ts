// Whether an account can be deleted outright instead of archived. The page offers Delete
// by it, and the server refuses by the same rules (`deleteAccount`).

import type { Condition } from '@/shared/types/rules';
import type { ProjectedState } from '@/shared/types/state';

type State = Pick<ProjectedState, 'accounts' | 'transactions' | 'holdings' | 'scheduled' | 'budgets' | 'rules'>;

/** Whether a rule's condition names the account anywhere. One that can't be read doesn't. */
export function conditionNamesAccount(condition: Condition, accountId: string): boolean {
  if (typeof condition !== 'object' || condition === null) return false;
  if ('all' in condition) return condition.all.some((c) => conditionNamesAccount(c, accountId));
  if ('any' in condition) return condition.any.some((c) => conditionNamesAccount(c, accountId));
  if ('not' in condition) return conditionNamesAccount(condition.not, accountId);
  if (condition.field !== 'account_id') return false;
  return Array.isArray(condition.value) ? condition.value.includes(accountId) : condition.value === accountId;
}

/**
 * Nothing refers to the account: no transaction, posted or pending, no holding, no
 * scheduled item, budget or rule. An opening balance alone doesn't count, and is deleted
 * with it.
 */
export function accountUnused(state: State, accountId: string): boolean {
  return !(
    state.transactions.some((t) => t.account === accountId)
    || state.holdings.some((h) => h.accountId === accountId)
    // The holdings of an archived account aren't in the state.
    || state.accounts.some((a) => a.id === accountId && a.archivedHoldings)
    || state.scheduled.some((s) => s.accountId === accountId || s.fromAccountId === accountId || s.splits?.some((split) => split.accountId === accountId))
    || state.budgets.some((b) => b.accountIds?.includes(accountId))
    || state.rules.some((r) => conditionNamesAccount(r.condition, accountId))
  );
}
