'use client';

import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { NoticeBanner } from '@/components/notice-banner';
import { useOutdated } from '@/lib/outdated';
import { useReach } from '@/lib/reach';

/** The server can't be reached (lib/reach.ts): a quiet line at the top, over everything,
 *  that asks nothing of the person and goes away by itself when an answer comes. Reads
 *  keep trying meanwhile; what was typed stays where it is.
 *
 *  On <body>, as the update notice is, so that an open form neither covers it nor hides it
 *  from screen readers. That notice goes first: it needs something done. */
export function ReachNotice() {
  const t = useTranslations('reachNotice');
  const away = useReach((s) => s.away);
  const outdated = useOutdated((s) => s.outdated);
  if (!away || outdated) return null;
  return createPortal(
    <NoticeBanner data-slot="reach-notice" role="status" aria-live="polite" className="z-[59]">
      <div className="mx-auto flex max-w-3xl items-baseline gap-2">
        <p className="text-foreground text-sm font-medium">{t('title')}</p>
        <p className="text-muted-foreground text-xs">{t('body')}</p>
      </div>
    </NoticeBanner>,
    document.body,
  );
}
