'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  SYNC_FAILED_EVENT,
  applyServerState,
  changeMissing,
  savesAnswered,
  savesOnTheirWay,
  statesApplied,
  useChangeMissing,
  type SyncFailedDetail,
} from '@/lib/store/hydrate';
import { fetchLedgerNotice, fetchStateStamped, mutateWithOutcome, upgradeAnyway } from '@/lib/api-client';
import { useReach, whenReachableAgain } from '@/lib/reach';
import { localToday } from '@/shared/local-today';
import { LEDGER_FILE_PAGES, SETTINGS_PAGES } from '@/components/settings-pages';
import { failureToast } from '@/components/failure-toast';
import { NoticeBanner } from '@/components/notice-banner';
import { useErrorText } from '@/components/use-error-text';
import { markHydrated } from '@/components/use-hydrated';
import { useOutdated } from '@/lib/outdated';
import type { ErrorWithI18n } from '@/shared/i18n-error';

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

// If the first load hangs (it is a save, which api-client never cuts short), the
// seeded pages would sit on their skeleton forever. After this long they paint the
// seed as if the load had failed; a late answer still replaces it when it
// arrives.
const HYDRATION_FALLBACK_MS = 8000;

/** How many times the message of a missing change was closed: a new one is a new toast. */
let told = 0;

