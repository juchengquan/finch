'use client';

import type { ReactNode } from 'react';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { MultiPickRow, useAccountOptions, useCategoryOptions, useCategoryPath, useMerchantOptions } from '@/components/form-pickers';
import { Grid, Store, Tag, Tags, Wallet, type LucideIcon } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { FormCard, FormControlRow, FormPickRow, type FormTone } from '@/components/ui/form-row';
import { Input } from '@/components/ui/input';
import { NumberInput } from '@/components/ui/number-input';
import { Card } from '@/components/ui/list-card';
import { Field, Label } from '@/components/ui/label';
import { PillGroup } from '@/components/ui/pill-group';
import { SearchPicker, type PickerOption } from '@/components/ui/search-picker';
import { useMoney } from '@/components/use-money';
import { cleanAmount } from '@/lib/number-text';
import { NO_FILTER, type ActivityFilter } from '@/lib/activity';
import { useFinanceStore } from '@/lib/store';

/** The filter as it is being typed: "12." is not a number yet. */
export type FilterDraft = Omit<ActivityFilter, 'minAmount' | 'maxAmount' | 'review'> & { minAmount: string; maxAmount: string };

/** The draft that stands for a filter. */
export const draftOf = (f: Omit<ActivityFilter, 'review'>): FilterDraft => ({
  query: f.query,
  direction: f.direction,
  status: f.status,
  accountId: f.accountId,
  categoryId: f.categoryId,
  merchantId: f.merchantId,
  tagIds: f.tagIds,
  tagsMatch: f.tagsMatch,
  fromDate: f.fromDate,
  toDate: f.toDate,
  minAmount: f.minAmount?.toString() ?? '',
  maxAmount: f.maxAmount?.toString() ?? '',
  amountCurrency: f.amountCurrency,
});

export const NO_DRAFT = draftOf(NO_FILTER);

const amount = (typed: string): number | null => {
  const n = Number(typed);
  return typed.trim() !== '' && Number.isFinite(n) ? n : null;
};

/** What the active ledger has to filter by. */
export type FilterChoices = Record<'accounts' | 'categories' | 'merchants' | 'tags', readonly { id: string }[]>;

/** The filter a draft stands for. What is gone from the ledger filters nothing. */
export function readDraft(draft: FilterDraft, choices: FilterChoices): Omit<ActivityFilter, 'review'> {
  const there = (kind: keyof FilterChoices, id: string | null) => (choices[kind].some((c) => c.id === id) ? id : null);
  return {
    ...draft,
    accountId: there('accounts', draft.accountId),
    categoryId: there('categories', draft.categoryId),
    merchantId: there('merchants', draft.merchantId),
    tagIds: draft.tagIds.filter((id) => there('tags', id) !== null),
    minAmount: amount(draft.minAmount),
    maxAmount: amount(draft.maxAmount),
  };
}

const DIRECTIONS = ['all', 'out', 'in'] as const;
const STATUSES = ['all', 'pending', 'posted'] as const;
const TAG_MATCHES = ['any', 'all'] as const;

