'use client';

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { NoticeBanner } from '@/components/notice-banner';
import { Button } from '@/components/ui/button';
import { useOutdated } from '@/lib/outdated';

/** finch was updated while this page stayed open, and a save was refused for it
 *  (lib/outdated.ts). It stays until the page is loaded again, which only the person does:
 *  what they typed is still here, and only here.
 *
 *  Over everything, an open form too, so it hangs on <body>. `aria-live` keeps a form that
 *  is a modal dialog from hiding it from screen readers (NoticeBanner also keeps its
 *  aria). While a modal dialog is open its focus trap keeps Tab inside the form, so Alt+R
 *  (or Ctrl/Cmd+Shift+R) reloads from anywhere, the form included. */
export function UpdateNotice() {
  const t = useTranslations('updateNotice');
  const outdated = useOutdated((s) => s.outdated);
  useEffect(() => {
    if (!outdated) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.code !== 'KeyR') return;
      const altR = e.altKey && !e.ctrlKey && !e.metaKey;
      const hardR = (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey;
      if (!altR && !hardR) return;
      e.preventDefault();
      window.location.reload();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [outdated]);
  if (!outdated) return null;
  return createPortal(
    <NoticeBanner data-slot="update-notice" aria-live="assertive" className="z-[60]">
      <div className="mx-auto flex max-w-3xl items-center gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-foreground text-sm font-medium">{t('title')}</p>
          <p className="text-muted-foreground text-xs">{t('body')}</p>
        </div>
        <kbd className="text-muted-foreground border-border hidden shrink-0 rounded border px-1.5 py-0.5 font-sans text-[11px] sm:inline">{t('shortcut')}</kbd>
        <Button size="sm" onClick={() => window.location.reload()}>{t('reload')}</Button>
      </div>
    </NoticeBanner>,
    document.body,
  );
}
