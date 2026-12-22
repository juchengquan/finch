'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { PILL_RADIUS } from '@/lib/shape';
import { cn } from '@/lib/utils';

const GRID_COLS: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
};

const GRID_COLS_SM: Record<number, string> = {
  1: 'sm:grid-cols-1',
  2: 'sm:grid-cols-2',
  3: 'sm:grid-cols-3',
  4: 'sm:grid-cols-4',
};

export interface PillGroupItem<T extends string | number> {
  id: T;
  label: ReactNode;
  /** When set, the item renders as a link instead of a button. */
  href?: string;
}

export interface PillGroupProps<T extends string | number> {
  items: readonly PillGroupItem<T>[];
  /** Active item. Omit to render the group with no selected pill. */
  value?: T;
  onChange?: (id: T) => void;
  'aria-label'?: string;
  /**
   * 'buttons' (default) renders a plain group of toggle buttons with
   * aria-pressed — no tab keyboard model is implied. 'tabs' opts in to
   * tablist/tab + aria-selected for a real view switcher.
   */
  semantics?: 'tabs' | 'buttons';
  /** Show the choice, but keep it. */
  disabled?: boolean;
  /** Stretch the items to share the track's width. */
  stretch?: boolean;
  /**
   * Lay the items out as an equal-width grid instead of a single row: this
   * many columns on phones, and one row of all items from `sm` up. Use where a
   * long picker's labels cannot fit one phone-width row (the Insights metric
   * control); leave it unset for ordinary segmented controls.
   */
  columns?: 1 | 2 | 3 | 4;
  /** Track overrides (padding, gap, width). */
  className?: string;
  /** Item overrides (height, padding, text size). */
  itemClassName?: string;
}

/**
 * The segmented control: a secondary track holding one selected pill. It
 * replaces the hand-built copies (activity filter, insights view/metric,
 * budgets and budget form type, settings tabs, add/edit sheet toggles,
 * account forecast horizon, reconcile direction).
 *
 * Overflow-safe by construction: the track never grows past its container,
 * labels never wrap inside a pill, and a group too wide for the screen scrolls
 * (or becomes an equal-width `columns` grid) instead of pushing its neighbours
 * off the edge.
 */
export function PillGroup<T extends string | number>({
  items,
  value,
  onChange,
  semantics = 'buttons',
  stretch = false,
  disabled = false,
  columns,
  className,
  itemClassName,
  'aria-label': ariaLabel,
}: PillGroupProps<T>) {
  const hasLinks = items.some((item) => item.href);
  const itemClasses = (active: boolean) =>
    cn(
      PILL_RADIUS,
      'inline-flex items-center justify-center whitespace-nowrap transition-colors',
      columns != null ? 'min-w-0' : stretch ? 'min-w-0 flex-1' : 'shrink-0',
      active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
      itemClassName,
    );

  return (
    <div
      className={cn(
        'bg-secondary max-w-full min-w-0',
        columns != null
          ? cn(
              'grid flex-1 sm:flex-none',
              GRID_COLS[columns],
              GRID_COLS_SM[Math.min(Math.max(items.length, 1), 4)],
            )
          : 'inline-flex overflow-x-auto [scrollbar-width:none]',
        PILL_RADIUS,
        className,
      )}
      role={hasLinks ? undefined : semantics === 'tabs' ? 'tablist' : ariaLabel ? 'group' : undefined}
      aria-label={ariaLabel}
    >
      {items.map((item) => {
        const active = item.id === value;
        if (item.href) {
          return (
            <Link
              key={item.id}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={itemClasses(active)}
            >
              {item.label}
            </Link>
          );
        }
        return (
          <button
            key={item.id}
            type="button"
            role={semantics === 'tabs' ? 'tab' : undefined}
            aria-selected={semantics === 'tabs' ? active : undefined}
            aria-pressed={semantics === 'buttons' ? active : undefined}
            disabled={disabled}
            onClick={() => onChange?.(item.id)}
            className={cn('cursor-pointer disabled:cursor-default disabled:opacity-60', itemClasses(active))}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
