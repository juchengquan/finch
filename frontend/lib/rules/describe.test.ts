import { expect, test } from 'bun:test';
import { describeCondition } from './describe';

test('an amount is described without a currency: the rule compares what was paid, in whatever currency', () => {
  expect(describeCondition({ field: 'amount', op: 'gt', value: 50 })).toBe('amount > 50');
  expect(describeCondition({ field: 'amount', op: 'eq', value: 9.99 })).toBe('amount = 9.99');
  expect(describeCondition({ field: 'amount', op: 'between', value: [10, 20] })).toBe('amount between 10 AND 20');
});
