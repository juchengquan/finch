'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { STRIPE_CLASS, type AmountKind } from '@/lib/amount';
import { cn } from '@/lib/utils';

/** The thin mark at a row's right edge that says what kind of money it is. */
export function KindStripe({ kind, className }: { kind: AmountKind; className?: string }) {
  return (
    <span
      aria-hidden
      data-slot="kind-stripe"
      data-kind={kind}
      className={cn('h-[26px] w-[3px] shrink-0 rounded-full', STRIPE_CLASS[kind], className)}
    />
  );
}

/**
 * A row's second line when it has several facts. What gives way when they don't
 * all fit: the note goes first; then a narrow row puts the date on a line of its own
 * and a wide one shortens the name. The date and the account stay. With `lines={2}`
 * whatever doesn't fit beside the date continues below it, so the account always has
 * room to be read in full. With `lines={3}` the name has a line to itself where it
 * needs one, and the date wraps rather than being cut.
 */
export function RowDetails({
  name,
  when,
  account,
  accountClass,
  note,
  lines = 1,
}: {
  /** The merchant. */
  name?: ReactNode;
  /** Date and time, or how often and in what state. */
  when?: ReactNode;
  account?: ReactNode;
  accountClass?: string;
  note?: ReactNode;
  lines?: 1 | 2 | 3;
}) {
  // Each part brings its own leading separator in a fixed width, and the whole
  // line starts that much to the left, outside what the row shows. So a part
  // that begins a second line loses its separator without anyone counting.
  const part = (key: string, content: ReactNode, className?: string) =>
    content ? (
      <span key={key} data-part={key} className={className}>
        <span aria-hidden className="inline-block w-3 text-center indent-0">·</span>
        {content}
      </span>
    ) : null;
  if (lines === 1) {
    // A narrow row (under 20rem of text) keeps the name whole and takes a second line for the
    // date when they don't fit beside each other. There a date longer than the row, one with
    // its year say, wraps rather than being cut. A wider one has room to shorten the name.
    return (
      <span data-lines={1} className="@container -ml-3 flex overflow-hidden">
        <span data-group="facts" className="flex max-w-full shrink-0 flex-wrap @xs:flex-nowrap">
          {part('name', name, 'max-w-full truncate @xs:min-w-8 @xs:shrink')}
          <span className="flex max-w-full min-w-0 flex-wrap @xs:contents">
            {part('when', when, cn(
              'max-w-full pl-3 -indent-3 whitespace-normal @xs:pl-0 @xs:indent-0 @xs:whitespace-nowrap',
              name ? '@xs:shrink-0' : '@xs:min-w-0 @xs:shrink @xs:truncate',
            ))}
            {part('account', account, cn('max-w-full truncate @xs:min-w-8 @xs:shrink', accountClass))}
          </span>
        </span>
        {note && (
          // Less than 5rem is no room for a note: it wraps out of sight.
          <span className="flex h-[18px] min-w-0 flex-1 flex-wrap overflow-hidden">
            <span aria-hidden className="h-[18px] w-px" />
            {part('note', note, 'min-w-20 flex-[1_1_5rem] truncate')}
          </span>
        )}
      </span>
    );
  }
  const nameAndDate = [
    part('name', name, 'min-w-8 shrink truncate'),
    // Never shortened while there is a name to shorten.
    part('when', when, name ? 'shrink-0' : 'min-w-0 shrink truncate'),
  ];
  const accountPart = part('account', account, cn('max-w-full truncate', accountClass));
  const keepTogether = lines === 2 && account;
  return (
    <span data-lines={lines} className={cn('-ml-3 flex flex-wrap overflow-hidden', lines === 3 ? 'max-h-[54px]' : 'max-h-9')}>
      {keepTogether ? (
        <span className="flex max-w-full min-w-0">{nameAndDate}</span>
      ) : (
        <>{part('name', name, 'max-w-full truncate')}{part('when', when, lines === 3 ? 'max-w-full pl-3 -indent-3 whitespace-normal' : 'max-w-full truncate')}</>
      )}
      {accountPart}
      {part('note', note, 'min-w-20 flex-[1_1_5rem] truncate')}
    </span>
  );
}

