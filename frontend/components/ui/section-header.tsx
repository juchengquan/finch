import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface SectionHeaderProps {
  title: ReactNode;
  /** Trailing figure or count (e.g. a total), aligned to the right. */
  figure?: ReactNode;
  /** Trailing control (button, menu) after the figure, flush with the card's edge. */
  action?: ReactNode;
  /** The heading level in the page outline. */
  as?: 'h2' | 'h3';
  className?: string;
}

/**
 * The quiet heading above a card, aligned with the text inside it. Use it for a
 * section that is always open; a group that folds carries its own heading (see
 * GroupCard).
 */
export function SectionHeader({ title, figure, action, as: Heading = 'h2', className }: SectionHeaderProps) {
  return (
    <div className={cn('mb-2 flex min-w-0 items-center justify-between gap-3 pl-4', action == null && 'pr-4', className)}>
      <Heading className="text-muted-foreground min-w-0 truncate text-[13px] font-semibold">{title}</Heading>
      {(figure != null || action != null) && (
        <div className="flex shrink-0 items-center gap-2">
          {figure != null && <span className="text-muted-foreground text-[13px] tabular-nums">{figure}</span>}
          {action}
        </div>
      )}
    </div>
  );
}
