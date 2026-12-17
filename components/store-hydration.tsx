'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  LOCKED_SKIPPED_EVENT,
  SYNC_FAILED_EVENT,
  applyServerState,
  type LockedSkippedDetail,
  type SyncFailedDetail,
} from '@/lib/store/hydrate';
import { fetchLedgerNotice, fetchState, mutate, upgradeAnyway } from '@/lib/api-client';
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
//
// When the server won't open the ledger (it needs a newer finch, can't be
// read safely, or is busy: plans/2026-12-15-contract-and-versions-design.md
// §2.3), the store keeps its seed data, which isn't the user's. So the notice
// covers the app, and points to Settings › Account, where the ledger can be
// exported as it is, or replaced by a backup or an import (finch keeps a copy
// first). There the notice is a banner, so those controls stay usable.
//
// After an older version of finch opened the ledger (design §2.6.2): when finch
// recovered it, a one-time notice says so; when it holds it (new problems, an
// upgrade waiting), the notice above also offers "Upgrade anyway", which keeps
// a copy of the ledger first.

/** The codes of the server's answers for a ledger it won't open. */
function isLedgerUnavailable(code: string | undefined): code is string {
  return !!code && (code.startsWith('error.ledgerRefused.') || code === 'error.ledgerBusy');
}

const ACCOUNT_SETTINGS = '/settings/account';
const HELD_CODE = 'error.ledgerRefused.loweredHeld';

export function StoreHydration() {
  const t = useTranslations();
  const pathname = usePathname();
  const [unavailable, setUnavailable] = useState<{ code: string; params: Record<string, string | number> } | null>(
    null,
  );
  const [upgrading, setUpgrading] = useState(false);
  // The effect's reload, for the Upgrade anyway button.
  const syncRef = useRef<(force?: boolean) => void>(() => {});
  // Read through a ref so the effect below runs once, not on every locale change.
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;

    let noticeAsked = false;
    const loaded = (state: Parameters<typeof applyServerState>[0]) => {
      if (cancelled) return;
      applyServerState(state);
      setUnavailable(null);
      // Once per load of the ledger: the server gives the notice once.
      if (noticeAsked) return;
      noticeAsked = true;
      void fetchLedgerNotice()
        .then((notice) => {
          if (!notice || cancelled) return;
          const tr = tRef.current;
          toast.info(
            notice.problems === 0
              ? tr('ledgerNotice.olderVersionClean')
              : tr('ledgerNotice.olderVersionProblems', { count: notice.problems }),
            { duration: 20000 },
          );
        })
        .catch(() => {});
    };
    // True when the failure is a ledger the server won't open: then the
    // notice says so, instead of a log line.
    const noticed = (err: unknown): boolean => {
      const coded = err as Partial<ErrorWithI18n> | undefined;
      if (!isLedgerUnavailable(coded?.code)) return false;
      if (!cancelled) setUnavailable({ code: coded.code, params: coded.params ?? {} });
      return true;
    };

    const sync = (force = false) => {
      if (inFlight && !force) return;
      inFlight = true;
      void fetchState()
        .then(loaded)
        .catch((err) => {
          if (!noticed(err)) console.error('Could not load state from server', err);
        })
        .finally(() => {
          inFlight = false;
        });
    };

    // First load: materialize any due scheduled occurrences (idempotent), which
    // returns the full projected state. Fall back to a plain read on failure.
    // Ambient: the app does this on every load, so it isn't the user's change
    // for the overwrite warning (design §7.2).
    inFlight = true;
    void mutate('generateDueScheduled', { today: localToday() }, { origin: 'ambient' })
      .then(loaded)
      .catch((err) => {
        if (!noticed(err)) console.error('Could not generate scheduled items', err);
        if (!cancelled) sync();
      })
      .finally(() => {
        inFlight = false;
      });

    syncRef.current = (force = false) => {
      noticeAsked = false;
      sync(force);
    };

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
      if (noticed(error)) return;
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

  if (!unavailable) return null;
  const message = t.has(unavailable.code) ? t(unavailable.code, unavailable.params) : unavailable.code;
  const onAccountSettings = pathname === ACCOUNT_SETTINGS || pathname.startsWith(`${ACCOUNT_SETTINGS}/`);
  const body = (
    <div className="space-y-2">
      <p className="text-foreground text-sm font-medium">{message}</p>
      {unavailable.code === HELD_CODE && (
        <button
          type="button"
          disabled={upgrading}
          onClick={() => {
            setUpgrading(true);
            upgradeAnyway()
              .then(() => syncRef.current(true))
              .catch((err: unknown) => {
                const coded = err as Partial<ErrorWithI18n> | undefined;
                toast.error(
                  coded?.code && t.has(coded.code)
                    ? t(coded.code, coded.params)
                    : err instanceof Error
                      ? err.message
                      : String(err),
                );
              })
              .finally(() => setUpgrading(false));
          }}
          className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-50"
        >
          {t('ledgerNotice.upgradeAnyway')}
        </button>
      )}
      <p className="text-muted-foreground text-xs">{t('ledgerNotice.hint')}</p>
      {!onAccountSettings && (
        <Link href={ACCOUNT_SETTINGS} className="text-foreground inline-block text-xs font-medium underline">
          {t('ledgerNotice.action')}
        </Link>
      )}
    </div>
  );
  if (onAccountSettings) {
    return (
      <div role="alert" className="border-warning bg-card fixed inset-x-0 top-0 z-50 border-b px-5 py-3 shadow-sm">
        {body}
      </div>
    );
  }
  return (
    <div role="alert" className="bg-background/95 fixed inset-0 z-50 flex items-center justify-center p-6">
      <div className="border-border bg-card max-w-md rounded-xl border p-5 shadow-sm">{body}</div>
    </div>
  );
}
