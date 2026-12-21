'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Field, Label, labelClassName } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Check, Wrap, X } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { useFinanceStore } from '@/lib/store';
import { describeCondition, describeActions } from '@/lib/rules/describe';
import { useDescribeDict } from '@/lib/rules/use-describe-dict';
import { cn } from '@/lib/utils';
import { categoryPath } from '@/lib/db/domain/categories/queries';
import {
  ACTION_VALUES,
  FIELD_VALUES,
  KIND_VALUES,
  addChild,
  appendSplit,
  childrenOf,
  convertGroup,
  countLeaves,
  defaultAction,
  defaultGroup,
  defaultLeaf,
  draftError,
  draftFromRule,
  draftToRuleFields,
  fractionFromPercent,
  getAt,
  groupKind,
  hasEmptyGroup,
  isGroup,
  isSplitBalanced,
  previewDraft,
  removeAt,
  replaceAt,
  splitPercent,
  splitTotalPercent,
  wrapInGroup,
  type GroupKind,
  type RuleDraft,
  type RulePrefill,
} from '@/lib/rules/builder';
import type { Action, Condition, Leaf, Rule, SplitTemplate, TxKind } from '@/lib/rules/types';
import { useMoney } from '@/components/use-money';

export type { RulePrefill } from '@/lib/rules/builder';

const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

// ---------------------------------------------------------------------------

