// The Undo offer on this tab's screen, if there is one, so that a change made here takes
// it away. Only a courtesy: the server decides whether a delete can still be undone
// (backend/db/domain/_shared/undo-offer.ts). A change made in another tab or on another
// device shows when Undo is pressed.

import { KEEPS_UNDO } from '@/shared/undo';

let shown: { close: () => void } | null = null;

/** An offer is on screen: `close` takes it off when something else is changed. Takes an
 *  earlier one off now. Call what it returns once the offer is gone. */
export function undoShown(close: () => void): () => void {
  closeUndo();
  const mine = { close };
  shown = mine;
  return () => { if (shown === mine) shown = null; };
}

/** Something was changed: an offer still on screen can't be kept. */
export function closeUndo(): void {
  const was = shown;
  shown = null;
  was?.close();
}

/** An action went through. The app's own run of the scheduled items ends an offer only
 *  when it booked something, which the server knows. */
export function closeUndoAfter(action: string): void {
  if (action !== 'undoDelete' && action !== 'generateDueScheduled' && !KEEPS_UNDO.includes(action)) closeUndo();
}
