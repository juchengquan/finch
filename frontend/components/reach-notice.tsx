'use client';

import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { NoticeBanner } from '@/components/notice-banner';
import { useOutdated } from '@/lib/outdated';
import { FAULTS_TO_SAY, useReach } from '@/lib/reach';

/** The server can't be reached (lib/reach.ts), or it answers and can't open the ledger while a
 *  page waits for its first one: a quiet line at the top, over everything, that asks nothing
 *  of the person and goes away by itself. Reads keep trying meanwhile; what was typed stays
 *  where it is. Never both: without an answer nothing is known of the ledger.
 *
 *  On <body>, as the update notice is, so that an open form neither covers it nor hides it
 *  from screen readers. That notice goes first: it needs something done. */
export function ReachNotice() {
  const t = useTranslations();
  const says = useReach((s) => (s.away ? 'reachNotice' : s.faults >= FAULTS_TO_SAY ? 'openingNotice' : null));
  const outdated = useOutdated((s) => s.outdated);
  if (!says || outdated) return null;
  return createPortal(
    <NoticeBanner data-slot={says === 'reachNotice' ? 'reach-notice' : 'opening-notice'} role="status" aria-live="polite" className="z-[59]">
      <div className="mx-auto flex max-w-3xl items-baseline gap-2">
        <p className="text-foreground text-sm font-medium">{t(`${says}.title`)}</p>
        <p className="text-muted-foreground text-xs">{t(`${says}.body`)}</p>
      </div>
    </NoticeBanner>,
    document.body,
  );
}
