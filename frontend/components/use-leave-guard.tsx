'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { guardBack } from '@/lib/back-guard';

/** What to do once the form may go. */
export interface Leaving {
  /** Keep the form open and do this (show something else in it). */
  instead?: () => void;
  /** Close it, then do this, from a history as if it had never been open. */
  then?: () => void;
}

/** What leaving a form would interrupt. */
export interface FormWork {
  /** There are unsaved changes. */
  dirty: boolean;
  /** A save is on its way. */
  busy: boolean;
  /** A save got no answer, so what is typed may be saved already. */
  unsure?: boolean;
}

const IDLE: FormWork = { dirty: false, busy: false };

/**
 * Protects what was typed in a form on every way out of it. `leave` is the one way
 * to close: it asks first when there are unsaved changes, and does nothing while a
 * save is on its way. The Back button and closing the tab are covered here; ✕,
 * Escape, a click outside and opening something else call `leave`. The form reports
 * its state with `useFormWork(onWork, …)`.
 */
export function useLeaveGuard({ open, onLeave, onGiveUp = onLeave, page = false }: {
  open: boolean;
  /** Close it. What was typed is given up. */
  onLeave: () => void;
  /** Give up what was typed because something else follows (`then`). The same as
   *  closing, unless closing itself goes somewhere. */
  onGiveUp?: () => void;
  /** The form is a page of its own: Back leaves it as usual, and is only held while
   *  there is something to lose. */
  page?: boolean;
}): {
  leave: (leaving?: Leaving) => void;
  /** Close without asking: it is saved, or deleted. */
  finish: () => void;
  prompt: ReactNode;
  work: FormWork;
  onWork: (work: FormWork) => void;
} {
  const t = useTranslations('form.unsaved');
  const [asking, setAsking] = useState<Leaving | null>(null);
  const [work, setWork] = useState(IDLE);
  const release = useRef<() => Promise<void>>(() => Promise.resolve());
  const holdBack = open && (!page || work.dirty || work.busy);

  // Read by `leave` without waiting for a drawing: Escape can follow the last letter
  // within the same few milliseconds.
  const latest = useRef(IDLE);
  const onWork = useCallback((next: FormWork) => {
    latest.current = next;
    setWork((w) => (w.dirty === next.dirty && w.busy === next.busy && w.unsure === next.unsure ? w : next));
  }, []);
  const now = useRef({ onLeave, onGiveUp });
  useEffect(() => { now.current = { onLeave, onGiveUp }; });

  const finish = useCallback(() => {
    // Leaving a page goes somewhere, and that has to come after the extra history
    // entry is off, or Back would undo it.
    if (page) void release.current().then(now.current.onLeave);
    else now.current.onLeave();
  }, [page]);
  const go = useCallback(({ instead, then }: Leaving) => {
    if (instead) return instead();
    if (!then) return finish();
    now.current.onGiveUp();
    void release.current().then(then);
  }, [finish]);

  const leave = useCallback((leaving: Leaving = {}) => {
    if (latest.current.busy) return;
    if (latest.current.dirty) setAsking(leaving);
    else go(leaving);
  }, [go]);

  useEffect(() => {
    if (!holdBack) return;
    release.current = guardBack(() => {
      leave();
      return latest.current.dirty || latest.current.busy;
    });
    return () => void release.current();
  }, [holdBack, leave]);

  useEffect(() => {
    if (!open || !(work.dirty || work.busy)) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [open, work]);

  const prompt = (
    <Dialog open={asking !== null && open} onOpenChange={(o) => !o && setAsking(null)}>
      <DialogContent showCloseButton={false} className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t(work.unsure ? 'unsure' : 'description')}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setAsking(null)}>{t('keep')}</Button>
          <Button
            variant="destructive"
            onClick={() => {
              setAsking(null);
              if (asking) go(asking);
            }}
          >
            {t('discard')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { leave, finish, prompt, work, onWork };
}

/** Tell the guard around this form what leaving it would interrupt. */
export function useFormWork(onWork: (work: FormWork) => void, dirty: boolean, busy: boolean, unsure = false): void {
  useLayoutEffect(() => onWork({ dirty, busy, unsure }), [onWork, dirty, busy, unsure]);
  useLayoutEffect(() => () => onWork(IDLE), [onWork]);
}

/** A save that can't be started again while it runs. A disabled button isn't enough:
 *  two presses can land before the first has drawn anything. */
export function useOnce(save: () => Promise<void>): () => Promise<void> {
  const running = useRef(false);
  return async () => {
    if (running.current) return;
    running.current = true;
    try {
      await save();
    } finally {
      running.current = false;
    }
  };
}
