import { test, expect } from 'bun:test';
import {
  addChild,
  appendSplit,
  childrenOf,
  convertGroup,
  countLeaves,
  defaultAction,
  defaultGroup,
  defaultLeaf,
  draftError,
  withAmountOp,
  draftFromRule,
  draftToRuleFields,
  fractionFromPercent,
  getAt,
  groupKind,
  hasEmptyGroup,
  isSplitBalanced,
  leavesOf,
  nextSplitFraction,
  previewDraft,
  removeAt,
  splitPercent,
  splitTotalPercent,
  updateAt,
  wrapInGroup,
} from '@/lib/rules/builder';
import { applyRules, evaluateCondition } from '@/shared/rules/engine';
import type { Action, Condition, Leaf, Rule, SplitTemplate } from '@/shared/types/rules';
import type { Tx } from '@/shared/types/transactions';

/** A new rule with its condition and its action filled in, so that a refusal is about
 *  what a test changes and not about the blanks a new draft starts with. */
const filledDraft = () => ({
  ...draftFromRule(null),
  condition: { field: 'merchant', op: 'contains', value: 'target' } as Condition,
  actions: [{ type: 'set_category', categoryId: 'food' }] as Action[],
});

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
  // Converting a NOT whose child is already the target kind unwraps it.
  const notAny: Condition = { not: { any: [defaultLeaf('merchant'), defaultLeaf('note')] } };
  expect(convertGroup(notAny as { not: Condition }, 'any')).toEqual({
    any: [defaultLeaf('merchant'), defaultLeaf('note')],
  });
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

