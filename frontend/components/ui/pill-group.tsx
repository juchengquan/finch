'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { PILL_RADIUS } from '@/lib/shape';
import { cn } from '@/lib/utils';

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
   * 'tabs' (default) keeps the tablist/tab + aria-selected semantics of the
   * controls it replaces; 'buttons' renders plain buttons for the ones that
   * never had a role.
   */
  semantics?: 'tabs' | 'buttons';
  /** Stretch the items to share the track's width. */
  stretch?: boolean;
  /**
   * Let a long group flow onto a second line instead of scrolling. Use where
   * every label must be readable at once (a metric picker); leave it off for
   * rows that should stay one line.
   */
  wrap?: boolean;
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
 * (or wraps, with `wrap`) instead of pushing its neighbours off the edge.
 */
export function PillGroup<T extends string | number>({
  items,
  value,
  onChange,
  semantics = 'tabs',
  stretch = false,
  wrap = false,
  className,
  itemClassName,
  'aria-label': ariaLabel,
}: PillGroupProps<T>) {
  const hasLinks = items.some((item) => item.href);
  const itemClasses = (active: boolean) =>
    cn(
      PILL_RADIUS,
      'inline-flex items-center justify-center whitespace-nowrap transition-colors',
      stretch ? 'min-w-0 flex-1' : 'shrink-0',
      active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
      itemClassName,
    );

  return (
    <div
      className={cn(
        'bg-secondary inline-flex max-w-full min-w-0',
        wrap ? 'flex-wrap' : 'overflow-x-auto [scrollbar-width:none]',
        PILL_RADIUS,
        className,
      )}
      role={semantics === 'tabs' && !hasLinks ? 'tablist' : undefined}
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
            onClick={() => onChange?.(item.id)}
            className={cn('cursor-pointer', itemClasses(active))}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