export interface MoneyRowProps {
  /** A CategoryGlyph, a selection tick, a date. */
  leading?: ReactNode;
  title: ReactNode;
  /** Small marks beside the title (status, tags). They give way first. */
  badges?: ReactNode;
  /** Plain text, or RowDetails when there are several facts to fit. */
  subtitle?: ReactNode;
  /** The figure, usually `<Amount value={…} />` left neutral. */
  amount?: ReactNode;
  /** A quieter figure under it, e.g. the running balance. */
  amountNote?: ReactNode;
  /** The type of money, drawn as the stripe. */
  stripe?: AmountKind;
  /** Controls after the row's own button (confirm, ⋯). */
  trailing?: ReactNode;
  /** Small icon buttons (`size-6`) under the amount while the row is hovered or has the
   *  keyboard's focus. They are as wide
   *  as a short amount: words would cover the line beside it. A finger sees neither, so
   *  offer the same in a ⋯ menu too. */
  hoverActions?: ReactNode;
  /** What pressing the row does. Without `onPress` or `href` it is plain text. */
  onPress?: () => void;
  href?: string;
  /** Set for a row that toggles (selecting, reconcile ticks). */
  pressed?: boolean;
  /** Tint the row as chosen. */
  highlighted?: boolean;
  /** What this row opens is on screen beside it: the item of a ColumnFrame (`href`),
   *  or the transaction in the panel (`onPress`). */
  current?: boolean;
  className?: string;
}

/**
 * The look of every row about money: icon, name over a quiet line, plain amount,
 * stripe. TransactionRow fills it from a transaction; use it directly for things
 * that aren't transactions yet (scheduled items, transfers, forecasts). Put it
 * straight inside a ListCard or GroupCard, which draw the divider.
 */
export function MoneyRow({
  leading,
  title,
  badges,
  subtitle,
  amount,
  amountNote,
  stripe,
  trailing,
  hoverActions,
  onPress,
  href,
  pressed,
  highlighted,
  current,
  className,
}: MoneyRowProps) {
  const t = useTranslations('transactionRow.kind');
  const body = (
    <>
      {leading}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span data-slot="row-title" className="text-foreground min-w-0 truncate text-[15px] leading-5">{title}</span>
          {/* The stripe is colour only; say the type for those who can't see it. */}
          {stripe && stripe !== 'neutral' && stripe !== 'inherit' && <span className="sr-only">, {t(stripe)}</span>}
          {badges}
        </span>
        {subtitle != null && subtitle !== '' && (
          <span data-slot="row-subtitle" className="text-muted-foreground mt-0.5 block truncate text-[13px] leading-[18px]">
            {subtitle}
          </span>
        )}
      </span>
      {amount != null && (
        <span
          className={cn(
            'shrink-0 text-right',
            // Moves up to make room, so nothing else in the row does.
            hoverActions && 'transition-transform group-hover/row:-translate-y-3 group-has-focus-visible/row:-translate-y-3',
          )}
        >
          <span data-slot="row-amount" className="block text-[15px] leading-5 font-medium">{amount}</span>
          {amountNote != null && (
            <span data-slot="row-amount-note" className="text-muted-foreground mt-0.5 block text-xs leading-[18px]">{amountNote}</span>
          )}
        </span>
      )}
      {stripe && <KindStripe kind={stripe} />}
    </>
  );

  const bodyClass = cn('flex min-h-[56px] w-full min-w-0 flex-1 items-center gap-3 py-2 pl-4 text-left', trailing ? 'pr-1' : 'pr-4');
  const pressClass = cn(
    bodyClass,
    'hover:bg-muted/50 focus-visible:ring-ring/60 cursor-pointer text-inherit no-underline transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset',
  );

  const main = href ? (
    <Link href={href} aria-current={current ? 'page' : undefined} className={pressClass}>{body}</Link>
  ) : onPress ? (
    <button type="button" onClick={onPress} aria-pressed={pressed} aria-current={current || undefined} className={pressClass}>{body}</button>
  ) : (
    <div className={bodyClass}>{body}</div>
  );

  return (
    <div data-slot="money-row" className={cn('flex items-center', highlighted && 'bg-primary/5', current && 'bg-primary/10', hoverActions && 'group/row', className)}>
      {hoverActions ? (
        // Not inside the link or button: a control can't hold another.
        <div className="relative flex min-w-0 flex-1">
          {main}
          <div
            data-slot="row-hover-actions"
            className={cn(
              'pointer-events-none absolute bottom-1 flex gap-1 opacity-0 transition-opacity group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-has-focus-visible/row:pointer-events-auto group-has-focus-visible/row:opacity-100',
              // In line with the amount's end, left of the stripe.
              trailing ? 'right-[19px]' : 'right-[31px]',
            )}
          >
            {hoverActions}
          </div>
        </div>
      ) : main}
      {trailing && <div className="flex shrink-0 items-center pr-2">{trailing}</div>}
    </div>
  );
}