test('fields the UI does not show survive a round-trip: caseInsensitive, in, is_null, between, root NOT, one-row split description', () => {
  const condition: Condition = {
    not: {
      any: [
        { field: 'merchant', op: 'contains', value: 'Shell', caseInsensitive: false },
        { field: 'account_id', op: 'in', value: ['chk', 'cc'] },
        { field: 'category_id', op: 'is_null' },
        { field: 'amount', op: 'between', value: [10, 25] },
      ],
    },
  };
  const actions: Action[] = [
    { type: 'add_tag', tagId: 'tag-business' },
    { type: 'split', splits: [{ fraction: 0.6, categoryId: 'food', description: 'only here' }, { fraction: 0.4, categoryId: 'shop' }] },
  ];
  const rule: Rule = { ...existingRule, condition, actions, name: null };
  const draft = draftFromRule(rule);
  const saved = draftToRuleFields(draft);
  expect(saved.condition).toEqual(condition);
  expect(saved.actions).toEqual(actions);
  expect(saved.name).toBeNull();
  expect(JSON.stringify(saved.condition)).toBe(JSON.stringify(condition));
  expect(draftError(draft, rule)).toBeNull();

  // The engine evaluates the round-tripped tree the same way.
  const t = { ...tx({}), merchant: 'shell', account: 'chk', category: null };
  expect(evaluateCondition(t, saved.condition)).toBe(evaluateCondition(t, condition));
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

test('the dialog preview evaluates the same condition and actions that save writes', () => {
  const txs: Tx[] = [
    tx({ id: 't1', merchant: 'Target', amount: -5, category: null }),
    tx({ id: 't2', merchant: 'target', amount: -50, category: 'food' }),
    tx({ id: 't3', merchant: 'Target', amount: -50, category: null }),
    tx({ id: 't4', merchant: 'Other', amount: -5, category: null }),
    tx({ id: 't5', merchant: 'Target', amount: -7, category: null, pending: true }),
    tx({ id: 't6', merchant: 'Target', amount: -7, category: null, ledgerId: 'family' }),
  ];
  // Edit the draft the way the sheet does: build a nested tree through the helpers.
  let draft = draftFromRule(null);
  draft = { ...draft, condition: nestedCondition, actions: [splitAction], priority: 42 };
  const preview = previewDraft(draft, txs, 'personal');

  // What save would write: same condition and actions, run through the engine.
  const fields = draftToRuleFields(draft);
  const savedRule: Rule = {
    id: 'preview', // the preview's own rule id; identity is the only difference
    ledgerId: 'personal',
    name: fields.name,
    priority: fields.priority,
    condition: fields.condition,
    actions: fields.actions,
    isActive: true,
    runOnEdit: false,
    lastAppliedAt: null,
  };
  const expected = txs
    .filter((t) => (t.ledgerId ?? 'personal') === 'personal' && !t.pending)
    .filter((t) => evaluateCondition(t, fields.condition));
  expect(preview.total).toBe(4);
  expect(preview.matchCount).toBe(expected.length);
  expect(preview.samples.map((t) => t.id)).toEqual(expected.slice(0, 3).map((t) => t.id));
  expect(preview.samplePatch).toEqual(applyRules(expected[0], [savedRule]));

  // A tree edited through the helpers previews identically to its saved shape.
  const unwrapped = convertGroup({ not: nestedCondition }, 'any');
  expect(groupKind(unwrapped)).toBe('any');
  const built = addChild(wrapInGroup(unwrapped, [0], 'not'), [1], defaultGroup('all'));
  const builtDraft = { ...draft, condition: built };
  const builtPreview = previewDraft(builtDraft, txs, 'personal');
  const builtSaved = draftToRuleFields(builtDraft).condition;
  expect(builtPreview.matchCount).toBe(
    txs.filter((t) => t.ledgerId === 'personal' && !t.pending && evaluateCondition(t, builtSaved)).length,
  );
});

// ---------------------------------------------------------------------------
// Split action helpers
// ---------------------------------------------------------------------------

test('split shares: percent round-trip, totals, balance', () => {
  expect(splitPercent({ fraction: 0.6, categoryId: null })).toBe(60);
  expect(splitPercent(0.3333)).toBe(33.33);
  expect(fractionFromPercent(33.3)).toBe(0.333);
  expect(splitTotalPercent(splitAction.splits)).toBe(100);
  expect(isSplitBalanced(splitAction.splits)).toBe(true);
  expect(isSplitBalanced([{ fraction: 0.5, categoryId: null }])).toBe(false);
  // A new row takes what is left of the whole.
  expect(nextSplitFraction([{ fraction: 0.7, categoryId: null }])).toBeCloseTo(0.3, 10);
  expect(nextSplitFraction(splitAction.splits)).toBe(0);
});

test('one precision everywhere: 33.33 / 66.66 shows 99.99 and is refused; 33.33 / 66.67 is 100', () => {
  const off = [{ fraction: fractionFromPercent(33.33), categoryId: 'food' }, { fraction: fractionFromPercent(66.66), categoryId: 'shop' }];
  expect(splitPercent(off[0])).toBe(33.33);
  expect(splitPercent(off[1])).toBe(66.66);
  expect(splitTotalPercent(off)).toBe(99.99);
  expect(isSplitBalanced(off)).toBe(false);
  expect(draftError({ ...filledDraft(), actions: [{ type: 'split', splits: off }] })).toBe('splitNotBalanced');

  const on = [{ fraction: fractionFromPercent(33.33), categoryId: 'food' }, { fraction: fractionFromPercent(66.67), categoryId: 'shop' }];
  expect(splitTotalPercent(on)).toBe(100);
  expect(isSplitBalanced(on)).toBe(true);
  expect(draftError({ ...filledDraft(), actions: [{ type: 'split', splits: on }] })).toBeNull();

  // Thirds typed to two decimals balance at 33.33 + 33.33 + 33.34.
  const thirds = [33.33, 33.33, 33.34].map((p) => ({ fraction: fractionFromPercent(p), categoryId: 'food' }));
  expect(splitTotalPercent(thirds)).toBe(100);
  expect(isSplitBalanced(thirds)).toBe(true);

  // Stored fractions that sum to 0.999999 display as 100 and can still be saved (a rename).
  const legacy = [{ fraction: 0.333333, categoryId: 'food' }, { fraction: 0.666666, categoryId: 'shop' }];
  expect(splitPercent(legacy[0])).toBe(33.33);
  expect(splitPercent(legacy[1])).toBe(66.67);
  expect(splitTotalPercent(legacy)).toBe(100);
  expect(isSplitBalanced(legacy)).toBe(true);
  const legacyRule: Rule = { ...existingRule, actions: [{ type: 'split', splits: legacy }] };
  const renamed = { ...draftFromRule(legacyRule), name: 'Renamed' };
  expect(draftError(renamed, legacyRule)).toBeNull();
  expect(draftToRuleFields(renamed).actions).toEqual(legacyRule.actions);
});

test('appendSplit never adds a 0% row', () => {
  // Under 100%: the new row takes the remainder.
  expect(appendSplit([{ fraction: 0.7, categoryId: 'food' }]).map(splitPercent)).toEqual([70, 30]);
  // Already 100%: the largest share (60) is halved and the new row takes the half.
  expect(appendSplit(splitAction.splits).map(splitPercent)).toEqual([30, 30, 40]);
  expect(appendSplit([{ fraction: 1, categoryId: 'food' }]).map(splitPercent)).toEqual([50, 50]);
  // An empty action starts at 100%.
  expect(appendSplit([]).map(splitPercent)).toEqual([100]);
  // Never a zero share, and the total is kept.
  let shares: SplitTemplate[] = [{ fraction: 0.6, categoryId: 'food' }, { fraction: 0.4, categoryId: 'shop' }];
  for (let i = 0; i < 6; i++) {
    shares = appendSplit(shares);
    expect(shares.every((s) => splitPercent(s) > 0)).toBe(true);
    expect(splitTotalPercent(shares)).toBe(100);
  }
});

test('a 0-fraction split row is refused on save', () => {
  const base = filledDraft();
  const withZero = {
    ...base,
    actions: [{ type: 'split' as const, splits: [{ fraction: 1, categoryId: 'food' }, { fraction: 0, categoryId: 'shop' }] }],
  };
  expect(draftError(withZero)).toBe('splitZeroRow');
});

test('the default Split action cannot be saved until every row has a category', () => {
  const base = filledDraft();
  const draft = { ...base, actions: [defaultAction('split')] };
  expect(draftError(draft)).toBe('splitNeedsCategory');
  const filled = {
    ...draft,
    actions: [{ type: 'split' as const, splits: [{ fraction: 0.5, categoryId: 'food' }, { fraction: 0.5, categoryId: 'shop' }] }],
  };
  expect(draftError(filled)).toBeNull();
});

test('an existing one-row or uncategorized split saves unchanged until it is edited', () => {
  const legacySplit: Action = { type: 'split', splits: [{ fraction: 1, categoryId: null, description: 'all' }] };
  const legacyRule: Rule = { ...existingRule, actions: [legacySplit] };
  // Opened and saved untouched (e.g. only the name changes): allowed.
  const opened = draftFromRule(legacyRule);
  expect(draftError(opened, legacyRule)).toBeNull();
  expect(draftError({ ...opened, name: 'New name' }, legacyRule)).toBeNull();
  // Also allowed when the new condition is edited but the split is not.
  const recond = { ...opened, condition: { field: 'note', op: 'contains', value: 'weekly' } as Condition };
  expect(draftError(recond, legacyRule)).toBeNull();
  // Editing the split itself (here: changing its description) brings validation in.
  const edited = {
    ...opened,
    actions: [{ type: 'split' as const, splits: [{ fraction: 1, categoryId: null, description: 'changed' }] }],
  };
  expect(draftError(edited, legacyRule)).toBe('splitNeedsTwo');
  // On a new rule the same split is refused outright.
  expect(draftError({ ...filledDraft(), actions: [legacySplit] }, null)).toBe('splitNeedsTwo');
  // Removing an earlier action shifts the split's index but does not edit it.
  const shiftedRule: Rule = { ...existingRule, actions: [{ type: 'mark_reviewed' }, legacySplit] };
  const shifted = { ...draftFromRule(shiftedRule), actions: [legacySplit] };
  expect(draftError(shifted, shiftedRule)).toBeNull();
});

test('draftError catches the saves that would do nothing', () => {
  const base = filledDraft();
  expect(draftError(base)).toBeNull();
  expect(draftError({ ...base, condition: { all: [] } })).toBe('noConditions');
  expect(draftError({ ...base, actions: [] })).toBe('noActions');
  expect(draftError({ ...base, actions: [{ type: 'split', splits: [{ fraction: 1, categoryId: null }] }] })).toBe('splitNeedsTwo');
  expect(draftError({
    ...base,
    actions: [{ type: 'split', splits: [{ fraction: 0.5, categoryId: null }, { fraction: 0.2, categoryId: null }] }],
  })).toBe('splitNotBalanced');
  // A nested empty group blocks the save.
  const emp: Condition = { all: [base.condition, { any: [] }] };
  expect(draftError({ ...base, condition: emp })).toBe('emptyGroup');
});

test('leaving "between" leaves one number behind, so the rule still compares', () => {
  const between = { field: 'amount', op: 'between', value: [10, 20] } as const satisfies Leaf;
  const over = withAmountOp({ ...between, value: [...between.value] }, 'gt');
  expect(over).toEqual({ field: 'amount', op: 'gt', value: 10 });
  expect(evaluateCondition(tx({ amount: -15 }), over)).toBe(true);
  expect(evaluateCondition(tx({ amount: -5 }), over)).toBe(false);
  expect(withAmountOp(over, 'lte')).toEqual({ field: 'amount', op: 'lte', value: 10 });
  expect(withAmountOp(over, 'between')).toEqual({ field: 'amount', op: 'between', value: [0, 0] });
});

test('an amount condition with the wrong shape of value is not saved', () => {
  const draft = (condition: unknown) => ({ ...filledDraft(), condition: { all: [condition as Leaf] } });
  expect(draftError(draft({ field: 'amount', op: 'gt', value: [10, 20] }))).toBe('amountValue');
  expect(draftError(draft({ field: 'amount', op: 'between', value: 10 }))).toBe('amountValue');
  expect(draftError(draft({ field: 'amount', op: 'gt', value: 10 }))).toBeNull();
  expect(draftError(draft({ field: 'amount', op: 'between', value: [10, 20] }))).toBeNull();
});

test('a new rule left as it opens is refused, and so is every blank condition', () => {
  expect(draftError(draftFromRule(null))).toBe('conditionText');
  const withLeaf = (leaf: unknown) => draftError({ ...filledDraft(), condition: { all: [filledDraft().condition, { any: [leaf as Leaf] }] } });
  // Every condition as the builder adds it: the ones without a usable default are refused.
  expect(Object.fromEntries((['merchant', 'amount', 'account_id', 'category_id', 'counterparty_id', 'currency', 'date_dow', 'date_dom', 'kind', 'tag_id', 'note'] as const)
    .map((field) => [field, withLeaf(defaultLeaf(field))]))).toEqual({
    merchant: 'conditionText', note: 'conditionText', account_id: 'conditionPick', category_id: 'conditionPick',
    counterparty_id: 'conditionPick', tag_id: 'conditionPick', date_dow: 'conditionDays',
    amount: null, currency: null, date_dom: null, kind: null,
  });
  // Blanks that look like something: spaces, an empty pick in a list, an emptied currency.
  expect(withLeaf({ field: 'merchant', op: 'contains', value: '   ' })).toBe('conditionText');
  expect(withLeaf({ field: 'account_id', op: 'in', value: ['chk', ''] })).toBe('conditionPick');
  expect(withLeaf({ field: 'currency', op: 'is', value: '' })).toBe('conditionCurrency');
  // "Is empty" needs no value.
  expect(withLeaf({ field: 'category_id', op: 'is_null' })).toBeNull();
  expect(withLeaf({ field: 'counterparty_id', op: 'is_null' })).toBeNull();
});

test('every action needs what it sets', () => {
  const withAction = (action: Action) => draftError({ ...filledDraft(), actions: [{ type: 'mark_reviewed' }, action] });
  expect(withAction(defaultAction('set_category'))).toBe('actionCategory');
  expect(withAction(defaultAction('set_counterparty'))).toBe('actionCounterparty');
  expect(withAction(defaultAction('add_tag'))).toBe('actionTag');
  expect(withAction(defaultAction('remove_tag'))).toBe('actionTag');
  expect(withAction(defaultAction('set_merchant'))).toBe('actionMerchant');
  expect(withAction(defaultAction('set_note'))).toBe('actionNote');
  expect(withAction(defaultAction('set_kind'))).toBeNull();
  expect(withAction(defaultAction('mark_reviewed'))).toBeNull();
});

test('a blank condition of an older rule may stay while it is renamed, but a second one is new', () => {
  const blankNote: Leaf = { field: 'note', op: 'contains', value: '' };
  const old: Rule = { ...existingRule, condition: { all: [blankNote] }, actions: [{ type: 'mark_reviewed' }] };
  const opened = draftFromRule(old);
  expect(draftError({ ...opened, name: 'Renamed' }, old)).toBeNull();
  expect(draftError({ ...opened, condition: { all: [blankNote, blankNote] } }, old)).toBe('conditionText');
  // Moved into a group it is still the stored one.
  expect(draftError({ ...opened, condition: { any: [{ not: blankNote }] } }, old)).toBeNull();
});
