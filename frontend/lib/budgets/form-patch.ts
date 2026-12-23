// Builds the updateBudget patch from the budget form: only the fields the user
// actually changed. The server stages an amount-only edit on a recurring budget
// (pending_amount → applied at the next period boundary); sending every field
// made every save a multi-field patch, so that rule never fired.
import type { BudgetPatch, BudgetRow, BudgetType } from '@/lib/db/domain/budgets/types';

export interface BudgetFormValues {
  name: string;
  type: BudgetType;
  groupId: string | null;
  amount: number;
  isRecurring: number;
  rollover: number;
  /** The most it carries over; null for no limit. */
  rolloverLimit: number | null;
  /** 'YYYY-MM-DD' and 'HH:mm', or null. */
  endDate: string | null;
  endTime: string | null;
  accountIds: string[];
  categoryIds: string[];
  tagIds: string[];
  counterpartyIds: string[];
  saved: number;
}

const sameIds = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
};

/** A budget's end as the form shows and saves it: a day and a time to the minute. */
export const budgetEnd = (b: Pick<BudgetRow, 'endDate' | 'endTime'>) => ({
  date: b.endDate?.slice(0, 10) || null,
  time: (b.endDate && b.endTime?.slice(0, 5)) || null,
});

export function budgetEditPatch(budget: BudgetRow, next: BudgetFormValues): BudgetPatch {
  const patch: BudgetPatch = {};
  if (next.name !== budget.name) patch.name = next.name;
  if (next.type !== budget.type) patch.type = next.type;
  if (next.groupId !== (budget.groupId ?? null)) patch.groupId = next.groupId;
  if (next.amount !== budget.amount) patch.amount = next.amount;
  if (next.isRecurring !== budget.isRecurring) patch.isRecurring = next.isRecurring;
  if (next.rollover !== budget.rollover) patch.rollover = next.rollover;
  // With the switch off the limit isn't on the form and does nothing, so it stays as it is.
  if (next.type === 'expense' && next.rollover === 1 && next.rolloverLimit !== (budget.rolloverLimit ?? null)) patch.rolloverLimit = next.rolloverLimit;
  const end = budgetEnd(budget);
  if (next.endDate !== end.date) patch.endDate = next.endDate;
  if (next.endTime !== end.time) patch.endTime = next.endTime;
  if (!sameIds(next.accountIds, budget.accountIds ?? [])) patch.accountIds = next.accountIds;
  if (!sameIds(next.categoryIds, budget.categoryIds ?? [])) patch.categoryIds = next.categoryIds;
  if (next.type === 'income') {
    if (!sameIds(next.tagIds, budget.tagIds ?? [])) patch.tagIds = next.tagIds;
    if (!sameIds(next.counterpartyIds, budget.counterpartyIds ?? [])) patch.counterpartyIds = next.counterpartyIds;
    if (next.saved !== budget.saved) patch.saved = next.saved;
  }
  return patch;
}
