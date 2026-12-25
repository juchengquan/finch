'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CategoryPicker, useCategoryPath } from '@/components/form-pickers';
import { Plus, Trash, X } from '@/components/icons';
import { useMoney } from '@/components/use-money';
import { FormActionRow, FormCard, FormNumberInput } from '@/components/ui/form-row';
import { minorUnits } from '@/shared/currency';
import { roundToMinorUnits } from '@/shared/round';
import { splitEditorState } from '@/shared/split-allocation';
import { cleanAmount } from '@/lib/number-text';
import type { SplitRow } from '@/lib/transaction-edit';
import { cn } from '@/lib/utils';

let keys = 0;
const newKey = () => `row-${++keys}`;

/** A split to start from: the amount in two halves, the first in its category. */
export function firstSplit(amount: number, currency: string, category: string | null): SplitRow[] {
  const digits = minorUnits(currency);
  const half = roundToMinorUnits(amount / 2, currency);
  return [
    { key: newKey(), categoryId: category ?? '', amount: half.toFixed(digits) },
    { key: newKey(), categoryId: '', amount: roundToMinorUnits(amount - half, currency).toFixed(digits) },
  ];
}

/** The category of the largest part: where the whole goes when the split is taken off. */
export const biggestPart = (rows: readonly SplitRow[]): string | null =>
  rows.reduce((a, b) => (parseFloat(b.amount) > parseFloat(a.amount) ? b : a)).categoryId || null;

/** The rows of a split, in the transaction's own currency. They have to add up to
 *  `amount`; the last line says how far off they are. */
export function SplitEditor({ rows, amount, currency, ledgerId, income, onChange }: {
  rows: SplitRow[];
  /** The transaction's amount, as a magnitude. NaN while it isn't a number. */
  amount: number;
  currency: string;
  ledgerId: string;
  income: boolean;
  /** [] takes the split off. */
  onChange: (rows: SplitRow[]) => void;
}) {
  const t = useTranslations('txn.split');
  const { native } = useMoney();
  const pathOf = useCategoryPath();
  const labelId = useId();
  const [picking, setPicking] = useState<string | null>(null);
  const digits = minorUnits(currency);
  const total = Number.isFinite(amount) ? amount : 0;
  const { diff, sumOff, invalidRow } = splitEditorState(rows, total, currency);
  const update = (key: string, patch: Partial<SplitRow>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const fillLast = () => {
    const last = rows[rows.length - 1];
    const others = rows.slice(0, -1).reduce((sum, r) => sum + (parseFloat(r.amount) || 0), 0);
    update(last.key, { amount: Math.max(0, roundToMinorUnits(total - others, currency)).toFixed(digits) });
  };

  return (
    <section aria-labelledby={labelId}>
      <h3 id={labelId} className="text-muted-foreground mb-2 px-4 text-[13px] font-semibold">{t('title')}</h3>
      <FormCard>
        {rows.map((r, i) => (
          <div key={r.key} className="has-[:focus-visible]:ring-ring/60 flex min-h-12 items-center gap-2 py-1 pr-2 pl-4 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset">
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={t('categoryAria', { n: i + 1, name: pathOf(r.categoryId) ?? t('pickCategory') })}
              onClick={() => setPicking(r.key)}
              className={cn('min-w-0 flex-1 cursor-pointer truncate py-2 text-left text-[15px] outline-none', !r.categoryId && 'text-muted-foreground')}
            >
              {pathOf(r.categoryId) ?? t('pickCategory')}
            </button>
            <FormNumberInput
              value={r.amount}
              read={cleanAmount}
              onValue={(amount) => update(r.key, { amount })}
              aria-label={t('amountAria', { n: i + 1 })}
              placeholder={(0).toFixed(digits)}
              className="w-24 shrink-0 text-right tabular-nums"
            />
            <button
              type="button"
              // Two is the least a split can have; "Remove split" is for going back to one.
              disabled={rows.length <= 2}
              onClick={() => onChange(rows.filter((x) => x.key !== r.key))}
              aria-label={t('removeAria', { n: i + 1 })}
              className="text-muted-foreground hover:text-foreground flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none disabled:cursor-default disabled:opacity-30"
            >
              <X size={15} />
            </button>
          </div>
        ))}
        <div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-[13px]" role="status">
          {sumOff ? (
            <>
              <span className="text-warning">{t(diff > 0 ? 'short' : 'over', { amount: native(Math.abs(diff), currency) })}</span>
              <button type="button" onClick={fillLast} className="text-primary focus-ring cursor-pointer font-medium outline-none hover:underline">{t('fillLast')}</button>
            </>
          ) : invalidRow ? (
            <span className="text-warning">{t('incomplete')}</span>
          ) : (
            <span className="text-success">{t('balanced')}</span>
          )}
        </div>
        <FormActionRow icon={Plus} onClick={() => onChange([...rows, { key: newKey(), categoryId: '', amount: diff > 0 ? diff.toFixed(digits) : '' }])}>
          {t('add')}
        </FormActionRow>
        <FormActionRow icon={Trash} onClick={() => onChange([])}>{t('remove')}</FormActionRow>
      </FormCard>
      <CategoryPicker
        open={picking !== null}
        onOpenChange={(open) => !open && setPicking(null)}
        ledgerId={ledgerId}
        income={income}
        value={rows.find((r) => r.key === picking)?.categoryId ?? null}
        onChange={(id) => picking && update(picking, { categoryId: id ?? '' })}
      />
    </section>
  );
}