/** The filters of the Transactions page. The list below follows every change. */
export function ActivityFilterPanel({ id, draft, onChange }: {
  id: string;
  draft: FilterDraft;
  onChange: (change: Partial<FilterDraft>) => void;
}) {
  const t = useTranslations('activity');
  const tPicker = useTranslations('picker');
  const { activeId } = useLedger();
  const { display, base } = useMoney();
  // Limits are typed in the currency the list prints. Once there is one it stays in its
  // own, so a saved search means what it did whatever the list prints by then.
  const amountCurrency = draft.minAmount || draft.maxAmount ? draft.amountCurrency ?? base : display;
  // Archived ones too: their history is still there to be found.
  const accounts = useAccountOptions(activeId, { archived: true });
  const categories = useCategoryOptions(activeId, false);
  const categoryPath = useCategoryPath();
  const merchants = useMerchantOptions();
  const tags = useFinanceStore((s) => s.tags);
  const tagOptions = tags.filter((tag) => tag.ledgerId === activeId).map((tag) => ({ id: tag.id, label: tag.name }));

  const labelled = (key: string, label: string, control: ReactNode) => (
    <Field className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={`filter-${key}`} className="text-muted-foreground text-[13px]">{label}</Label>
      {control}
    </Field>
  );
  const box = 'max-md:h-10 max-md:px-2';
  const date = (key: 'fromDate' | 'toDate', label: string) => labelled(key, label, (
    <Input id={`filter-${key}`} type="date" value={draft[key]} onChange={(e) => onChange({ [key]: e.target.value })} className={box} />
  ));
  const limit = (key: 'minAmount' | 'maxAmount', label: string, placeholder: string) => labelled(key, label, (
    <NumberInput
      id={`filter-${key}`} placeholder={placeholder} value={draft[key]} read={cleanAmount}
      onValue={(text) => onChange({ [key]: text, amountCurrency })} className={box}
    />
  ));
  const pills = { stretch: true, className: 'w-full gap-1 p-1 md:w-80', itemClassName: 'h-8 px-2 text-[13px] font-medium' };
  return (
    <div id={id} role="group" aria-label={t('filter')} className="mb-4 flex flex-col gap-3">
      <Card className="flex flex-col gap-4">
        <div className="flex flex-col gap-2 md:flex-row md:flex-wrap">
          <PillGroup
            aria-label={t('filterPanel.direction')}
            items={DIRECTIONS.map((d) => ({ id: d, label: t(`filters.${d}`) }))}
            value={draft.direction}
            onChange={(direction) => onChange({ direction })}
            {...pills}
          />
          <PillGroup
            aria-label={t('filterPanel.status')}
            items={STATUSES.map((s) => ({ id: s, label: t(`filterPanel.statuses.${s}`) }))}
            value={draft.status}
            onChange={(status) => onChange({ status })}
            {...pills}
          />
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {date('fromDate', t('filterPanel.from'))}
          {date('toDate', t('filterPanel.to'))}
          {limit('minAmount', t('filterPanel.minAmount', { currency: amountCurrency }), '0')}
          {limit('maxAmount', t('filterPanel.maxAmount', { currency: amountCurrency }), '∞')}
        </div>
      </Card>
      <div className="grid items-start gap-3 md:grid-cols-2">
        <FormCard>
          <PickOneRow
            icon={Wallet} tone="account" label={tPicker('account.label')}
            options={accounts} value={draft.accountId} onChange={(accountId) => onChange({ accountId })}
          />
          <PickOneRow
            icon={Grid} tone="category" label={tPicker('category.label')} shown={categoryPath(draft.categoryId)}
            options={categories} value={draft.categoryId} onChange={(categoryId) => onChange({ categoryId })}
          />
        </FormCard>
        <FormCard>
          <PickOneRow
            icon={Store} tone="merchant" label={tPicker('merchant.label')}
            options={merchants} value={draft.merchantId} onChange={(merchantId) => onChange({ merchantId })}
          />
          {tagOptions.length > 0 && (
            <MultiPickRow
              icon={Tag} tone="tags" label={tPicker('tags.label')} emptyLabel={t('filterPanel.any')}
              options={tagOptions} selected={new Set(draft.tagIds)} onChange={(tagIds) => onChange({ tagIds })}
            />
          )}
          {draft.tagIds.length > 1 && (
            <FormControlRow
              icon={Tags}
              tone="tags"
              label={t('filterPanel.tagsMatch')}
              control={(
                <PillGroup
                  aria-label={t('filterPanel.tagsMatch')}
                  items={TAG_MATCHES.map((m) => ({ id: m, label: t(`filterPanel.tagsMatches.${m}`) }))}
                  value={draft.tagsMatch}
                  onChange={(tagsMatch) => onChange({ tagsMatch })}
                  className="gap-1 p-1"
                  itemClassName="h-8 px-2.5 text-[13px] font-medium"
                />
              )}
            />
          )}
        </FormCard>
      </div>
    </div>
  );
}

/** What the picker calls "any of them"; nothing has this id. */
const ANY = '';

/** A row that picks one from a list, or goes back to any. */
function PickOneRow({ icon, tone, label, options, value, shown, onChange }: {
  icon: LucideIcon;
  tone: FormTone;
  label: string;
  options: readonly PickerOption[];
  value: string | null;
  /** What the row says for the picked one, when that isn't its label. */
  shown?: string | null;
  onChange: (id: string | null) => void;
}) {
  const t = useTranslations('activity.filterPanel');
  const tPicker = useTranslations('picker');
  const [open, setOpen] = useState(false);
  return (
    <>
      <FormPickRow
        icon={icon}
        tone={tone}
        label={label}
        value={shown ?? options.find((o) => o.id === value)?.label}
        placeholder={t('any')}
        onClick={() => setOpen(true)}
      />
      <SearchPicker
        open={open}
        onOpenChange={setOpen}
        title={label}
        searchLabel={tPicker('searchFor', { what: label })}
        options={[{ id: ANY, label: t('any'), leading: <span aria-hidden className="w-6 shrink-0" /> }, ...options]}
        selected={value ?? ANY}
        onPick={(id) => onChange(id === ANY ? null : id)}
      />
    </>
  );
}
