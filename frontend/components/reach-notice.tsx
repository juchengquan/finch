'use client';

import { useTranslations } from 'next-intl';
import { NoticeBanner } from '@/components/notice-banner';
import { useReach } from '@/lib/reach';

/** The server can't be reached (lib/reach.ts): a quiet line at the top, over everything,
 *  that asks nothing of the person and goes away by itself when an answer comes. Reads
 *  keep trying meanwhile; what was typed stays where it is. */
export function ReachNotice() {
  const t = useTranslations('reachNotice');
  const away = useReach((s) => s.away);
  if (!away) return null;
  return (
    <NoticeBanner data-slot="reach-notice" aria-live="polite" className="z-[59]">
      <div className="mx-auto flex max-w-3xl items-baseline gap-2">
        <p className="text-foreground text-sm font-medium">{t('title')}</p>
        <p className="text-muted-foreground text-xs">{t('body')}</p>
      </div>
    </NoticeBanner>
  );
}
