'use client';

import { useEffect, useRef } from 'react';
import type { Leaving } from '@/components/use-leave-guard';

const CONTROL = 'a[href], button, [role="button"], [role="switch"], [role="checkbox"], input, select, textarea, label, summary, tr';

/**
 * What a press on the page does while a form is open beside it (not over it).
 *
 * - With unsaved changes the press is held back and the person asked. Giving the
 *   changes up then does what was pressed: opens the other row, follows the link.
 * - Without any, it does what it always does, and the form closes, unless the press
 *   opened something else in it.
 *
 * Only the page counts (`data-slot="page-shell"`): toasts, menus and dialogs stand
 * outside it. A press that opens a new tab leaves everything as it is.
 */
export function usePagePresses({ active, dirty, leave, reset, closeUnlessReused }: {
  active: boolean;
  dirty: boolean;
  leave: (leaving?: Leaving) => void;
  /** Give the changes up and keep the form open. */
  reset: () => void;
  /** Close, once the press has done its work, if it didn't use the form itself. */
  closeUnlessReused: () => void;
}): void {
  const now = useRef({ dirty, leave, reset, closeUnlessReused });
  useEffect(() => { now.current = { dirty, leave, reset, closeUnlessReused }; });

  useEffect(() => {
    if (!active) return;
    let replaying = false;
    const pressed = (e: MouseEvent): Element | null => {
      if (replaying || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
      const target = e.target instanceof Element ? e.target : null;
      return target?.closest('[data-slot="page-shell"]') && !target.closest('[data-slot="transaction-page"]') ? target : null;
    };
    const hold = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const press = (el: Element | null) => {
      if (!(el instanceof HTMLElement) || !el.isConnected) return;
      replaying = true;
      el.click();
      replaying = false;
    };
    const onClick = (e: MouseEvent) => {
      const target = pressed(e);
      if (!target) return;
      const { dirty, leave, reset, closeUnlessReused } = now.current;
      const link = target.closest('a[href]');
      // A link is followed once the form is closed and Back works for the page again.
      if (link) {
        hold(e);
        leave({ then: () => press(link) });
      } else if (dirty) {
        hold(e);
        const control = target.closest(CONTROL);
        leave(control
          ? { instead: () => { reset(); setTimeout(() => { closeUnlessReused(); press(control); }); } }
          : {});
      } else closeUnlessReused();
    };
    // Menus open on the press, before the click.
    const onPress = (e: MouseEvent) => {
      if (now.current.dirty && pressed(e)) hold(e);
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('pointerdown', onPress, true);
    document.addEventListener('mousedown', onPress, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('pointerdown', onPress, true);
      document.removeEventListener('mousedown', onPress, true);
    };
  }, [active]);
}