export function StoreHydration() {
  const t = useTranslations();
  const pathname = usePathname();
  const [unavailable, setUnavailable] = useState<{ code: string; params: Record<string, string | number> } | null>(
    null,
  );
  const [upgrading, setUpgrading] = useState(false);
  const outdated = useOutdated((s) => s.outdated);
  const away = useReach((s) => s.away);
  // The effect's reload, for the Upgrade anyway button.
  const syncRef = useRef<(force?: boolean) => void>(() => {});
  // Read through a ref so the effect below runs once, not on every locale change.
  const errorText = useErrorText();
  const tRef = useRef(t);
  const errorTextRef = useRef(errorText);
  useEffect(() => {
    tRef.current = t;
    errorTextRef.current = errorText;
  }, [t, errorText]);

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
    /** The ledger answered: put its state on screen, unless a later one is there already. The
     *  rest is for an older state too. */
    const loaded = (...[state, stamp, saves]: Parameters<typeof applyServerState>): void => {
      if (cancelled) return;
      setUnavailable(null);
      applyServerState(state, stamp, saves);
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

    /** Read the ledger, and put it on screen unless it is older than what is there (its stamp
     *  says), or a save is still being written (then again once that is answered, or had no
     *  answer for as long as a read may take; `unsaved` says to drop it all the same, for a
     *  refused change that must leave the screen). */
    const sync = async (force = false, unsaved = false) => {
      if (inFlight && !force) return;
      inFlight = true;
      const before = statesApplied();
      try {
        const { state, stamp, saves } = await fetchStateStamped();
        if (cancelled) return;
        if (unsaved || !savesOnTheirWay()) loaded(state, stamp, saves);
        else readLater();
      } catch (err) {
        // A state was put on screen while this read was on its way: the ledger answered
        // something newer, so this failure is not how it is now.
        if (isLedgerUnavailable((err as Partial<ErrorWithI18n>).code) && statesApplied() !== before) return;
        if (!noticed(err)) console.error('Could not load state from server', err);
      } finally {
        inFlight = false;
        if (!cancelled) settleHydration();
      }
    };
    let readingLater = false;
    const readLater = () => {
      if (readingLater) return;
      readingLater = true;
      void savesAnswered().then(() => {
        readingLater = false;
        if (!cancelled) void sync(true);
      });
    };

    /** The first load, a save, is on its way. */
    let opening = true;
    fallbackId = setTimeout(() => {
      fallbackId = undefined;
      if (cancelled) return;
      markHydrated();
      // The first load is a save, so it is never cut short (lib/api-client.ts). Reads don't
      // wait for one that hangs: they are how it shows that the server can't be reached.
      if (opening) void sync(true);
    }, HYDRATION_FALLBACK_MS);

    // First load: materialize any due scheduled occurrences (idempotent), which
    // returns the full projected state. Fall back to a plain read on failure.
    // Ambient: the app does this on every load, so it isn't the user's change
    // for the overwrite warning (design §7.2).
    inFlight = true;
    void (async () => {
      let again = false;
      try {
        const { state, stamp, saves } = await mutateWithOutcome('generateDueScheduled', { today: localToday() }, { origin: 'ambient' });
        // It can take long, and the page is in use by then: what is being saved stays as it is
        // shown, and the read below brings all of it.
        if (savesOnTheirWay()) again = true;
        else loaded(state, stamp, saves);
      } catch (err) {
        again = true;
        // The read below says how the ledger is now (a ledger that won't open, too).
        if (!isLedgerUnavailable((err as Partial<ErrorWithI18n>).code)) console.error('Could not generate scheduled items', err);
      } finally {
        opening = false;
        inFlight = false;
      }
      if (cancelled) return;
      // Without a state, wait for the read to settle (sync settles
      // hydration in its own finally).
      if (again) await sync(true);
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

    // One message, "may have been saved", for every change that is gone from the screen with
    // its save unanswered, and for every save that failed without saying whether it went
    // through. It stays while there is one of the first; then it goes, or, when a save failed
    // meanwhile, becomes the usual one about that, which goes by itself.
    let telling = false;
    /** What the last such failure said. */
    let failed: string | null = null;
    let said = 0;
    const tellMaybe = () => {
      const mine = told;
      const saying = ++said;
      // It closes by itself, or by the person's hand. The next one is a new toast then: sonner
      // takes this one out 200 ms later, whatever it is made to say meanwhile. What it said was
      // read, but not what it was to say next and hadn't drawn yet.
      const closed = () => {
        if (mine !== told) return;
        told += 1;
        if (saying === said) failed = null;
        else tellMaybe();
      };
      toast.error(tRef.current('error.maybeSaved'), {
        id: `maybe-saved-${mine}`,
        description: telling ? tRef.current('error.checkFirst') : failed,
        duration: telling ? Infinity : undefined,
        onDismiss: closed,
        onAutoClose: closed,
      });
    };
    const onMissing = ({ missing }: { missing: boolean }) => {
      if (missing === telling) return;
      telling = missing;
      if (missing || failed) tellMaybe();
      else toast.dismiss(`maybe-saved-${told++}`);
    };
    const stopMissing = useChangeMissing.subscribe(onMissing);
    // Due already, when this mounts again; the toaster, which mounts with it, listens by then.
    const dueId = setTimeout(() => onMissing(useChangeMissing.getState()));

    // A rejected mutation leaves the optimistic local change on screen as if
    // it had saved. Reload the server's state and say so. Without an answer, or
    // after a fault of the server, the write may have gone through all the same.
    // `force`: a read already in flight may have left before the failure, but its
    // answer is still the server's truth — fetching again costs one request and
    // can't show anything stale. It also decides about the notice of a ledger that
    // couldn't be had for this save: it may answer again by now.
    const onSyncFailed = (e: Event) => {
      const { error, handled } = (e as CustomEvent<SyncFailedDetail>).detail;
      const { status, code } = (error ?? {}) as { status?: number; code?: string };
      const noLedger = isLedgerUnavailable(code); // answered before anything is written, also as a 503
      if (handled) {
        if (noLedger) readLater(); // the form reads too, before its save is over
        return;
      }
      const tr = tRef.current;
      if (noLedger || (status !== undefined && status < 500)) {
        failureToast(error, tr('error.syncFailed'), { description: errorTextRef.current(error) });
      } else {
        telling = changeMissing();
        failed = status === undefined ? tr('error.checkFirst') : errorTextRef.current(error);
        tellMaybe();
      }
      if (!cancelled) void sync(true, true);
    };

    // While the server can't be reached, a try again every 30 s (lib/reach.ts).
    const stopAsking = whenReachableAgain(() => void sync());
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    window.addEventListener(SYNC_FAILED_EVENT, onSyncFailed);

    return () => {
      cancelled = true;
      if (fallbackId !== undefined) clearTimeout(fallbackId);
      stopAsking();
      stopMissing();
      clearTimeout(dueId);
      onMissing({ missing: false });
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
              .catch((err: unknown) => failureToast(err, errorText(err)))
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
  // One banner at a time: a page from before an update of finch has to be loaded again first,
  // and what the server said last waits until it can be reached.
  if (onLedgerFilePage) return outdated || away ? null : <NoticeBanner>{body}</NoticeBanner>;
  return (
    <div role="alert" className="bg-background/95 fixed inset-0 z-50 flex items-center justify-center p-6">
      <div className="border-border bg-card max-w-md rounded-xl border p-5 shadow-sm">{body}</div>
    </div>
  );
}
