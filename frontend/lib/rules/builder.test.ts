import { test, expect } from 'bun:test';
import {
  addChild,
  childrenOf,
  convertGroup,
  countLeaves,
  defaultGroup,
  defaultLeaf,
  draftError,
  draftFromRule,
  draftToRuleFields,
  fractionFromPercent,
  getAt,
  groupKind,
  hasEmptyGroup,
  isSplitBalanced,
  leavesOf,
  nextSplitFraction,
  removeAt,
  splitPercent,
  splitTotalPercent,
  updateAt,
  wrapInGroup,
} from '@/lib/rules/builder';
import { applyRules, evaluateCondition } from '@/lib/rules/engine';
import type { Action, Condition, Rule } from '@/lib/rules/types';
import type { Tx } from '@/lib/store';

// ---------------------------------------------------------------------------
// Path editing
// ---------------------------------------------------------------------------

test('getAt walks a nested tree and stops at a bad path', () => {
  const tree: Condition = { all: [defaultLeaf('merchant'), { any: [defaultLeaf('amount')] }] };
  expect(getAt(tree, [])).toBe(tree);
  expect(getAt(tree, [1, 0])).toEqual(defaultLeaf('amount'));
  expect(getAt(tree, [2])).toBeUndefined();
  expect(getAt(tree, [0, 0])).toBeUndefined(); // a leaf has no children
});

test('updateAt replaces only the node at the path', () => {
  const tree: Condition = { any: [defaultLeaf('merchant'), { not: defaultLeaf('note') }] };
  const next = updateAt(tree, [1, 0], () => ({ field: 'currency', op: 'is', value: 'EUR' }));
  expect(next).toEqual({
    any: [defaultLeaf('merchant'), { not: { field: 'currency', op: 'is', value: 'EUR' } }],
  });
  // Untouched branches keep their identity.
  expect(childrenOf(next)[0]).toBe(childrenOf(tree)[0]);
});

test('addChild nests a group inside a group and wraps a leaf in ALL', () => {
  const flat: Condition = { all: [defaultLeaf('merchant')] };
  const nested = addChild(flat, [], defaultGroup('any'));
  expect(nested).toEqual({
    all: [defaultLeaf('merchant'), { any: [defaultLeaf('merchant')] }],
  });
  const deeper = addChild(nested, [1], defaultLeaf('note'));
  expect(childrenOf(getAt(deeper, [1])!)).toHaveLength(2);
  // Adding to a leaf (path [0]) turns it into an ALL of the old and new leaf.
  const onLeaf = addChild(flat, [0], defaultLeaf('note'));
  expect(groupKind(getAt(onLeaf, [0])!)).toBe('all');
  expect(countLeaves(onLeaf)).toBe(2);
});

test('wrapInGroup nests an existing leaf under ALL / ANY / NOT', () => {
  const tree: Condition = { all: [defaultLeaf('merchant')] };
  expect(wrapInGroup(tree, [0], 'any')).toEqual({ all: [{ any: [defaultLeaf('merchant')] }] });
  expect(wrapInGroup(tree, [0], 'not')).toEqual({ all: [{ not: defaultLeaf('merchant') }] });
});

test('removeAt drops a group, and removing a NOT\'s child drops the NOT', () => {
  const tree: Condition = {
    all: [defaultLeaf('merchant'), { any: [defaultLeaf('amount'), defaultLeaf('kind')] }],
  };
  const withoutGroup = removeAt(tree, [1]);
  expect(withoutGroup).toEqual({ all: [defaultLeaf('merchant')] });

  const notTree: Condition = { all: [{ not: defaultLeaf('note') }] };
  expect(removeAt(notTree, [0, 0])).toEqual({ all: [] });
  // Removing the root is a no-op.
  expect(removeAt(tree, [])).toBe(tree);
});

test('convertGroup keeps children and folds several into a NOT', () => {
  const any: Condition = { any: [defaultLeaf('merchant'), defaultLeaf('note')] };
  expect(convertGroup(any as { any: Condition[] }, 'all')).toEqual({
    all: [defaultLeaf('merchant'), defaultLeaf('note')],
  });
  expect(convertGroup(any as { any: Condition[] }, 'not')).toEqual({
    not: { all: [defaultLeaf('merchant'), defaultLeaf('note')] },
  });
  expect(convertGroup({ not: defaultLeaf('note') }, 'any')).toEqual({ any: [defaultLeaf('note')] });
});

test('countLeaves / leavesOf / hasEmptyGroup read the whole tree', () => {
  const tree: Condition = {
    all: [
      defaultLeaf('merchant'),
      { any: [{ not: defaultLeaf('amount') }, { all: [] }] },
    ],
  };
  expect(countLeaves(tree)).toBe(2);
  expect(leavesOf(tree).map((l) => l.field)).toEqual(['merchant', 'amount']);
  expect(hasEmptyGroup(tree)).toBe(true);
  expect(hasEmptyGroup({ all: [defaultLeaf('merchant')] })).toBe(false);
});

// ---------------------------------------------------------------------------
// Draft round-trip
// ---------------------------------------------------------------------------

