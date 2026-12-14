'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  LOCKED_SKIPPED_EVENT,
  SYNC_FAILED_EVENT,
  applyServerState,
  type LockedSkippedDetail,
  type SyncFailedDetail,
} from '@/lib/store/hydrate';
import { fetchState, mutate } from '@/lib/api-client';
import { localToday } from '@/lib/local-today';
import type { ErrorWithI18n } from '@/lib/i18n-error';

// The store starts from seed data so server and first-client render match.
// After mount we load the authoritative state from the server database and
// replace the seed with it. Mutations sync back to the server (see store.ts).
//
// Each tab keeps its own in-memory mirror, so a change made in one tab is
// invisible to others until they re-sync. We therefore also refetch whenever
// the tab regains visibility/focus — switching back to a tab pulls the latest
// server state (which already includes every committed mutation).
export function StoreHydration() {
  const t = useTranslations();
  // Read through a ref so the effect below runs once, not on every locale change.
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;

    const sync = (force = false) => {
      if (inFlight && !force) return;
      inFlight = true;
      void fetchState()
        .then((state) => {
          if (!cancelled) applyServerState(state);
        })
        .catch((err) => console.error('Could not load state from server', err))
        .finally(() => {
          inFlight = false;
        });
    };

    // First load: materialize any due scheduled occurrences (idempotent), which
    // returns the full projected state. Fall back to a plain read on failure.
    inFlight = true;
    void mutate('generateDueScheduled', { today: localToday() })
      .then((state) => {
        if (!cancelled) applyServerState(state);
      })
      .catch((err) => {
        console.error('Could not generate scheduled items', err);
        if (!cancelled) sync();
      })
      .finally(() => {
        inFlight = false;
      });

    const onVisible = () => {
      if (document.visibilityState === 'visible') sync();
    };
    const onFocus = () => sync();

    // A rejected mutation leaves the optimistic local change on screen as if
    // it had saved. Reload the server's state (it never took the change) and
    // say so. `force`: a read already in flight may have left before the
    // failure, but its answer is still the server's truth — fetching again
    // costs one request and can't show anything stale.
    const onSyncFailed = (e: Event) => {
      const { error } = (e as CustomEvent<SyncFailedDetail>).detail;
      const tr = tRef.current;
      const coded = error as Partial<ErrorWithI18n> | undefined;
      const reason =
        coded?.code && tr.has(coded.code)
          ? tr(coded.code, coded.params)
          : error instanceof Error
            ? error.message
            : undefined;
      toast.error(tr('error.syncFailed'), { description: reason });
      if (!cancelled) sync(true);
    };

    // A bulk change saved, but left alone the rows created on iOS that the web
    // can't change yet. The server's state already shows them as they were.
    const onLockedSkipped = (e: Event) => {
      const { count } = (e as CustomEvent<LockedSkippedDetail>).detail;
      toast.info(tRef.current('error.locked.skipped', { count }));
    };

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    window.addEventListener(SYNC_FAILED_EVENT, onSyncFailed);
    window.addEventListener(LOCKED_SKIPPED_EVENT, onLockedSkipped);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener(SYNC_FAILED_EVENT, onSyncFailed);
      window.removeEventListener(LOCKED_SKIPPED_EVENT, onLockedSkipped);
    };
  }, []);
  return null;
}
