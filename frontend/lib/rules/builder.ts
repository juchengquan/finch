// Pure helpers behind the rule builder: editing the recursive condition tree
// by path, the draft <-> rule conversions, split-share maths and the live
// preview. No React, no I/O, so the round-trip behaviour (open a rule, save it
// untouched) and the preview are unit-testable.
//
// The tree is edited in place as a `Condition` (the same shape the engine
// evaluates) rather than a lossy flat form: anything the editor does not
// understand is still carried through a save unchanged.

import { applyRules, evaluateCondition } from '@/shared/rules/engine';
import type { Action, Condition, Leaf, Rule, RulePatch, SplitTemplate, TxKind } from '@/shared/types/rules';
import type { Tx } from '@/shared/types/transactions';

export type ConditionPath = readonly number[];

/** A combinator node: all / any / not. */
export type GroupCondition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export type GroupKind = 'all' | 'any' | 'not';

export const KIND_VALUES: TxKind[] = ['expense', 'income', 'transfer', 'refund', 'adjustment'];

export const FIELD_VALUES: Leaf['field'][] = [
  'merchant',
  'amount',
  'account_id',
  'category_id',
  'counterparty_id',
  'currency',
  'date_dow',
  'date_dom',
  'kind',
  'tag_id',
  'note',
];

export const ACTION_VALUES: Action['type'][] = [
  'set_category',
  'add_tag',
  'remove_tag',
  'set_counterparty',
  'set_merchant',
  'set_note',
  'set_kind',
  'mark_reviewed',
  'split',
];

// ---------------------------------------------------------------------------
// Tree shape
// ---------------------------------------------------------------------------

export function isGroup(c: Condition): c is GroupCondition {
  return 'all' in c || 'any' in c || 'not' in c;
}

export function groupKind(c: Condition): GroupKind | null {
  if ('all' in c) return 'all';
  if ('any' in c) return 'any';
  if ('not' in c) return 'not';
  return null;
}

/** A group's children in order; `not` has exactly one. A leaf has none. */
export function childrenOf(c: Condition): Condition[] {
  if ('all' in c) return c.all;
  if ('any' in c) return c.any;
  if ('not' in c) return [c.not];
  return [];
}

/** Rebuild a group with new children, keeping its kind. */
export function withChildren(c: GroupCondition, children: Condition[]): GroupCondition {
  if ('all' in c) return { all: children };
  if ('any' in c) return { any: children };
  // `not` wraps exactly one condition; an emptied one is represented as
  // NOT(always) = never, so the editor never has to hold an invalid shape.
  return { not: children[0] ?? { all: [] } };
}

/**
 * Switch a group's kind, keeping its children (`not` wraps them in one group
 * when there are several). Converting a NOT back to ALL/ANY unwraps a child
 * that is already a group of the target kind — NOT (a OR b) becomes a OR b
 * rather than a single-child ANY around an OR.
 */
export function convertGroup(c: GroupCondition, kind: GroupKind): GroupCondition {
  if (kind === groupKind(c)) return c;
  if (kind === 'not') {
    const children = childrenOf(c);
    return { not: children.length === 1 ? children[0] : { all: children } };
  }
  if ('not' in c) {
    const inner = c.not;
    if (isGroup(inner) && groupKind(inner) === kind) return inner as GroupCondition;
    return kind === 'all' ? { all: [inner] } : { any: [inner] };
  }
  return kind === 'all' ? { all: childrenOf(c) } : { any: childrenOf(c) };
}

/** The node at `path`, or undefined if the path does not exist. */
export function getAt(root: Condition, path: ConditionPath): Condition | undefined {
  let node: Condition = root;
  for (const i of path) {
    const children = childrenOf(node);
    if (!Number.isInteger(i) || i < 0 || i >= children.length) return undefined;
    node = children[i];
  }
  return node;
}