export function RuleBuilderDialog({
  rule,
  open,
  onClose,
  prefill,
}: {
  rule: Rule | null;
  open: boolean;
  onClose: () => void;
  /** Initial draft seed when creating a new rule; ignored for edits. */
  prefill?: RulePrefill;
}) {
  // A sample's amount in its own currency (it always printed "$"), masked in privacy mode.
  const { native, fmt } = useMoney();
  const sampleAmount = (tx: { amount: number; nativeAmount?: number; currency?: string }) =>
    tx.nativeAmount != null && tx.currency ? native(Math.abs(tx.nativeAmount), tx.currency) : fmt(Math.abs(tx.amount));
  const { activeId } = useLedger();
  const t = useTranslations('ruleBuilder');
  const tCommon = useTranslations('common');
  const describeDict = useDescribeDict();
  const categories = useFinanceStore((s) => s.categories);
  const accounts = useFinanceStore((s) => s.accounts);
  const counterparties = useFinanceStore((s) => s.counterparties);
  const tags = useFinanceStore((s) => s.tags);
  const transactions = useFinanceStore((s) => s.transactions);
  const createRule = useFinanceStore((s) => s.createRule);
  const updateRule = useFinanceStore((s) => s.updateRule);

  const [draft, setDraft] = useState<RuleDraft>(() => draftFromRule(rule, prefill));

  // Reset the draft every time the sheet opens — for the same rule too, so
  // Cancel discards edits — and whenever the rule / prefill changes while it
  // is open. The key is "rule.id || prefill-fingerprint" so two distinct
  // prefills produce distinct drafts even when both are new rules.
  const prefillKey = prefill
    ? JSON.stringify({ n: prefill.name, l: prefill.leaves, a: prefill.actions })
    : '';
  const draftKey = `${rule?.id ?? ''}|${prefillKey}`;
  const [lastDraftKey, setLastDraftKey] = useState<string>(draftKey);
  const [wasOpen, setWasOpen] = useState(open);
  if (open && (!wasOpen || lastDraftKey !== draftKey)) {
    setDraft(draftFromRule(rule, prefill));
    setLastDraftKey(draftKey);
  }
  if (open !== wasOpen) setWasOpen(open);

  // Labels render as the full `Parent › Child › Leaf` path, so picks read
  // unambiguously at any depth. Sorted by path so siblings cluster.
  const ledgerCategoriesRaw = categories.filter((c) => c.ledgerId === activeId);
  const ledgerCatByIdMap = new Map(ledgerCategoriesRaw.map((c) => [c.id, c]));
  const ledgerCategories = ledgerCategoriesRaw
    .map((c) => ({ id: c.id, name: categoryPath(c, ledgerCatByIdMap) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const ledgerAccounts = accounts.filter((a) => a.ledgerId === activeId && a.isActive !== false);
  const ledgerCounterparties = counterparties; // merchants are global
  const ledgerTags = tags.filter((t) => t.ledgerId === activeId);

  // Live preview — runs the draft against the last 100 confirmed transactions
  // in the active ledger. Counts matches; surfaces the first three so the
  // user can sanity-check before saving. It reads the draft's own condition
  // and actions, the same values save writes.
  const condition = draft.condition;
  const preview = previewDraft(draft, transactions, activeId);

  const save = () => {
    const error = draftError(draft, rule);
    if (error) {
      toast.error(t(`errors.${error}`));
      return;
    }
    const fields = draftToRuleFields(draft);
    if (rule) {
      updateRule(rule.id, fields);
      toast.success(t('toasts.updated', { name: fields.name || rule.id }));
    } else {
      const id = createRule({ ...fields, ledgerId: activeId });
      toast.success(t('toasts.created', { name: fields.name || id }));
    }
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="border-border shrink-0 border-b px-5 py-4">
          <DialogTitle className="font-sans text-xl italic">
            {rule ? t('editTitle') : t('newTitle')}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t('description')}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {/* Name + priority + flags */}
          <section className="space-y-2.5">
            <Field className="flex flex-col gap-1">
              <Label htmlFor="rule-name" className="text-muted-foreground text-[11px]">{t('fieldLabels.nameOptional')}</Label>
              <Input
                id="rule-name"
                value={draft.name}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                placeholder={t('fieldLabels.namePlaceholder')}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field className="flex flex-col gap-1">
                <Label htmlFor="rule-priority" className="text-muted-foreground text-[11px]">{t('fieldLabels.priority')}</Label>
                <Input
                  id="rule-priority"
                  type="number"
                  value={draft.priority}
                  onChange={(e) => setDraft((d) => ({ ...d, priority: Number(e.target.value) || 0 }))}
                />
              </Field>
              <div className="flex flex-col gap-2 pt-5">
                <label className="flex items-center gap-2 text-[12px]">
                  <input
                    type="checkbox"
                    checked={draft.isActive}
                    onChange={(e) => setDraft((d) => ({ ...d, isActive: e.target.checked }))}
                  />
                  {t('fieldLabels.active')}
                </label>
                <label className="flex items-center gap-2 text-[12px]" title={t('fieldLabels.rerunOnEditTitle')}>
                  <input
                    type="checkbox"
                    checked={draft.runOnEdit}
                    onChange={(e) => setDraft((d) => ({ ...d, runOnEdit: e.target.checked }))}
                  />
                  {t('fieldLabels.rerunOnEdit')}
                </label>
              </div>
            </div>
          </section>

          {/* Condition builder — recursive ALL / ANY / NOT tree */}
          <section className="space-y-2">
            <label data-slot="label" className={cn(labelClassName, 'text-muted-foreground text-[11px]')}>{t('fieldLabels.when')}</label>
            <ConditionNode
              root={draft.condition}
              path={[]}
              isRoot
              onChange={(next) => setDraft((d) => ({ ...d, condition: next }))}
              accounts={ledgerAccounts}
              categories={ledgerCategories}
              counterparties={ledgerCounterparties}
              tags={ledgerTags}
            />
            {countLeaves(draft.condition) === 0 && (
              <p className="text-muted-foreground text-[11px] italic">{t('errors.noConditions')}</p>
            )}
            {hasEmptyGroup(draft.condition) && (
              <p className="text-warning text-[11px]">{t('warnings.emptyGroup')}</p>
            )}
          </section>

          {/* Action picker */}
          <section className="space-y-2">
            <label data-slot="label" className={cn(labelClassName, 'text-muted-foreground text-[11px]')}>{t('fieldLabels.then')}</label>
            <ol className="space-y-2">
              {draft.actions.map((action, i) => (
                <li key={i}>
                  <ActionEditor
                    action={action}
                    categories={ledgerCategories}
                    counterparties={ledgerCounterparties}
                    tags={ledgerTags}
                    onChange={(next) =>
                      setDraft((d) => ({ ...d, actions: d.actions.map((a, j) => (j === i ? next : a)) }))
                    }
                    onRemove={
                      draft.actions.length > 1
                        ? () =>
                            setDraft((d) => ({ ...d, actions: d.actions.filter((_, j) => j !== i) }))
                        : undefined
                    }
                  />
                </li>
              ))}
            </ol>
            <button
              type="button"
              onClick={() =>
                setDraft((d) => ({ ...d, actions: [...d.actions, defaultAction('set_category')] }))
              }
              className="text-primary text-[12px] underline-offset-2 hover:underline"
            >
              {t('fieldLabels.addAction')}
            </button>
          </section>

          {/* Test panel */}
          <section className="bg-secondary space-y-2 rounded-xl p-3">
            <div className="text-muted-foreground font-mono text-[10px] uppercase tracking-wide">
              {t('test.header', { total: preview.total })}
            </div>
            <div className="text-foreground text-[13px]">
              {t('test.matches', { count: preview.matchCount })}
            </div>
            {preview.samples.length > 0 ? (
              <ul className="text-muted-foreground space-y-0.5 font-mono text-[10px]">
                {preview.samples.map((sample) => (
                  <li key={sample.id} className="truncate">
                    {sample.date} · {sample.merchant} · {sampleAmount(sample)}
                  </li>
                ))}
                {preview.matchCount > preview.samples.length && (
                  <li className="text-muted-foreground italic">
                    {t('test.moreCount', { count: preview.matchCount - preview.samples.length })}
                  </li>
                )}
              </ul>
            ) : (
              <div className="text-muted-foreground text-[11px] italic">{t('test.noMatchesYet')}</div>
            )}
            <div className="border-border mt-2 border-t pt-2">
              <div className="text-muted-foreground font-mono text-[10px] uppercase tracking-wide">
                {t('test.summary')}
              </div>
              <div className="text-foreground mt-1 font-mono text-[11px]">
                {describeCondition(condition, describeDict)} → {describeActions(draft.actions, describeDict)}
              </div>
            </div>
          </section>
        </div>

        <div className="border-border bg-card shrink-0 border-t px-5 py-3">
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              {tCommon('cancel')}
            </Button>
            <Button onClick={save}>
              <Check size={14} />
              {rule ? t('footer.saveChanges') : t('footer.createRule')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Condition tree editor — one node (a leaf or an ALL / ANY / NOT group) at a
// path into the draft condition. Every edit goes through the pure path helpers
// in lib/rules/builder.ts, so the stored tree shape is preserved exactly.
// ---------------------------------------------------------------------------

interface ConditionNodeProps {
  root: Condition;
  path: number[];
  isRoot?: boolean;
  onChange: (next: Condition) => void;
  accounts: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  counterparties: { id: string; name: string }[];
  tags: { id: string; name: string }[];
}

function ConditionNode({ root, path, isRoot, onChange, accounts, categories, counterparties, tags }: ConditionNodeProps) {
  const t = useTranslations('ruleBuilder');
  const node = getAt(root, path);
  if (!node) return null;
  const update = (next: Condition) => onChange(replaceAt(root, path, next));
  const refs = { accounts, categories, counterparties, tags };

  if (!isGroup(node)) {
    return (
      <div className="space-y-2">
        <LeafEditor
          leaf={node}
          {...refs}
          onChange={update}
          onRemove={isRoot ? undefined : () => onChange(removeAt(root, path))}
          onWrap={isRoot ? undefined : (kind) => onChange(wrapInGroup(root, path, kind))}
        />
        {isRoot && <AddConditionButtons root={root} path={path} onChange={onChange} />}
      </div>
    );
  }

  const kind = groupKind(node) as GroupKind;
  const children = childrenOf(node);
  const groupKindItems = {
    all: t('groups.all'),
    any: t('groups.any'),
    not: t('groups.not'),
  };
  return (
    <div className="border-border bg-secondary/40 space-y-2 rounded-lg border p-2">
      <div className="flex items-center gap-2">
        <Select value={kind} onValueChange={(v) => update(convertGroup(node, v as GroupKind))} items={groupKindItems}>
          <SelectTrigger size="sm" className="h-7 w-[104px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('groups.all')}</SelectItem>
            <SelectItem value="any">{t('groups.any')}</SelectItem>
            <SelectItem value="not">{t('groups.not')}</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-muted-foreground flex-1 text-[10px] leading-tight">
          {t(`groups.hint.${kind}`)}
        </span>
        {!isRoot && <WrapMenu onWrap={(k) => onChange(wrapInGroup(root, path, k))} />}
        {!isRoot && (
          <button
            type="button"
            onClick={() => onChange(removeAt(root, path))}
            aria-label={t('fieldLabels.removeGroupAria')}
            className="text-muted-foreground hover:text-foreground rounded p-1"
          >
            <X size={14} />
          </button>
        )}
      </div>
      <div className={cn('space-y-2', !isRoot && 'border-border border-l-2 pl-2')}>
        {children.map((_, i) => (
          <ConditionNode
            key={`${path.join('.')}-${i}`}
            root={root}
            path={[...path, i]}
            onChange={onChange}
            {...refs}
          />
        ))}
        {kind !== 'not' && <AddConditionButtons root={root} path={path} onChange={onChange} />}
      </div>
    </div>
  );
}

function AddConditionButtons({
  root,
  path,
  onChange,
}: {
  root: Condition;
  path: number[];
  onChange: (next: Condition) => void;
}) {
  const t = useTranslations('ruleBuilder');
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <button
        type="button"
        onClick={() => onChange(addChild(root, path, defaultLeaf('merchant')))}
        className="text-primary text-[12px] underline-offset-2 hover:underline"
      >
        {t('fieldLabels.addCondition')}
      </button>
      <button
        type="button"
        onClick={() => onChange(addChild(root, path, defaultGroup('all')))}
        className="text-primary text-[12px] underline-offset-2 hover:underline"
      >
        {t('fieldLabels.addGroup')}
      </button>
    </div>
  );
}

/** "Wrap in group" menu on a non-root node: nests it under ALL / ANY / NOT. */
function WrapMenu({ onWrap }: { onWrap: (kind: GroupKind) => void }) {
  const t = useTranslations('ruleBuilder');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t('fieldLabels.wrapInGroupAria')}
          title={t('fieldLabels.wrapInGroupAria')}
          className="text-muted-foreground hover:text-foreground rounded p-1"
        >
          <Wrap size={14} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => onWrap('all')}>{t('fieldLabels.wrapAll')}</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onWrap('any')}>{t('fieldLabels.wrapAny')}</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onWrap('not')}>{t('fieldLabels.wrapNot')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---------------------------------------------------------------------------
// Leaf editor — picks the field, op, and value type-specific input.
// ---------------------------------------------------------------------------

interface LeafEditorProps {
  leaf: Leaf;
  accounts: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  counterparties: { id: string; name: string }[];
  tags: { id: string; name: string }[];
  onChange: (leaf: Leaf) => void;
  onRemove?: () => void;
  onWrap?: (kind: GroupKind) => void;
}

function LeafEditor({ leaf, accounts, categories, counterparties, tags, onChange, onRemove, onWrap }: LeafEditorProps) {
  const t = useTranslations('ruleBuilder');
  const fieldItems = Object.fromEntries(FIELD_VALUES.map((v) => [v, t(`fields.${v}`)]));
  return (
    <div className="bg-card border-border space-y-2 rounded-lg border p-2.5">
      <div className="flex items-center gap-2">
        <Select value={leaf.field} onValueChange={(v) => onChange(defaultLeaf(v as Leaf['field']))} items={fieldItems}>
          <SelectTrigger size="sm" className="h-7 flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FIELD_VALUES.map((v) => (
              <SelectItem key={v} value={v}>{t(`fields.${v}`)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {onWrap && <WrapMenu onWrap={onWrap} />}
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={t('fieldLabels.removeConditionAria')}
            className="text-muted-foreground hover:text-foreground rounded p-1"
          >
            <X size={14} />
          </button>
        )}
      </div>
      <LeafBody leaf={leaf} onChange={onChange}
        accounts={accounts} categories={categories} counterparties={counterparties} tags={tags} />
    </div>
  );
}

function LeafBody({ leaf, onChange, accounts, categories, counterparties, tags }: LeafEditorProps) {
  const t = useTranslations('ruleBuilder');
  const inputClass = 'h-8 text-[12px]';
  const merchantOpItems = {
    is: t('operators.is'),
    contains: t('operators.contains'),
    startsWith: t('operators.startsWith'),
  };
  const amountOpItems = {
    gt: '>',
    gte: '≥',
    lt: '<',
    lte: '≤',
    eq: '=',
    between: t('operators.between'),
  };
  const isNullOpItems = { is: t('operators.is'), is_null: t('operators.isNull') };
  const domOpItems = { eq: '=', gte: '≥', lte: '≤' };
  const kindItems = Object.fromEntries(KIND_VALUES.map((k) => [k, t(`kinds.${k}`)]));

  if (leaf.field === 'merchant') {
    return (
      <div className="grid grid-cols-[100px_1fr] gap-2">
        <Select value={leaf.op} onValueChange={(v) => onChange({ ...leaf, op: v as Leaf['op'] } as Leaf)} items={merchantOpItems}>
          <SelectTrigger size="sm" className="h-8 text-[12px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="is">{t('operators.is')}</SelectItem>
            <SelectItem value="contains">{t('operators.contains')}</SelectItem>
            <SelectItem value="startsWith">{t('operators.startsWith')}</SelectItem>
          </SelectContent>
        </Select>
        <Input
          value={leaf.value}
          onChange={(e) => onChange({ ...leaf, value: e.target.value } as Leaf)}
          className={inputClass}
          placeholder={t('placeholders.text')}
        />
      </div>
    );
  }
  if (leaf.field === 'amount') {
    if (leaf.op === 'between') {
      const [lo, hi] = Array.isArray(leaf.value) ? leaf.value : [0, 0];
      return (
        <div className="grid grid-cols-[100px_1fr_1fr] gap-2">
          <Select value="between" onValueChange={(v) => onChange({ ...leaf, op: v as Leaf['op'] } as Leaf)} items={amountOpItems}>
            <SelectTrigger size="sm" className="h-8 text-[12px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="gt">&gt;</SelectItem>
              <SelectItem value="gte">≥</SelectItem>
              <SelectItem value="lt">&lt;</SelectItem>
              <SelectItem value="lte">≤</SelectItem>
              <SelectItem value="eq">=</SelectItem>
              <SelectItem value="between">{t('operators.between')}</SelectItem>
            </SelectContent>
          </Select>
          <Input type="number" value={lo} className={inputClass}
            onChange={(e) => onChange({ ...leaf, value: [Number(e.target.value) || 0, hi] } as Leaf)} />
          <Input type="number" value={hi} className={inputClass}
            onChange={(e) => onChange({ ...leaf, value: [lo, Number(e.target.value) || 0] } as Leaf)} />
        </div>
      );
    }
    return (
      <div className="grid grid-cols-[100px_1fr] gap-2">
        <Select value={leaf.op} items={amountOpItems} onValueChange={(v) => {
          if (v === 'between') {
            onChange({ field: 'amount', op: 'between', value: [0, 0] });
          } else {
            const cur = Array.isArray(leaf.value) ? leaf.value[0] : leaf.value;
            onChange({ field: 'amount', op: v as 'gt' | 'gte' | 'lt' | 'lte' | 'eq', value: Number(cur) || 0 });
          }
        }}>
          <SelectTrigger size="sm" className="h-8 text-[12px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="gt">&gt;</SelectItem>
            <SelectItem value="gte">≥</SelectItem>
            <SelectItem value="lt">&lt;</SelectItem>
            <SelectItem value="lte">≤</SelectItem>
            <SelectItem value="eq">=</SelectItem>
            <SelectItem value="between">{t('operators.between')}</SelectItem>
          </SelectContent>
        </Select>
        <Input type="number" value={Number(leaf.value)} className={inputClass}
          onChange={(e) => onChange({ ...leaf, value: Number(e.target.value) || 0 } as Leaf)} />
      </div>
    );
  }
  if (leaf.field === 'account_id') {
    return (
      <RefPicker labelKey="account" value={String(leaf.value)} options={accounts}
        onChange={(v) => onChange({ field: 'account_id', op: 'is', value: v })} />
    );
  }
  if (leaf.field === 'category_id') {
    return (
      <div className="grid grid-cols-[100px_1fr] gap-2">
        <Select value={leaf.op as string} items={isNullOpItems} onValueChange={(v) => {
          if (v === 'is_null') onChange({ field: 'category_id', op: 'is_null' });
          else onChange({ field: 'category_id', op: 'is', value: '' });
        }}>
          <SelectTrigger size="sm" className="h-8 text-[12px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="is">{t('operators.is')}</SelectItem>
            <SelectItem value="is_null">{t('operators.isNull')}</SelectItem>
          </SelectContent>
        </Select>
        {leaf.op !== 'is_null' && (
          <RefPicker labelKey="category" value={String(leaf.value ?? '')} options={categories}
            onChange={(v) => onChange({ field: 'category_id', op: 'is', value: v })} />
        )}
      </div>
    );
  }
  if (leaf.field === 'counterparty_id') {
    return (
      <div className="grid grid-cols-[100px_1fr] gap-2">
        <Select value={leaf.op as string} items={isNullOpItems} onValueChange={(v) => {
          if (v === 'is_null') onChange({ field: 'counterparty_id', op: 'is_null' });
          else onChange({ field: 'counterparty_id', op: 'is', value: '' });
        }}>
          <SelectTrigger size="sm" className="h-8 text-[12px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="is">{t('operators.is')}</SelectItem>
            <SelectItem value="is_null">{t('operators.isNull')}</SelectItem>
          </SelectContent>
        </Select>
        {leaf.op !== 'is_null' && (
          <RefPicker labelKey="counterparty" value={String(leaf.value ?? '')} options={counterparties}
            onChange={(v) => onChange({ field: 'counterparty_id', op: 'is', value: v })} />
        )}
      </div>
    );
  }
  if (leaf.field === 'currency') {
    return (
      <Input value={String(leaf.value)} className={inputClass}
        onChange={(e) => onChange({ ...leaf, value: e.target.value.toUpperCase() } as Leaf)} placeholder={t('placeholders.currency')} />
    );
  }
  if (leaf.field === 'date_dow') {
    const selected = Array.isArray(leaf.value) ? leaf.value : [];
    return (
      <div className="flex flex-wrap gap-1">
        {WEEKDAY_KEYS.map((key, i) => {
          const on = selected.includes(i);
          return (
            <button
              key={i}
              type="button"
              onClick={() => {
                const next = on ? selected.filter((x) => x !== i) : [...selected, i].sort();
                onChange({ field: 'date_dow', op: 'in', value: next });
              }}
              className={cn(
                'rounded px-2 py-0.5 text-[11px]',
                on ? 'bg-primary text-primary-foreground' : 'bg-card border-border border',
              )}
            >
              {t(`weekdays.${key}`)}
            </button>
          );
        })}
      </div>
    );
  }
  if (leaf.field === 'date_dom') {
    return (
      <div className="grid grid-cols-[100px_1fr] gap-2">
        <Select value={leaf.op} onValueChange={(v) => onChange({ ...leaf, op: v as 'eq' | 'gte' | 'lte' })} items={domOpItems}>
          <SelectTrigger size="sm" className="h-8 text-[12px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="eq">=</SelectItem>
            <SelectItem value="gte">≥</SelectItem>
            <SelectItem value="lte">≤</SelectItem>
          </SelectContent>
        </Select>
        <Input type="number" min={1} max={31} value={Number(leaf.value)} className={inputClass}
          onChange={(e) => onChange({ ...leaf, value: Math.max(1, Math.min(31, Number(e.target.value) || 1)) })} />
      </div>
    );
  }
  if (leaf.field === 'kind') {
    return (
      <Select value={String(leaf.value)} onValueChange={(v) => onChange({ field: 'kind', op: 'is', value: v as TxKind })} items={kindItems}>
        <SelectTrigger size="sm" className="h-8 text-[12px]"><SelectValue /></SelectTrigger>
        <SelectContent>
          {KIND_VALUES.map((k) => <SelectItem key={k} value={k}>{t(`kinds.${k}`)}</SelectItem>)}
        </SelectContent>
      </Select>
    );
  }
  if (leaf.field === 'tag_id') {
    return (
      <RefPicker labelKey="tag" value={String(leaf.value)} options={tags}
        onChange={(v) => onChange({ field: 'tag_id', op: 'has', value: v })} />
    );
  }
  if (leaf.field === 'note') {
    return (
      <Input value={String(leaf.value)} className={inputClass}
        onChange={(e) => onChange({ field: 'note', op: 'contains', value: e.target.value })} placeholder={t('placeholders.noteText')} />
    );
  }
  return null;
}

function RefPicker({
  labelKey, value, options, onChange,
}: {
  labelKey: 'account' | 'category' | 'counterparty' | 'tag';
  value: string;
  options: { id: string; name: string }[];
  onChange: (v: string) => void;
}) {
  const t = useTranslations('ruleBuilder');
  const labelText = t(`refLabel.${labelKey}`);
  return (
    <Select
      value={value}
      onValueChange={onChange}
      items={Object.fromEntries(options.map((o) => [o.id, o.name]))}
    >
      <SelectTrigger size="sm" className="h-8 text-[12px]">
        <SelectValue placeholder={t('placeholders.pickA', { label: labelText })} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ---------------------------------------------------------------------------
// Action editor.
// ---------------------------------------------------------------------------

interface ActionEditorProps {
  action: Action;
  categories: { id: string; name: string }[];
  counterparties: { id: string; name: string }[];
  tags: { id: string; name: string }[];
  onChange: (action: Action) => void;
  onRemove?: () => void;
}

function ActionEditor({ action, categories, counterparties, tags, onChange, onRemove }: ActionEditorProps) {
  const t = useTranslations('ruleBuilder');
  const actionTypeItems = Object.fromEntries(ACTION_VALUES.map((v) => [v, t(`actions.${v}`)]));
  return (
    <div className="bg-card border-border space-y-2 rounded-lg border p-2.5">
      <div className="flex items-center gap-2">
        <Select value={action.type} onValueChange={(v) => onChange(defaultAction(v as Action['type']))} items={actionTypeItems}>
          <SelectTrigger size="sm" className="h-7 flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ACTION_VALUES.map((v) => (
              <SelectItem key={v} value={v}>{t(`actions.${v}`)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={t('fieldLabels.removeActionAria')}
            className="text-muted-foreground hover:text-foreground rounded p-1"
          >
            <X size={14} />
          </button>
        )}
      </div>
      <ActionBody action={action} onChange={onChange} categories={categories} counterparties={counterparties} tags={tags} />
    </div>
  );
}

function ActionBody({ action, onChange, categories, counterparties, tags }: ActionEditorProps) {
  const t = useTranslations('ruleBuilder');
  const inputClass = 'h-8 text-[12px]';
  const kindItems = Object.fromEntries(KIND_VALUES.map((k) => [k, t(`kinds.${k}`)]));
  switch (action.type) {
    case 'set_category':
      return (
        <RefPicker labelKey="category" value={action.categoryId ?? ''} options={categories}
          onChange={(v) => onChange({ type: 'set_category', categoryId: v })} />
      );
    case 'set_counterparty':
      return (
        <RefPicker labelKey="counterparty" value={action.counterpartyId ?? ''} options={counterparties}
          onChange={(v) => onChange({ type: 'set_counterparty', counterpartyId: v })} />
      );
    case 'set_merchant':
      return (
        <Input value={action.merchant} className={inputClass}
          onChange={(e) => onChange({ type: 'set_merchant', merchant: e.target.value })} placeholder={t('placeholders.canonicalName')} />
      );
    case 'set_note':
      return (
        <Input value={action.note} className={inputClass}
          onChange={(e) => onChange({ type: 'set_note', note: e.target.value })} placeholder={t('placeholders.noteContent')} />
      );
    case 'set_kind':
      return (
        <Select value={action.kind} onValueChange={(v) => onChange({ type: 'set_kind', kind: v as TxKind })} items={kindItems}>
          <SelectTrigger size="sm" className="h-8 text-[12px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            {KIND_VALUES.map((k) => <SelectItem key={k} value={k}>{t(`kinds.${k}`)}</SelectItem>)}
          </SelectContent>
        </Select>
      );
    case 'add_tag':
      return (
        <RefPicker labelKey="tag" value={action.tagId} options={tags}
          onChange={(v) => onChange({ type: 'add_tag', tagId: v })} />
      );
    case 'remove_tag':
      return (
        <RefPicker labelKey="tag" value={action.tagId} options={tags}
          onChange={(v) => onChange({ type: 'remove_tag', tagId: v })} />
      );
    case 'mark_reviewed':
      return <div className="text-muted-foreground text-[11px]">{t('actionHints.markReviewed')}</div>;
    case 'split':
      return (
        <SplitEditor
          splits={action.splits}
          categories={categories}
          onChange={(splits) => onChange({ type: 'split', splits })}
        />
      );
  }
}

// ---------------------------------------------------------------------------
// Split action editor — a category, a share and an optional description per
// split. The stored model is a fraction of the parent amount, so the share is
// edited as a percentage; the numbers are relative, the last split absorbing
// any rounding remainder when the rule fires.
// ---------------------------------------------------------------------------

function SplitEditor({
  splits,
  categories,
  onChange,
}: {
  splits: SplitTemplate[];
  categories: { id: string; name: string }[];
  onChange: (splits: SplitTemplate[]) => void;
}) {
  const t = useTranslations('ruleBuilder');
  const total = splitTotalPercent(splits);
  const balanced = isSplitBalanced(splits);
  const update = (i: number, patch: Partial<SplitTemplate>) =>
    onChange(splits.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <div className="space-y-2">
      {splits.map((split, i) => (
        <div key={i} className="border-border space-y-1.5 rounded-md border p-2">
          <div className="flex items-center gap-2">
            <RefPicker
              labelKey="category"
              value={split.categoryId ?? ''}
              options={categories}
              onChange={(v) => update(i, { categoryId: v || null })}
            />
            <ShareInput
              fraction={split.fraction}
              onChange={(fraction) => update(i, { fraction })}
            />
            <button
              type="button"
              onClick={() => onChange(splits.filter((_, j) => j !== i))}
              aria-label={t('fieldLabels.removeSplitAria')}
              className="text-muted-foreground hover:text-foreground rounded p-1"
            >
              <X size={14} />
            </button>
          </div>
          <Input
            value={split.description ?? ''}
            placeholder={t('placeholders.splitDescription')}
            className="h-8 text-[12px]"
            onChange={(e) => update(i, { description: e.target.value || undefined })}
          />
        </div>
      ))}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onChange(appendSplit(splits))}
          className="text-primary text-[12px] underline-offset-2 hover:underline"
        >
          {t('fieldLabels.addSplit')}
        </button>
        <span className={cn('text-[11px] tabular-nums', balanced ? 'text-muted-foreground' : 'text-warning')}>
          {t('split.total', { percent: total })}
        </span>
      </div>
      {!balanced && (
        <p className="text-warning text-[11px]">{t('split.mustTotal')}</p>
      )}
    </div>
  );
}

/** Percent-box for one split share. Keeps the typed text while the user is
 *  mid-decimal ("33."), and shows the stored share rounded to the same two
 *  decimals whenever the share changes from outside (a sibling row added). */
function ShareInput({ fraction, onChange }: { fraction: number; onChange: (fraction: number) => void }) {
  const t = useTranslations('ruleBuilder');
  const show = (f: number) => String(splitPercent(f));
  const [text, setText] = useState(() => show(fraction));
  const [seen, setSeen] = useState(fraction);
  if (seen !== fraction) {
    setSeen(fraction);
    if (fractionFromPercent(Number(text)) !== fraction) setText(show(fraction));
  }
  return (
    <div className="relative w-[76px] shrink-0">
      <Input
        type="text"
        inputMode="decimal"
        value={text}
        aria-label={t('split.shareAria')}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          const n = Number(raw);
          if (raw.trim() === '' || !Number.isFinite(n)) return;
          onChange(fractionFromPercent(n));
        }}
        onBlur={() => setText(show(fraction))}
        className="h-8 pr-5 text-[12px]"
      />
      <span className="text-muted-foreground pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-[11px]">
        %
      </span>
    </div>
  );
}
