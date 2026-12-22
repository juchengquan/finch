import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';
import { Chev, type LucideIcon } from '@/components/icons';
import { CARD_CLASS } from '@/lib/shape';
import { cn } from '@/lib/utils';

/** A card holding anything but rows (a chart, a form, a summary). */
export function Card({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn(CARD_CLASS, 'p-4', className)} {...props} />;
}

/**
 * A card of rows. Its direct children are the rows and get the shared inset
 * divider by themselves, so a row never draws a border or needs its index. Put
 * a SectionHeader above it, or use GroupCard when the group folds.
 */
export function ListCard({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn(CARD_CLASS, 'list-rows overflow-hidden', className)} {...props} />;
}

export interface ListRowProps extends Omit<ComponentProps<'div'>, 'title'> {
  /** Leading glyph, swatch or avatar. */
  leading?: ReactNode;
  /** Primary text. When omitted, put the row body in `children`. */
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Trailing figure, chevron or control. */
  trailing?: ReactNode;
}

/**
 * One plain row in a ListCard or GroupCard: settings, accounts, tags. A row
 * about money that moved is a MoneyRow instead.
 */
export function ListRow({ leading, title, subtitle, trailing, className, children, ...props }: ListRowProps) {
  return (
    <div className={cn('flex min-h-[52px] items-center gap-3 px-4 py-2.5', className)} {...props}>
      {leading}
      <div className="min-w-0 flex-1">
        {title != null && <div className="truncate text-[15px]">{title}</div>}
        {subtitle && <div className="text-muted-foreground truncate text-[13px]">{subtitle}</div>}
        {children}
      </div>
      {trailing}
    </div>
  );
}

/** A row that opens another page: icon, name, an optional figure, a chevron.
 *  `leading` replaces the icon with something else as wide (w-6). */
export function ListLinkRow({
  href,
  icon: Icon,
  leading,
  title,
  figure,
  className,
}: {
  href: string;
  icon?: LucideIcon;
  leading?: ReactNode;
  title: ReactNode;
  figure?: ReactNode;
  className?: string;
}) {
  return (
    <Link
      href={href}
      className={cn(
        'hover:bg-muted/50 focus-visible:ring-ring/60 flex min-h-[52px] items-center gap-3 px-4 py-2.5 text-inherit no-underline transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset',
        className,
      )}
    >
      {leading}
      {Icon && (
        <span aria-hidden className="text-primary flex w-6 shrink-0 justify-center">
          <Icon size={19} strokeWidth={1.9} />
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-[15px]">{title}</span>
      {figure != null && <span className="text-muted-foreground shrink-0 text-[15px] tabular-nums">{figure}</span>}
      <Chev size={16} aria-hidden className="text-muted-foreground shrink-0" />
    </Link>
  );
}
