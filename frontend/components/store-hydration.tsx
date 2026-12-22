'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  SYNC_FAILED_EVENT,
  applyServerState,
  type SyncFailedDetail,
} from '@/lib/store/hydrate';
import { fetchLedgerNotice, fetchState, mutate, upgradeAnyway } from '@/lib/api-client';
import { localToday } from '@/lib/local-today';
import { LEDGER_FILE_PAGES, SETTINGS_PAGES } from '@/components/settings-pages';
import { NOTICE_HEIGHT_VAR } from '@/components/shell-metrics';
import { markHydrated } from '@/components/use-hydrated';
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
// covers the app, and points to the pages where the ledger can be exported as it
// is, or replaced by a backup or an import (finch keeps a copy first). On those
// (LEDGER_FILE_PAGES) the notice is a banner, so their controls stay usable.
//
// After an older version of finch opened the ledger (design §2.6.2): when finch
// recovered it, a one-time notice says so; when it holds it (new problems, an
// upgrade waiting), the notice above also offers "Upgrade anyway", which keeps
// a copy of the ledger first.

/** The codes of the server's answers for a ledger it won't open. */
function isLedgerUnavailable(code: string | undefined): code is string {
  return !!code && (code.startsWith('error.ledgerRefused.') || code === 'error.ledgerBusy');
}

const HELD_CODE = 'error.ledgerRefused.loweredHeld';

// If the first load hangs (api-client has no request timeout), the seeded
// pages would sit on their skeleton forever. After this long they paint the
// seed as if the load had failed; a late answer still replaces it when it
// arrives.
const HYDRATION_FALLBACK_MS = 8000;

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
    let fallbackId: ReturnType<typeof setTimeout> | undefined;

    // The seeded pages can leave their skeleton once the first load has
    // settled: either success (state replaced the seed) or failure (the seed
    // plus the notice is the best we have). Called from the load that actually
    // settles, so a failed first call waits for its fallback read instead of
    // letting the seed flash and then get replaced.
    const settleHydration = () => {
      if (fallbackId !== undefined) {
        clearTimeout(fallbackId);
        fallbackId = undefined;
      }
      markHydrated();
    };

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

    const sync = async (force = false) => {
      if (inFlight && !force) return;
      inFlight = true;
      try {
        const state = await fetchState();
        loaded(state);
      } catch (err) {
        if (!noticed(err)) console.error('Could not load state from server', err);
      } finally {
        inFlight = false;
        if (!cancelled) settleHydration();
      }
    };

    fallbackId = setTimeout(() => {
      fallbackId = undefined;
      if (!cancelled) markHydrated();
    }, HYDRATION_FALLBACK_MS);

    // First load: materialize any due scheduled occurrences (idempotent), which
    // returns the full projected state. Fall back to a plain read on failure.
    // Ambient: the app does this on every load, so it isn't the user's change
    // for the overwrite warning (design §7.2).
    inFlight = true;
    void (async () => {
      let failed = false;
      try {
        const state = await mutate('generateDueScheduled', { today: localToday() }, { origin: 'ambient' });
        loaded(state);
      } catch (err) {
        failed = true;
        if (!noticed(err)) console.error('Could not generate scheduled items', err);
      } finally {
        inFlight = false;
      }
      if (cancelled) return;
      // On failure, wait for the fallback read to settle (sync settles
      // hydration in its own finally).
      if (failed) await sync(true);
      else settleHydration();
    })();

    syncRef.current = (force = false) => {
      noticeAsked = false;
      void sync(force);
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') void sync();
    };
    const onFocus = () => void sync();

    // A rejected mutation leaves the optimistic local change on screen as if
    // it had saved. Reload the server's state (it never took the change) and
    // say so. `force`: a read already in flight may have left before the
    // failure, but its answer is still the server's truth — fetching again
    // costs one request and can't show anything stale.
    const onSyncFailed = (e: Event) => {
      const { error, handled } = (e as CustomEvent<SyncFailedDetail>).detail;
      if (noticed(error) || handled) return;
      const tr = tRef.current;
      const coded = error as Partial<ErrorWithI18n> | undefined;
      const reason =
        coded?.code && tr.has(coded.code)
          ? tr(coded.code, coded.params)
          : error instanceof Error
            ? error.message
            : undefined;
      toast.error(tr('error.syncFailed'), { description: reason });
      if (!cancelled) void sync(true);
    };

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    window.addEventListener(SYNC_FAILED_EVENT, onSyncFailed);

    return () => {
      cancelled = true;
      if (fallbackId !== undefined) clearTimeout(fallbackId);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener(SYNC_FAILED_EVENT, onSyncFailed);
    };
  }, []);

  if (!unavailable) return null;
  const message = t.has(unavailable.code) ? t(unavailable.code, unavailable.params) : unavailable.code;
  const onLedgerFilePage = LEDGER_FILE_PAGES.includes(pathname);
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
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {(['importExport', 'backups'] as const).map((id) => {
          const { href } = SETTINGS_PAGES.find((page) => page.id === id)!;
          return href !== pathname && (
            <Link key={id} href={href} className="text-foreground text-xs font-medium underline">
              {t('ledgerNotice.action', { page: t(`nav.${id}`) })}
            </Link>
          );
        })}
      </div>
    </div>
  );
  if (onLedgerFilePage) return <NoticeBanner>{body}</NoticeBanner>;
  return (
    <div role="alert" className="bg-background/95 fixed inset-0 z-50 flex items-center justify-center p-6">
      <div className="border-border bg-card max-w-md rounded-xl border p-5 shadow-sm">{body}</div>
    </div>
  );
}

/** Along the top of the window. It says how tall it is, and the shell and a phone's
 *  page header start below it: the first controls of a page are what it is there for. */
function NoticeBanner({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const rootStyle = document.documentElement.style;
    const publish = () => rootStyle.setProperty(NOTICE_HEIGHT_VAR, `${el.offsetHeight}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      rootStyle.removeProperty(NOTICE_HEIGHT_VAR);
    };
  }, []);
  return (
    <div ref={ref} role="alert" className="border-warning bg-card fixed inset-x-0 top-0 z-50 border-b px-5 py-3 shadow-sm">
      {children}
    </div>
  );
}
