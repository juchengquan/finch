'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ChevL, X } from '@/components/icons';
import { MOBILE_SCREEN_HEADER_HEIGHT_PX } from '@/components/shell-metrics';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** The one width of an open item's header and content. */
export const DETAIL_WIDTH = 'mx-auto w-full max-w-5xl';

/**
 * The header of an item opened from a list: its name over one figure, always in
 * view while the item scrolls, with the item's ⋯ menu at the end. One bar for every
 * width. On a phone it is the page's title bar, with back on the left, as tall as
 * ScreenHeader's (toasts clear both). Beside the list it has a close button
 * instead; in between, the top bar's breadcrumb leads back.
 */
export function DetailHeader({
  title,
  caption,
  backHref,
  actions,
}: {
  title: string;
  /** The line under the name: a balance, what is left. */
  caption?: ReactNode;
  /** The list this was opened from. */
  backHref: string;
  /** HeaderButtons, usually one ⋯ menu. */
  actions?: ReactNode;
}) {
  const t = useTranslations('shell');
  const round = cn(buttonVariants({ variant: 'outline', size: 'icon' }), 'size-11 rounded-full md:size-9');
  return (
    <header className="bg-background/95 border-border sticky top-0 z-20 border-b pt-[env(safe-area-inset-top)] backdrop-blur-md md:pt-0">
      <div className={cn(DETAIL_WIDTH, 'flex items-center gap-2 px-4 md:px-8')} style={{ height: MOBILE_SCREEN_HEADER_HEIGHT_PX }}>
        <Link href={backHref} aria-label={t('goBack')} className={cn(round, 'md:hidden')}>
          <ChevL className="-ml-0.5 size-5" />
        </Link>
        <div className="min-w-0 flex-1 max-md:text-center">
          <h1 data-slot="detail-title" tabIndex={-1} className="truncate text-[15px] leading-5 font-semibold outline-none md:text-base">{title}</h1>
          {caption != null && (
            <div className="text-muted-foreground flex min-w-0 items-center gap-1 text-[13px] leading-[18px] max-md:justify-center">{caption}</div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2 max-md:min-w-11">
          {actions}
          <Link href={backHref} aria-label={t('closeDetail')} title={t('closeDetail')} className={cn(round, 'columns:inline-flex hidden')}>
            <X />
          </Link>
        </div>
      </div>
    </header>
  );
}