/** Replace the node at `path` (the root for an empty path) with `fn`'s result. */
export function updateAt(
  root: Condition,
  path: ConditionPath,
  fn: (node: Condition) => Condition,
): Condition {
  if (path.length === 0) return fn(root);
  const [index, ...rest] = path;
  const children = childrenOf(root);
  if (!isGroup(root) || index < 0 || index >= children.length) return root;
  const next = updateAt(children[index], rest, fn);
  return withChildren(root, children.map((child, i) => (i === index ? next : child)));
}

export function replaceAt(root: Condition, path: ConditionPath, next: Condition): Condition {
  return updateAt(root, path, () => next);
}

/** Append a child to the group at `path` (a leaf there becomes an ALL of both). */
export function addChild(root: Condition, path: ConditionPath, child: Condition): Condition {
  return updateAt(root, path, (node) =>
    isGroup(node) ? withChildren(node, [...childrenOf(node), child]) : { all: [node, child] },
  );
}

/** Wrap the node at `path` in a new group of `kind`. */
export function wrapInGroup(root: Condition, path: ConditionPath, kind: GroupKind): Condition {
  return updateAt(root, path, (node) => {
    if (kind === 'not') return { not: node };
    return kind === 'all' ? { all: [node] } : { any: [node] };
  });
}

/**
 * Remove the node at `path`. Removing the only child of a NOT removes the NOT
 * itself (a NOT always wraps exactly one condition); removing the root is a
 * no-op. An emptied ALL/ANY is kept as an empty group (draftError blocks a
 * save while one is present).
 */
export function removeAt(root: Condition, path: ConditionPath): Condition {
  if (path.length === 0) return root;
  const parentPath = path.slice(0, -1);
  const index = path[path.length - 1];
  const parent = getAt(root, parentPath);
  if (!parent || !isGroup(parent)) return root;
  if (groupKind(parent) === 'not') {
    // The NOT's single child: drop the wrapper, not just the child.
    return parentPath.length === 0 ? { all: [] } : removeAt(root, parentPath);
  }
  return updateAt(root, parentPath, (node) =>
    isGroup(node) ? withChildren(node, childrenOf(node).filter((_, i) => i !== index)) : node,
  );
}

/** Every leaf in the tree, in order. */
export function leavesOf(c: Condition): Leaf[] {
  if (!isGroup(c)) return [c];
  return childrenOf(c).flatMap(leavesOf);
}

export function countLeaves(c: Condition): number {
  return leavesOf(c).length;
}

/** Empty ALL/ANY groups evaluate as always/never; the builder flags them and
 *  refuses to save while one is present. */
