import type { ComponentProps, ReactNode } from 'react';
import { CARD_RADIUS, rowDivider } from '@/lib/shape';
import { cn } from '@/lib/utils';

/**
 * A grouped card of rows: one border, one radius, clipped corners. Pair with
 * ListRow for the rows inside and SectionHeader above it.
 */
export function ListCard({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('bg-card border-border overflow-hidden border', CARD_RADIUS, className)}
      {...props}
    />
  );
}

export interface ListRowProps extends Omit<ComponentProps<'div'>, 'title'> {
  /** Leading glyph, swatch or avatar. */
  leading?: ReactNode;
  /** Primary text. When omitted, put the row body in `children`. */
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Trailing figure, chevron or button. */
  trailing?: ReactNode;
  /**
   * The row's position in its list. Every row but the first gets the shared
   * divider (see lib/shape rowDivider).
   */
  dividerIndex?: number;
}

/**
 * One row in a ListCard: the same horizontal rhythm everywhere, and the one
 * divider rule above every row but the first.
 */
export function ListRow({
  leading,
  title,
  subtitle,
  trailing,
  dividerIndex,
  className,
  children,
  ...props
}: ListRowProps) {
  return (
    <div
      className={cn(
        'flex items-center gap-3 px-4 py-3',
        dividerIndex != null && rowDivider(dividerIndex),
        className,
      )}
      {...props}
    >
      {leading}
      <div className="min-w-0 flex-1">
        {title != null && <div className="truncate text-sm font-medium">{title}</div>}
        {subtitle != null && <div className="text-muted-foreground truncate text-xs">{subtitle}</div>}
        {children}
      </div>
      {trailing}
    </div>
  );
}
