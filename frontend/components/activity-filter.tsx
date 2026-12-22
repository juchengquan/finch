'use client';

import { useTranslations } from 'next-intl';
import { Input } from '@/components/ui/input';
import { Card } from '@/components/ui/list-card';
import { Field, Label } from '@/components/ui/label';
import { PillGroup } from '@/components/ui/pill-group';
import type { ActivityFilter } from '@/lib/activity';
import { cn } from '@/lib/utils';

/** The filter as it is being typed: "12." is not a number yet. */
export type FilterDraft = Omit<ActivityFilter, 'minAmount' | 'maxAmount' | 'review'> & { minAmount: string; maxAmount: string };

export const NO_DRAFT: FilterDraft = { query: '', direction: 'all', tagId: null, fromDate: '', toDate: '', minAmount: '', maxAmount: '' };

const amount = (typed: string): number | null => {
  const n = Number(typed);
  return typed.trim() !== '' && Number.isFinite(n) ? n : null;
};

/** The filter a draft stands for. A tag that is gone from the ledger filters nothing. */
export const readDraft = (draft: FilterDraft, tags: readonly { id: string }[]): Omit<ActivityFilter, 'review'> => ({
  ...draft,
  tagId: tags.some((tag) => tag.id === draft.tagId) ? draft.tagId : null,
  minAmount: amount(draft.minAmount),
  maxAmount: amount(draft.maxAmount),
});

const DIRECTIONS = ['all', 'out', 'in'] as const;

/** Activity's filters. The list below follows every change. */
export function ActivityFilterPanel({ id, draft, onChange, tags }: {
  id: string;
  draft: FilterDraft;
  onChange: (change: Partial<FilterDraft>) => void;
  /** The active ledger's. */
  tags: readonly { id: string; name: string }[];
}) {
  const t = useTranslations('activity');
  const field = (key: 'fromDate' | 'toDate' | 'minAmount' | 'maxAmount', label: string, placeholder?: string) => (
    <Field className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={`filter-${key}`} className="text-muted-foreground text-[13px]">{label}</Label>
      <Input
        id={`filter-${key}`}
        {...(placeholder ? { type: 'number', inputMode: 'decimal', min: '0', placeholder } : { type: 'date' })}
        value={draft[key]}
        onChange={(e) => onChange({ [key]: e.target.value })}
        className="max-md:h-10 max-md:px-2"
      />
    </Field>
  );
  return (
    <Card id={id} role="group" aria-label={t('filter')} className="mb-3 flex flex-col gap-4">
      <PillGroup
        aria-label={t('filterPanel.direction')}
        items={DIRECTIONS.map((d) => ({ id: d, label: t(`filters.${d}`) }))}
        value={draft.direction}
        onChange={(direction) => onChange({ direction })}
        stretch
        className="w-full gap-1 p-1 md:w-80"
        itemClassName="h-8 px-2 text-[13px] font-medium"
      />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {field('fromDate', t('filterPanel.from'))}
        {field('toDate', t('filterPanel.to'))}
        {field('minAmount', t('filterPanel.minAmount'), '0')}
        {field('maxAmount', t('filterPanel.maxAmount'), '∞')}
      </div>
      {tags.length > 0 && (
        <div role="group" aria-label={t('filterPanel.tags')} className="flex flex-col gap-1.5">
          <span aria-hidden className="text-muted-foreground text-[13px]">{t('filterPanel.tags')}</span>
          <div className="flex flex-wrap gap-1.5">
            {tags.map((tag) => {
              const on = draft.tagId === tag.id;
              return (
                <button
                  key={tag.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onChange({ tagId: on ? null : tag.id })}
                  className={cn(
                    'focus-ring h-8 max-w-full cursor-pointer truncate rounded-full px-3 text-[13px] transition-colors md:h-7',
                    on ? 'bg-primary text-primary-foreground' : 'bg-secondary text-secondary-foreground hover:bg-secondary/70',
                  )}
                >
                  {tag.name}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </Card>
  );
}
