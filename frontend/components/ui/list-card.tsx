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
 *  `leading` replaces the icon with something else as wide (w-6). In a ColumnFrame's
 *  list, set `current` on the open item's row; beside its item the chevron goes.
 *  A row of another shape (a budget with its bar) puts its body in `children` instead
 *  of `title` and `figure`, over the whole width: no chevron.
 *
 *  `trailing` holds the row's own controls (a switch, a ⋯ menu) after what it opens,
 *  in the chevron's place. `onPress` instead of `href` is for a row that opens a
 *  dialog. */
export function ListLinkRow({
  href,
  onPress,
  icon: Icon,
  leading,
  title,
  badge,
  subtitle,
  figure,
  trailing,
  current,
  className,
  children,
}: {
  icon?: LucideIcon;
  leading?: ReactNode;
  title?: ReactNode;
  /** A small mark after the name. */
  badge?: ReactNode;
  /** A quieter line under the name. */
  subtitle?: ReactNode;
  figure?: ReactNode;
  /** Controls of the row's own. They are beside the link, never inside it. */
  trailing?: ReactNode;
  /** The page this row opens is the one on screen. */
  current?: boolean;
  className?: string;
  children?: ReactNode;
} & ({ href: string; onPress?: undefined } | { href?: undefined; onPress: () => void })) {
  const rowClass = cn(
    'hover:bg-muted/50 focus-visible:ring-ring/60 flex min-h-[52px] items-center gap-3 px-4 py-2.5 text-inherit no-underline transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset',
    onPress && 'w-full cursor-pointer text-left',
    trailing != null && 'min-w-0 flex-1 pr-2',
    current && 'bg-primary/10 hover:bg-primary/10',
    trailing == null && className,
  );
  // A button may only hold inline elements.
  const Body = onPress ? 'span' : 'div';
  const body = (
    <>
      {leading}
      {Icon && (
        <span aria-hidden className="text-primary flex w-6 shrink-0 justify-center">
          <Icon size={19} strokeWidth={1.9} />
        </span>
      )}
      {children != null ? (
        <Body className="block min-w-0 flex-1">{children}</Body>
      ) : (
        <>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[15px]">{title}</span>
              {badge}
            </span>
            {subtitle && <span className="text-muted-foreground block truncate text-[13px]">{subtitle}</span>}
          </span>
          {figure != null && <span className="text-muted-foreground shrink-0 text-[15px] tabular-nums">{figure}</span>}
          {trailing == null && <Chev size={16} aria-hidden className="text-muted-foreground columns:hidden shrink-0" />}
        </>
      )}
    </>
  );
  const main = href != null
    ? <Link href={href} aria-current={current ? 'page' : undefined} className={rowClass}>{body}</Link>
    : <button type="button" onClick={onPress} className={rowClass}>{body}</button>;
  if (trailing == null) return main;
  return (
    <div className={cn('flex items-center', className)}>
      {main}
      <div className="flex shrink-0 items-center gap-1 pr-4 pl-1">{trailing}</div>
    </div>
  );
}
