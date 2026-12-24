'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { useFinanceStore } from '@/lib/store';
import {
  SYNC_FAILED_EVENT,
  applyServerState,
  changeMissing,
  isLedgerUnavailable,
  savesAnswered,
  savesOnTheirWay,
  statesApplied,
  useChangeMissing,
  type SyncFailedDetail,
} from '@/lib/store/hydrate';
import { fetchLedgerNotice, fetchStateStamped, mutateWithOutcome, upgradeAnyway, workOnItsWay } from '@/lib/api-client';
import { askAgainMs, retryDelays, useReach, whenReachableAgain } from '@/lib/reach';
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
// Until a state has come the pages keep their placeholders (use-hydrated.ts), and it is
// asked for again and again.
//
// Each tab keeps its own in-memory mirror, so a change made in one tab is
// invisible to others until they re-sync. We therefore also refetch whenever
// the tab regains visibility/focus — switching back to a tab pulls the latest
// server state (which already includes every committed mutation).
//
// When the server won't open the ledger (it needs a newer finch, can't be
// read safely, or is busy: plans/2026-12-15-contract-and-versions-design.md
// §2.3), the pages under it hold placeholders, or the ledger as it was before. So
// the notice covers the app, and points to the pages where the ledger can be exported
// as it is, or replaced by a backup or an import (finch keeps a copy first). On those
// (LEDGER_FILE_PAGES) the notice is a banner, so their controls stay usable. While it is
// up the page looks again every 30 s, so it goes by itself once the ledger can be had.
//
// After an older version of finch opened the ledger (design §2.6.2): when finch
// recovered it, a one-time notice says so; when it holds it (new problems, an
// upgrade waiting), the notice above also offers "Upgrade anyway", which keeps
// a copy of the ledger first.

const HELD_CODE = 'error.ledgerRefused.loweredHeld';

// The first load is a save, which api-client never cuts short. When it has had no answer for
// this long, a read goes beside it: that one tells whether the server can be reached, and
// can bring the ledger.
const READ_BESIDE_MS = 8000;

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
    let lastRead = 0;

    // The pages leave their placeholders once a ledger is on screen, whatever brought it: the
    // first load, a read, or the answer to a save (a reset).
    const atOpening = statesApplied();
    const arrived = () => statesApplied() !== atOpening;
    const stopWaiting = useFinanceStore.subscribe(() => {
      if (!arrived()) return;
      stopWaiting();
      useReach.getState().sound();
      markHydrated();
    });
    // Without one there is nothing to do but ask again: with the pauses of a read after a fault
    // of the server's own (5xx, which can pass), and after the last when it didn't answer or
    // refused the request. The bar is about no answer only, and goes with any answer, which
    // needn't be the ledger's. After the second fault in a row a line says why it takes so
    // long (ReachNotice).
    // While the notice of a ledger that can't be had is up, the page looks again every 30 s,
    // whatever the last read said and also with a ledger on screen: only while it is in front
    // (coming back there it reads at once, `onVisible`), and not beside a change on its way or a
    // file that is being made.
    // The two are one timer, which any read takes over: there is never more than one next read.
    let askAgainId: ReturnType<typeof setTimeout> | undefined;
    let refused = false;
    const nextRead = (pause: number) => {
      clearTimeout(askAgainId);
      askAgainId = setTimeout(() => {
        if (!refused) return arrived() ? undefined : void sync();
        if (document.visibilityState !== 'visible') return;
        if (workOnItsWay()) nextRead(askAgainMs);
        else void sync();
      }, pause);
    };
    const askAgain = (fault: boolean) => {
      if (refused) return nextRead(askAgainMs);
      if (arrived()) return;
      const { fault: count, sound } = useReach.getState();
      if (fault) count();
      else sound();
      const last = retryDelays.length - 1;
      const pause = retryDelays[fault ? Math.min(useReach.getState().faults - 1, last) : last];
      if (pause !== undefined) nextRead(pause);
    };

    let noticeAsked = false;
    /** The ledger answered, whether or not its state went on screen. */
    const answered = (): void => {
      if (cancelled) return;
      // Until a first state is on screen the notice stays: it says why there are only
      // placeholders.
      if (arrived()) {
        refused = false;
        setUnavailable(null);
      }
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
      if (cancelled) return true;
      setUnavailable({ code: coded.code, params: coded.params ?? {} });
      refused = true;
      useReach.getState().sound(); // the notice says why, not the line
      nextRead(askAgainMs);
      return true;
    };

    /** Read the ledger, and put it on screen unless it is older than what is there (its stamp
     *  says), or a save is still being written (then again once that is answered, or had no
     *  answer for as long as a read may take; `unsaved` says to drop it all the same, for a
     *  refused change that must leave the screen). A forced read can start beside another:
     *  only the last one started is tried again, so there is one that asks, not several. */
    const sync = async (force = false, unsaved = false) => {
      if (inFlight && !force) return;
      inFlight = true;
      clearTimeout(askAgainId);
      const mine = ++lastRead;
      const wanted = () => !cancelled && mine === lastRead;
      const before = statesApplied();
      try {
        const { state, stamp, saves } = await fetchStateStamped({ wanted });
        if (cancelled) return;
        if (unsaved || !savesOnTheirWay()) applyServerState(state, stamp, saves);
        else readLater();
        answered();
      } catch (err) {
        // A state was put on screen while this read was on its way: the ledger answered
        // something newer, so this failure is not how it is now. What is, a later read says
        // when there is one.
        if (isLedgerUnavailable((err as Partial<ErrorWithI18n>).code) && statesApplied() !== before) return wanted() ? answered() : undefined;
        if (noticed(err) || !wanted()) return;
        console.error('Could not load state from server', err);
        const { status } = err as { status?: number };
        askAgain(status !== undefined && status >= 500);
      } finally {
        inFlight = false;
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
    const besideId = setTimeout(() => { if (opening) void sync(true); }, READ_BESIDE_MS);

    // First load: materialize any due scheduled occurrences (idempotent), which
    // returns the full projected state. Fall back to a plain read on failure.
    // Ambient: the app does this on every load, so it isn't the user's change
    // for the overwrite warning (design §7.2).
    inFlight = true;
    void (async () => {
      let again = false;
      try {
        const { state, stamp, saves } = await mutateWithOutcome('generateDueScheduled', { today: localToday() }, { origin: 'ambient' });
        if (cancelled) return;
        // It can take long, and the page is in use by then: what is being saved stays as it is
        // shown, and the read below brings all of it.
        if (savesOnTheirWay()) again = true;
        else applyServerState(state, stamp, saves);
        answered();
      } catch (err) {
        again = true;
        // The read below says how the ledger is now (a ledger that won't open, too).
        if (!isLedgerUnavailable((err as Partial<ErrorWithI18n>).code)) console.error('Could not generate scheduled items', err);
      } finally {
        opening = false;
        inFlight = false;
      }
      if (again && !cancelled) await sync(true);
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
      if (handled) return error ? void noticed(error) : answered(); // what the form's own read found
      const { status, code } = (error ?? {}) as { status?: number; code?: string };
      const tr = tRef.current;
      if (isLedgerUnavailable(code) || (status !== undefined && status < 500)) {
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
      clearTimeout(besideId);
      clearTimeout(askAgainId);
      stopWaiting();
      useReach.getState().sound();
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
