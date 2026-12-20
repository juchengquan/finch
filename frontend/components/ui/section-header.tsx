import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface SectionHeaderProps {
  title: ReactNode;
  /** Trailing figure or count (e.g. a group total), aligned to the right. */
  figure?: ReactNode;
  /** Trailing control (button, menu) after the figure. */
  action?: ReactNode;
  className?: string;
}

/**
 * A grouped-list section header, following the native app's
 * `finchSectionHeader`: a small uppercase secondary label, with an optional
 * trailing figure and action. Use it above a ListCard, not inside one.
 */
export function SectionHeader({ title, figure, action, className }: SectionHeaderProps) {
  return (
    <div className={cn('mb-2 flex min-w-0 items-center justify-between gap-3', className)}>
      <div className="text-muted-foreground min-w-0 truncate text-[11px] font-medium tracking-wider uppercase">
        {title}
      </div>
      {(figure != null || action != null) && (
        <div className="flex shrink-0 items-center gap-2">
          {figure != null && <span className="text-secondary-foreground text-[11px] tabular-nums">{figure}</span>}
          {action}
        </div>
      )}
    </div>
  );
}
