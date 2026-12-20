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
 */
export function PillGroup<T extends string | number>({
  items,
  value,
  onChange,
  semantics = 'tabs',
  stretch = false,
  className,
  itemClassName,
  'aria-label': ariaLabel,
}: PillGroupProps<T>) {
  const hasLinks = items.some((item) => item.href);
  const itemClasses = (active: boolean) =>
    cn(
      PILL_RADIUS,
      'transition-colors',
      stretch && 'flex-1',
      active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
      itemClassName,
    );

  return (
    <div
      className={cn('bg-secondary inline-flex', PILL_RADIUS, className)}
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
