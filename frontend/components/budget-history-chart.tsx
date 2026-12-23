'use client';

import type { Ref } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { OVER_STRIPES } from '@/components/ui/budget-bar';
import { useMoney } from '@/components/use-money';
import { cycleLabel, type Frequency } from '@/shared/budgets/period';
import { roundSum } from '@/shared/round';
import type { BudgetCyclePoint } from '@/shared/select';
import { cn } from '@/lib/utils';

/** A bar's label in one or two lines. A quarter or a year needs its year, and both
 *  words don't fit beside each other under six bars on a phone. */
function barLabel(from: string, frequency: Frequency, locale: string): string[] {
  if (frequency !== 'quarterly' && frequency !== 'yearly') return [cycleLabel(from, frequency, locale)];
  return [cycleLabel(from, 'monthly', locale), from.slice(0, 4)];
}

/**
 * A budget's last periods, one bar each, as wide as its card. All bars share one
 * scale, with the budget as a dashed line across them: it steps where a period's
 * limit differs (what rolled over into this one). What went past the line is striped
 * and written over the bar.
 *
 * Each bar is a button that picks its period.
 */
export function BudgetHistoryChart({
  points,
  frequency,
  selectedFrom,
  onSelect,
  currentRef,
}: {
  /** Oldest first, the current period last (`budgetCycleHistory`). */
  points: BudgetCyclePoint[];
  frequency: Frequency;
  /** The picked past period's first day, or null while the current one is shown. */
  selectedFrom: string | null;
  /** The picked period's first day; null to go back to the current one. */
  onSelect: (from: string | null) => void;
  /** The current period's bar. */
  currentRef?: Ref<HTMLButtonElement>;
}) {
  const t = useTranslations('budgets.detail.history');
  const locale = useLocale();
  const { fmt, short } = useMoney();
  const top = Math.max(...points.flatMap((p) => [p.used, p.base])) || 1;
  const height = (value: number) => `${(Math.max(0, value) / top) * 100}%`;

  return (
    <div role="group" aria-label={t('title')} className="flex h-48">
      {points.map((p) => {
        const label = cycleLabel(p.from, frequency, locale);
        const selected = selectedFrom === null ? p.isCurrent : p.from === selectedFrom;
        const over = roundSum(p.used - p.base);
        const name = t('barAria', { cycle: label, used: fmt(p.used), cap: fmt(p.base) }) + (p.over ? t('barAriaOver', { amount: fmt(over) }) : '');
        return (
          <button
            key={p.from}
            ref={p.isCurrent ? currentRef : undefined}
            type="button"
            aria-label={name}
            title={name}
            aria-pressed={selected}
            onClick={() => onSelect(p.isCurrent || p.from === selectedFrom ? null : p.from)}
            className={cn(
              'hover:bg-muted/60 focus-visible:ring-ring/60 flex min-w-0 flex-1 cursor-pointer flex-col rounded-md pt-6 outline-none focus-visible:ring-2',
              selected && 'bg-muted/60',
            )}
          >
            <span className="border-border relative w-full flex-1 border-b">
              <span
                className={cn(
                  'absolute inset-x-[14%] bottom-0 mx-auto flex max-w-20 flex-col overflow-hidden rounded-t-sm',
                  // The picked one stands out; while none is, the current one is fainter
                  // because it is still filling.
                  selectedFrom !== null ? !selected && 'opacity-35' : p.isCurrent && 'opacity-60',
                )}
                style={{ height: height(p.used) }}
              >
                {p.over && <span className={OVER_STRIPES} style={{ flexGrow: over }} />}
                <span className={p.over ? 'bg-destructive' : 'bg-success'} style={{ flexGrow: p.over ? Math.max(0, p.base) : 1 }} />
              </span>
              <span data-slot="budget-line" className="border-foreground/70 absolute inset-x-0 border-t border-dashed" style={{ bottom: height(p.base) }} />
              {p.over && (
                <span
                  className="text-destructive absolute inset-x-0 mb-0.5 text-center text-[11px] leading-4 font-medium whitespace-nowrap tabular-nums"
                  style={{ bottom: height(p.used) }}
                >
                  +{short(over)}
                </span>
              )}
            </span>
            <span className={cn('w-full py-1 text-center text-xs', selected ? 'text-foreground font-semibold' : 'text-muted-foreground')}>
              {barLabel(p.from, frequency, locale).map((line) => <span key={line} data-slot="bar-label" className="block truncate">{line}</span>)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
