import { test, expect } from 'bun:test';
import { budgetEditPatch, type BudgetFormValues } from '@/lib/budgets/form-patch';
import type { BudgetRow } from '@/lib/db/domain/budgets/types';

const budget = (p: Partial<BudgetRow> = {}): BudgetRow => ({
  id: 'bgt-1',
  ledgerId: 'personal',
  groupId: null,
  name: 'Groceries',
  type: 'expense',
  amount: 500,
  saved: 0,
  carryForward: 0,
  frequency: 'monthly',
  startDate: '2026-05-01',
  endDate: null,
  isRecurring: 1,
  rollover: 0,
  rolloverLimit: null,
  pendingAmount: null,
  lastRolledPeriod: null,
  accountIds: ['chk'],
  categoryIds: ['food'],
  tagIds: [],
  counterpartyIds: [],
  warningPct: 80,
  notes: null,
  icon: null,
  color: null,
  ...p,
});

const values = (b: BudgetRow, p: Partial<BudgetFormValues> = {}): BudgetFormValues => ({
  name: b.name,
  type: b.type,
  groupId: b.groupId,
  amount: b.amount,
  isRecurring: b.isRecurring,
  rollover: b.rollover,
  rolloverLimit: b.rolloverLimit,
  endDate: b.endDate,
  endTime: b.endTime ?? null,
  accountIds: b.accountIds ?? [],
  categoryIds: b.categoryIds ?? [],
  tagIds: b.tagIds ?? [],
  counterpartyIds: b.counterpartyIds ?? [],
  saved: b.saved,
  ...p,
});

test('an amount-only edit sends only { amount }, so the server stages it', () => {
  const b = budget();
  expect(budgetEditPatch(b, values(b, { amount: 650 }))).toEqual({ amount: 650 });
});

test('an unchanged form sends an empty patch', () => {
  const b = budget();
  expect(budgetEditPatch(b, values(b))).toEqual({});
});

test('a change alongside the amount sends both fields and no staging happens', () => {
  const b = budget();
  expect(budgetEditPatch(b, values(b, { amount: 650, name: 'Food' }))).toEqual({
    amount: 650,
    name: 'Food',
  });
});

test('id lists compare order-insensitively and income-only fields are sent when changed', () => {
  const b = budget({ type: 'income', isRecurring: 0, amount: 3000, tagIds: ['tag-a'], counterpartyIds: ['cp-1'] });
  expect(budgetEditPatch(b, values(b, { accountIds: ['chk'], categoryIds: ['food'] }))).toEqual({});
  expect(budgetEditPatch(b, values(b, {
    tagIds: ['tag-a', 'tag-b'],
    counterpartyIds: ['cp-2'],
    saved: 120,
  }))).toEqual({
    tagIds: ['tag-a', 'tag-b'],
    counterpartyIds: ['cp-2'],
    saved: 120,
  });
});

test('a limit on what carries over: set, changed and cleared alone, and kept while the switch is off', () => {
  const b = budget({ rollover: 1, rolloverLimit: 50 });
  expect(budgetEditPatch(b, values(b))).toEqual({});
  expect(budgetEditPatch(b, values(b, { rolloverLimit: 0 }))).toEqual({ rolloverLimit: 0 });
  expect(budgetEditPatch(b, values(b, { rolloverLimit: null }))).toEqual({ rolloverLimit: null });
  expect(budgetEditPatch(b, values(b, { rollover: 0, rolloverLimit: null }))).toEqual({ rollover: 0 });
});

test('a target date: what iOS stored is no change, and clearing clears the time with it', () => {
  const b = budget({ type: 'income', isRecurring: 0, endDate: '2027-06-30', endTime: '18:00' });
  expect(budgetEditPatch(b, values(b))).toEqual({});
  expect(budgetEditPatch(b, values(b, { endDate: '2027-07-31' }))).toEqual({ endDate: '2027-07-31' });
  expect(budgetEditPatch(b, values(b, { endDate: null, endTime: null }))).toEqual({ endDate: null, endTime: null });
});

test('expense edits never send income-only fields', () => {
  const b = budget();
  expect(budgetEditPatch(b, values(b, { tagIds: ['tag-a'], saved: 50 }))).toEqual({});
});
