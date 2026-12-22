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

export interface MoneyRowProps {
  /** A CategoryGlyph, a selection tick, a date. */
  leading?: ReactNode;
  title: ReactNode;
  /** Small marks beside the title (status, tags). They give way first. */
  badges?: ReactNode;
  subtitle?: ReactNode;
  /** The figure, usually `<Amount value={…} />` left neutral. */
  amount?: ReactNode;
  /** A quieter figure under it, e.g. the running balance. */
  amountNote?: ReactNode;
  /** The type of money, drawn as the stripe. */
  stripe?: AmountKind;
  /** Controls after the row's own button (confirm, ⋯). */
  trailing?: ReactNode;
  /** What pressing the row does. Without `onPress` or `href` it is plain text. */
  onPress?: () => void;
  href?: string;
  /** Set for a row that toggles (selecting, reconcile ticks). */
  pressed?: boolean;
  /** Tint the row as chosen. */
  highlighted?: boolean;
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
  onPress,
  href,
  pressed,
  highlighted,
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
        <span className="shrink-0 text-right">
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

  return (
    <div data-slot="money-row" className={cn('flex items-center', highlighted && 'bg-primary/5', className)}>
      {href ? (
        <Link href={href} className={pressClass}>{body}</Link>
      ) : onPress ? (
        <button type="button" onClick={onPress} aria-pressed={pressed} className={pressClass}>{body}</button>
      ) : (
        <div className={bodyClass}>{body}</div>
      )}
      {trailing && <div className="flex shrink-0 items-center pr-2">{trailing}</div>}
    </div>
  );
}
