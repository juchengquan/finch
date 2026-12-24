'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { toast, type ExternalToast } from 'sonner';
import { failureToast } from '@/components/failure-toast';
import { useErrorText } from '@/components/use-error-text';
import { useFinanceStore } from '@/lib/store';
import { undoShown } from '@/lib/store/undo-offer';
import { UNDO_KEYBOARD_MS, UNDO_MAX_MS, UNDO_MS } from '@/shared/undo';

/** Marks the toast in the page, for `swallowLateTaps`. */
const UNDO_TOAST = 'finch-undo-toast';
/** As long as on iOS (`UndoBannerController.tapGuard`). */
const LATE_TAP_MS = 750;
/** Sonner's own button is 24px high, too small for a thumb in a hurry. */
const BUTTON = { height: 36, paddingInline: 14, fontSize: 13 };

/** Whether the last press came without a pointer: from the keyboard, or from most screen
 *  readers. The browser counts a pointer's clicks and gives the others 0. */
let withoutPointer = false;
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => { withoutPointer = e.detail === 0; }, true);
}

/** The toast lies over the page, so a tap meant for Undo just as it goes would press what
 *  is under it. For a moment nothing there can be pressed, except another toast. */
function swallowLateTaps(): void {
  const spot = document.querySelector(`.${UNDO_TOAST}`)?.getBoundingClientRect();
  if (!spot) return;
  const onClick = (e: MouseEvent) => {
    const there = e.clientX >= spot.left && e.clientX <= spot.right && e.clientY >= spot.top && e.clientY <= spot.bottom;
    if (!there || e.detail === 0 || (e.target instanceof Element && e.target.closest('[data-sonner-toast]'))) return;
    e.preventDefault();
    e.stopPropagation();
  };
  document.addEventListener('click', onClick, true);
  setTimeout(() => document.removeEventListener('click', onClick, true), LATE_TAP_MS);
}

export interface Deleted {
  /** What the toast says. */
  message: string;
  /** How many transactions, as the user counts them. */
  count: number;
  /** From the delete's answer (`SyncResult.undo`). Without it there is nothing to press. */
  undo: string | undefined;
  /** The kind of toast: `toast.success` when left out. */
  say?: (message: string, options?: ExternalToast) => string | number;
}

/**
 * Say that transactions were deleted, with Undo beside it for a few seconds. For after
 * the server did it, since its answer is what can be undone. One offer is on screen at a
 * time, and it goes when something else is changed (lib/store/undo-offer.ts).
 */
export function useUndoToast(): (deleted: Deleted) => void {
  const t = useTranslations('undo');
  const errorText = useErrorText();
  const undoDelete = useFinanceStore((s) => s.undoDelete);

  return useCallback(({ message, count, undo, say = toast.success }) => {
    if (undo === undefined) return void say(message);

    const putBack = async () => {
      const result = await undoDelete(undo);
      if (result.ok) return void toast.success(t('done', { count }));
      failureToast(result.error, t('failed'), {
        // No answer: it may be done. Asking again is safe, and tells.
        description: errorText(result.error, { again: true }),
        duration: UNDO_KEYBOARD_MS,
        ...(result.unknown && { action: { label: t('retry'), onClick: () => void putBack() }, actionButtonStyle: BUTTON }),
      });
    };

    let pressed = false;
    const over = () => { gone(); clearTimeout(limit); };
    const take = () => {
      over();
      swallowLateTaps();
      toast.dismiss(id);
    };
    const gone = undoShown(take);
    const limit = setTimeout(take, UNDO_MAX_MS);
    const id = say(message, {
      className: UNDO_TOAST,
      duration: withoutPointer ? UNDO_KEYBOARD_MS : UNDO_MS,
      onAutoClose: () => { over(); swallowLateTaps(); },
      onDismiss: over,
      action: { label: t('action'), onClick: () => {
        // It can still be pressed while it fades.
        if (pressed) return;
        pressed = true;
        over();
        void putBack();
      } },
      actionButtonStyle: BUTTON,
    });
  }, [t, errorText, undoDelete]);
}
