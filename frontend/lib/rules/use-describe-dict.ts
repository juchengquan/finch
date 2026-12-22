'use client';

import { useTranslations } from 'next-intl';
import { categoryPath } from '@/lib/db/domain/categories/queries';
import type { DescribeDict } from '@/lib/rules/describe';
import { useFinanceStore } from '@/lib/store';

/** React hook that assembles a `DescribeDict` from the active translation
 *  catalog. Pass the result into `describeCondition` / `describeActions`
 *  so the /rules list rows, RuleDetailSheet, and rule-builder preview
 *  read in the user's language and name accounts, categories, merchants and
 *  tags. One that was deleted since the rule was written is called that, and
 *  never by its id. */
export function useDescribeDict(): DescribeDict {
  const tWeekday = useTranslations('ruleDescribe.weekdays');
  const tField = useTranslations('ruleDescribe.fields');
  const tOp = useTranslations('ruleDescribe.ops');
  const tCond = useTranslations('ruleDescribe.conditions');
  const tAct = useTranslations('ruleDescribe.actions');
  const tGone = useTranslations('ruleDescribe.deleted');
  const tKind = useTranslations('ruleBuilder.kinds');
  const accounts = useFinanceStore((s) => s.accounts);
  const categories = useFinanceStore((s) => s.categories);
  const counterparties = useFinanceStore((s) => s.counterparties);
  const tags = useFinanceStore((s) => s.tags);
  const categoryById = new Map(categories.map((c) => [c.id, c]));

  return {
    weekdays: [tWeekday('0'), tWeekday('1'), tWeekday('2'), tWeekday('3'), tWeekday('4'), tWeekday('5'), tWeekday('6')],
    fields: {
      merchant: tField('merchant'),
      amount: tField('amount'),
      account_id: tField('account_id'),
      category_id: tField('category_id'),
      counterparty_id: tField('counterparty_id'),
      currency: tField('currency'),
      date_dow: tField('date_dow'),
      date_dom: tField('date_dom'),
      kind: tField('kind'),
      tag_id: tField('tag_id'),
      note: tField('note'),
    },
    ops: {
      is: tOp('is'),
      isEmpty: tOp('isEmpty'),
      contains: tOp('contains'),
      startsWith: tOp('startsWith'),
      between: tOp('between'),
      weekday: tOp('weekday'),
      hasTag: tOp('hasTag'),
      hasAnyTag: tOp('hasAnyTag'),
      hasAllTags: tOp('hasAllTags'),
      noteContains: tOp('noteContains'),
    },
    conditions: {
      always: tCond('always'),
      never: tCond('never'),
      and: tCond('and'),
      or: tCond('or'),
      not: tCond('not'),
    },
    actions: {
      clearCategory: tAct('clearCategory'),
      setCategory: tAct('setCategory'),
      clearCounterparty: tAct('clearCounterparty'),
      setCounterparty: tAct('setCounterparty'),
      renameMerchant: tAct('renameMerchant'),
      setNote: tAct('setNote'),
      setKind: tAct('setKind'),
      addTag: tAct('addTag'),
      removeTag: tAct('removeTag'),
      markReviewed: tAct('markReviewed'),
      split: tAct('split'),
      uncategorized: tAct('uncategorized'),
      noActions: tAct('noActions'),
      separator: tAct('separator'),
    },
    names: {
      account: (id) => accounts.find((a) => a.id === id)?.name ?? tGone('account'),
      category: (id) => {
        const category = categoryById.get(id);
        return category ? categoryPath(category, categoryById) : tGone('category');
      },
      counterparty: (id) => counterparties.find((c) => c.id === id)?.name ?? tGone('counterparty'),
      tag: (id) => tags.find((t) => t.id === id)?.name ?? tGone('tag'),
      // A kind only iOS writes has no word here; it is one already.
      kind: (kind) => (tKind.has(kind as 'expense') ? tKind(kind as 'expense') : kind),
    },
  };
}