const nestedCondition: Condition = {
  all: [
    { field: 'merchant', op: 'contains', value: 'target' },
    {
      any: [
        { field: 'amount', op: 'lt', value: 10 },
        { not: { field: 'category_id', op: 'is_null' } },
      ],
    },
  ],
};

const splitAction: Action = {
  type: 'split',
  splits: [
    { fraction: 0.6, categoryId: 'food', description: 'groceries' },
    { fraction: 0.4, categoryId: 'shop' },
  ],
};

const existingRule: Rule = {
  id: 'r1',
  ledgerId: 'personal',
  name: 'Target',
  priority: 42,
  condition: nestedCondition,
  actions: [{ type: 'set_note', note: 'from rule' }, splitAction],
  isActive: false,
  runOnEdit: true,
  lastAppliedAt: null,
};

test('an existing rule with nested groups and a split action opens and saves unchanged', () => {
  const draft = draftFromRule(existingRule);
  const saved = draftToRuleFields(draft);
  expect(saved.condition).toEqual(nestedCondition);
  expect(saved.actions).toEqual(existingRule.actions);
  expect(saved).toEqual({
    name: 'Target',
    priority: 42,
    condition: nestedCondition,
    actions: existingRule.actions,
    isActive: false,
    runOnEdit: true,
  });
});

test('a rule with a bare leaf condition round-trips without wrapping it', () => {
  const bare: Rule = { ...existingRule, condition: defaultLeaf('merchant'), actions: [{ type: 'mark_reviewed' }] };
  const saved = draftToRuleFields(draftFromRule(bare));
  expect(saved.condition).toEqual(defaultLeaf('merchant'));
});

test('a nested tree built through the helpers round-trips through the draft', () => {
  // Start from a single leaf and build ALL(merchant, ANY(amount, NOT(kind)))
  let tree: Condition = defaultLeaf('merchant');
  tree = addChild(tree, [], defaultGroup('any'));
  tree = addChild(tree, [1], defaultLeaf('amount'));
  tree = wrapInGroup(tree, [1, 1], 'not');
  tree = updateAt(tree, [1, 1, 0], () => defaultLeaf('kind'));

  expect(tree).toEqual({
    all: [
      defaultLeaf('merchant'),
      { any: [defaultLeaf('merchant'), { not: defaultLeaf('kind') }] },
    ],
  });

  const draft = { ...draftFromRule(null), condition: tree, actions: [splitAction] };
  expect(draftToRuleFields(draft).condition).toEqual(tree);
});

// ---------------------------------------------------------------------------
// Preview matches the engine
// ---------------------------------------------------------------------------

const tx = (over: Partial<Tx>): Tx => ({
  id: 'x',
  merchant: 'Target',
  category: 'food',
  amount: -20,
  currency: 'USD',
  account: 'cc',
  date: '2026-05-02',
  pending: false,
  ledgerId: 'personal',
  kind: 'expense',
  ...over,
});

test('the preview condition matches the engine for a nested rule', () => {
  const txs: Tx[] = [
    tx({ id: 't1', merchant: 'Target', amount: -5, category: null }),
    tx({ id: 't2', merchant: 'target', amount: -50, category: 'food' }),
    tx({ id: 't3', merchant: 'Target', amount: -50, category: null }),
    tx({ id: 't4', merchant: 'Other', amount: -5, category: null }),
  ];
  const matched = txs.filter((t) => evaluateCondition(t, nestedCondition)).map((t) => t.id);
  expect(matched).toEqual(['t1', 't2']);

  // The split action reaches the sample's patch intact.
  const rule: Rule = { ...existingRule, isActive: true, condition: nestedCondition, actions: [splitAction] };
  const patch = applyRules(txs[0], [rule]);
  expect(patch.appliedRuleIds).toEqual(['r1']);
  expect(patch.splits).toEqual(splitAction.splits);
});

// ---------------------------------------------------------------------------
// Split action helpers
// ---------------------------------------------------------------------------

test('split shares: percent round-trip, totals, balance', () => {
  expect(splitPercent({ fraction: 0.6, categoryId: null })).toBe(60);
  expect(fractionFromPercent(33.3)).toBeCloseTo(0.333, 10);
  expect(splitTotalPercent(splitAction.splits)).toBe(100);
  expect(isSplitBalanced(splitAction.splits)).toBe(true);
  expect(isSplitBalanced([{ fraction: 0.5, categoryId: null }])).toBe(false);
  // A new row takes what is left of the whole.
  expect(nextSplitFraction([{ fraction: 0.7, categoryId: null }])).toBeCloseTo(0.3, 10);
  expect(nextSplitFraction(splitAction.splits)).toBe(0);
});

test('draftError catches the saves that would do nothing', () => {
  const base = draftFromRule(null);
  expect(draftError(base)).toBeNull();
  expect(draftError({ ...base, condition: { all: [] } })).toBe('noConditions');
  expect(draftError({ ...base, actions: [] })).toBe('noActions');
  expect(draftError({ ...base, actions: [{ type: 'split', splits: [{ fraction: 1, categoryId: null }] }] })).toBe('splitNeedsTwo');
  expect(draftError({
    ...base,
    actions: [{ type: 'split', splits: [{ fraction: 0.5, categoryId: null }, { fraction: 0.2, categoryId: null }] }],
  })).toBe('splitNotBalanced');
});
