'use client';

import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/**
 * A pulsing placeholder block for content that is still loading. Pure
 * presentation: `aria-hidden` by default because the surrounding region
 * carries the busy state (`role="status"`), so a screen reader hears one
 * status, not a pile of anonymous boxes.
 */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('bg-secondary animate-pulse rounded-md', className)} />;
}

/**
 * The shared loading state for the seeded pages: a page-header block plus a
 * few card rows. Sized roughly like the real content so the page doesn't jump
 * when the data arrives. Announced once as a live status ("Loading…"); the
 * visual shapes are hidden from assistive tech.
 */
export function PageSkeleton({ rows = 5 }: { rows?: number }) {
  const t = useTranslations('common');
  return (
    <div className="px-5 pt-2" role="status" aria-busy>
      <span className="sr-only">{t('loading')}</span>
      <div aria-hidden>
        <Skeleton className="h-3 w-24" />
        <Skeleton className="mt-3 h-12 w-44" />
        <Skeleton className="mt-2 h-3 w-20" />
        <div className="mt-8 flex gap-2">
          <Skeleton className="h-9 flex-1 rounded-full" />
          <Skeleton className="h-9 w-24 rounded-full" />
        </div>
        <div className="mt-5 flex flex-col gap-3">
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="border-border rounded-xl border p-4">
              <div className="flex items-center justify-between gap-4">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-4 w-16" />
              </div>
              <Skeleton className="mt-2 h-3 w-2/3" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