export function hasEmptyGroup(c: Condition): boolean {
  if (!isGroup(c)) return false;
  if (groupKind(c) !== 'not' && childrenOf(c).length === 0) return true;
  return childrenOf(c).some(hasEmptyGroup);
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

export function defaultLeaf(field: Leaf['field']): Leaf {
  switch (field) {
    case 'merchant': return { field, op: 'contains', value: '' };
    case 'amount': return { field, op: 'lt', value: 10 };
    case 'account_id': return { field, op: 'is', value: '' };
    case 'category_id': return { field, op: 'is', value: '' };
    case 'counterparty_id': return { field, op: 'is', value: '' };
    case 'currency': return { field, op: 'is', value: 'USD' };
    case 'date_dow': return { field, op: 'in', value: [] };
    case 'date_dom': return { field, op: 'eq', value: 1 };
    case 'kind': return { field, op: 'is', value: 'expense' };
    case 'tag_id': return { field, op: 'has', value: '' };
    case 'note': return { field, op: 'contains', value: '' };
  }
}

type AmountLeaf = Extract<Leaf, { field: 'amount' }>;

/** An amount condition with another operator. "between" takes two numbers and the
 *  others one: the first stays when leaving it, and entering it starts over. */
export function withAmountOp(leaf: AmountLeaf, op: AmountLeaf['op']): AmountLeaf {
  if (op === 'between') return leaf.op === 'between' ? leaf : { field: 'amount', op, value: [0, 0] };
  return { field: 'amount', op, value: Number(Array.isArray(leaf.value) ? leaf.value[0] : leaf.value) || 0 };
}

/** Whether an amount condition has the value its operator takes. One saved by an older
 *  build may not: it compares a number with a pair, which never matches. */
const amountFits = (leaf: Leaf) => leaf.field !== 'amount' || Array.isArray(leaf.value) === (leaf.op === 'between');

/** A new group, seeded with one leaf so it is usable immediately. */
export function defaultGroup(kind: GroupKind): GroupCondition {
  const leaf = defaultLeaf('merchant');
  if (kind === 'not') return { not: leaf };
  return kind === 'all' ? { all: [leaf] } : { any: [leaf] };
}

export function defaultAction(type: Action['type']): Action {
  switch (type) {
    case 'set_category': return { type, categoryId: null };
    case 'add_tag': return { type, tagId: '' };
    case 'remove_tag': return { type, tagId: '' };
    case 'set_counterparty': return { type, counterpartyId: null };
    case 'set_merchant': return { type, merchant: '' };
    case 'set_note': return { type, note: '' };
    case 'set_kind': return { type, kind: 'expense' };
    case 'mark_reviewed': return { type };
    case 'split':
      return {
        type,
        splits: [
          { fraction: 0.5, categoryId: null },
          { fraction: 0.5, categoryId: null },
        ],
      };
  }
}

// ---------------------------------------------------------------------------
// Split action
//
// Shares are stored as fractions of the parent amount. The editor works in
// percentages with two decimals (a fraction to four decimals) and never
// shows more; every rounded value comes from the same helper, so the total on
// screen, the balance check and the stored fraction always agree.
// ---------------------------------------------------------------------------

const clampPercent = (p: number) => Math.min(100, Math.max(0, p));

/** A split's share as a percentage, rounded to two decimals. Accepts a whole
 *  row or a bare fraction. */
export function splitPercent(s: SplitTemplate | number): number {
  const f = typeof s === 'number' ? s : s.fraction;
  return Math.round(f * 10000) / 100;
}

/** The sum of the per-row displayed percentages — the same rounded value the
 *  total label shows and `isSplitBalanced` checks. */
export function splitTotalPercent(splits: SplitTemplate[]): number {
  return Math.round(splits.reduce((sum, s) => sum + splitPercent(s), 0) * 100) / 100;
}

/** Shares are balanced when the displayed total is exactly 100%. */
export function isSplitBalanced(splits: SplitTemplate[]): boolean {
  return splitTotalPercent(splits) === 100;
}

/** Percent typed in the editor -> stored fraction, clamped to 0..100 and
 *  rounded to two decimals of percent (four of fraction). */
export function fractionFromPercent(percent: number): number {
  const p = Number.isFinite(percent) ? clampPercent(percent) : 0;
  return Math.round(p * 100) / 10000;
}

/** The share left over after the existing rows, rounded like the input. */
export function nextSplitFraction(splits: SplitTemplate[]): number {
  const used = splits.reduce((sum, s) => sum + fractionFromPercent(splitPercent(s)), 0);
  const rest = Math.round((1 - used) * 10000) / 10000;
  return rest > 0 ? rest : 0;
}

/**
 * Add a split row without ever creating a 0% row. If the existing shares
 * leave something of the whole, the new row gets that remainder; if they
 * already fill it, the largest share is halved and the new row takes half.
 */
export function appendSplit(splits: SplitTemplate[]): SplitTemplate[] {
  if (splits.length === 0) return [{ fraction: 1, categoryId: null }];
  const rest = nextSplitFraction(splits);
  if (rest > 0) return [...splits, { fraction: rest, categoryId: null }];

  let maxIndex = 0;
  for (let i = 1; i < splits.length; i++) {
    if (splits[i].fraction > splits[maxIndex].fraction) maxIndex = i;
  }
  const largest = splits[maxIndex].fraction;
  const half = fractionFromPercent(splitPercent(largest) / 2);
  const other = Math.round((largest - half) * 10000) / 10000;
  // A share too small to halve keeps its row; the new one gets nothing this
  // time rather than a 0% row that would be refused on save.
  if (half <= 0 || other <= 0) return splits;
  return splits.flatMap((s, i) =>
    i === maxIndex
      ? [{ ...s, fraction: half }, { fraction: other, categoryId: null }]
      : [s],
  );
}

// ---------------------------------------------------------------------------
// Draft <-> rule
// ---------------------------------------------------------------------------

/** The editable state of the sheet. `condition` keeps the stored tree shape
 *  exactly, so opening and saving a rule without edits round-trips it. */
export interface RuleDraft {
  name: string;
  priority: number;
  isActive: boolean;
  runOnEdit: boolean;
  condition: Condition;
  actions: Action[];
}

/** Optional seed for a fresh-rule draft (the "always categorize X as Y?"
 *  prompt). Ignored when an existing rule is loaded. */
export interface RulePrefill {
  name?: string;
  leaves?: Leaf[];
  actions?: Action[];
}

export function draftFromRule(rule: Rule | null, prefill?: RulePrefill): RuleDraft {
  if (!rule) {
    const leaves = prefill?.leaves?.length ? prefill.leaves : [defaultLeaf('merchant')];
    return {
      name: prefill?.name ?? '',
      priority: 100,
      isActive: true,
      runOnEdit: false,
      condition: leaves.length === 1 ? leaves[0] : { all: leaves },
      actions: prefill?.actions ?? [defaultAction('set_category')],
    };
  }
  return {
    name: rule.name ?? '',
    priority: rule.priority,
    isActive: rule.isActive,
    runOnEdit: rule.runOnEdit,
    condition: rule.condition,
    actions: rule.actions,
  };
}

/** The rule fields a save writes. Condition and actions are passed through
 *  as-is: no flattening, no dropping of fields the UI does not show. */
export function draftToRuleFields(draft: RuleDraft): {
  name: string | null;
  priority: number;
  condition: Condition;
  actions: Action[];
  isActive: boolean;
  runOnEdit: boolean;
} {
  return {
    name: draft.name.trim() || null,
    priority: draft.priority,
    condition: draft.condition,
    actions: draft.actions,
    isActive: draft.isActive,
    runOnEdit: draft.runOnEdit,
  };
}

export type DraftError =
  | 'noConditions'
  | 'emptyGroup'
  | 'amountValue'
  | 'conditionText'
  | 'conditionPick'
  | 'conditionCurrency'
  | 'conditionDays'
  | 'noActions'
  | 'actionCategory'
  | 'actionCounterparty'
  | 'actionTag'
  | 'actionMerchant'
  | 'actionNote'
  | 'splitNeedsTwo'
  | 'splitZeroRow'
  | 'splitNotBalanced'
  | 'splitNeedsCategory';

const blank = (v: unknown): boolean => (Array.isArray(v) ? v.length === 0 || v.some(blank) : String(v ?? '').trim() === '');

/** What a condition still needs before it means anything. A blank text is in every
 *  merchant and every note, so such a condition would match every transaction. */
function leafError(leaf: Leaf): DraftError | null {
  switch (leaf.field) {
    case 'merchant':
    case 'note':
      return blank(leaf.value) ? 'conditionText' : null;
    case 'currency':
      return blank(leaf.value) ? 'conditionCurrency' : null;
    case 'date_dow':
      return blank(leaf.value) ? 'conditionDays' : null;
    case 'category_id':
    case 'counterparty_id':
      return leaf.op !== 'is_null' && blank(leaf.value) ? 'conditionPick' : null;
    case 'account_id':
    case 'tag_id':
    case 'kind':
      return blank(leaf.value) ? 'conditionPick' : null;
    case 'amount':
    case 'date_dom':
      return null;
  }
}

/** What an action still needs. "No category" is not a choice here, as on iOS: the rule
 *  would clear the category of everything it matches. */
function actionError(action: Action): DraftError | null {
  switch (action.type) {
    case 'set_category': return blank(action.categoryId) ? 'actionCategory' : null;
    case 'set_counterparty': return blank(action.counterpartyId) ? 'actionCounterparty' : null;
    case 'add_tag':
    case 'remove_tag': return blank(action.tagId) ? 'actionTag' : null;
    case 'set_merchant': return blank(action.merchant) ? 'actionMerchant' : null;
    case 'set_note': return blank(action.note) ? 'actionNote' : null;
    case 'split':
      if (action.splits.length < 2) return 'splitNeedsTwo';
      if (action.splits.some((s) => splitPercent(s) <= 0)) return 'splitZeroRow';
      if (!isSplitBalanced(action.splits)) return 'splitNotBalanced';
      if (action.splits.some((s) => !s.categoryId)) return 'splitNeedsCategory';
      return null;
    case 'set_kind':
    case 'mark_reviewed': return null;
  }
}

/** The parts of a draft that are not in the stored rule. Matched by value, not position:
 *  removing an earlier one shifts the others without editing them. Each stored one stands
 *  for one of the draft's, so a second blank condition is not taken for the first. */
function edited<T>(draft: readonly T[], stored: readonly T[]): T[] {
  const left = stored.map((x) => JSON.stringify(x));
  return draft.filter((x) => {
    const at = left.indexOf(JSON.stringify(x));
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

/**
 * First problem that would make a save meaningless, if any. `original` is the
 * stored rule when editing one: a condition or an action left exactly as stored is
 * not checked for what it lacks, so a rule the builder itself could not have produced
 * (a one-row split, a blank condition from an older build) still opens and saves
 * unchanged — the check applies to it once the draft edits it.
 */
export function draftError(draft: RuleDraft, original?: Rule | null): DraftError | null {
  if (countLeaves(draft.condition) === 0) return 'noConditions';
  if (hasEmptyGroup(draft.condition)) return 'emptyGroup';
  const leaves = leavesOf(draft.condition);
  if (!leaves.every(amountFits)) return 'amountValue';
  for (const leaf of edited(leaves, original ? leavesOf(original.condition) : [])) {
    const error = leafError(leaf);
    if (error) return error;
  }
  if (draft.actions.length === 0) return 'noActions';
  for (const action of edited(draft.actions, original?.actions ?? [])) {
    const error = actionError(action);
    if (error) return error;
  }
  return null;
}

/** Live preview over the last 100 confirmed transactions of the ledger:
 *  the match count, the first three matches and the first match's patch. It
 *  evaluates the draft's condition and actions — the same values
 *  `draftToRuleFields` saves — through the engine, so the preview and what is
 *  stored cannot disagree. */
export function previewDraft(
  draft: Pick<RuleDraft, 'condition' | 'actions' | 'priority'>,
  transactions: Tx[],
  ledgerId: string,
): { matchCount: number; total: number; samples: Tx[]; samplePatch: RulePatch | null } {
  const recent = transactions
    .filter((t) => (t.ledgerId ?? 'personal') === ledgerId && !t.pending)
    .slice(0, 100);
  const condition = draft.condition;
  const draftRule: Rule = {
    id: 'preview',
    ledgerId,
    name: null,
    priority: draft.priority,
    condition,
    actions: draft.actions,
    isActive: true,
    runOnEdit: false,
    lastAppliedAt: null,
  };
  const matches = recent.filter((t) => evaluateCondition(t, condition));
  const samplePatch = matches[0] ? applyRules(matches[0], [draftRule]) : null;
  return { matchCount: matches.length, total: recent.length, samples: matches.slice(0, 3), samplePatch };
}
