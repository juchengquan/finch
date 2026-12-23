// Undo after deleting transactions: what the server and the browser both have to know.
// How it works is in backend/db-architecture.md, "Undo after a delete".

/** Response header on /api/mutate, set when a delete can be undone. Its value is the
 *  token `undoDelete` takes. The rows themselves never leave the server. */
export const UNDO_HEADER = 'x-finch-undo';

/** The offer ends on any other change, except a mark on another row. The native app
 *  exempts the same two (`FinchStore.keepsDeleteUndo`). */
export const KEEPS_UNDO: readonly string[] = ['setReviewed', 'setCleared'];

/** How long Undo is offered. The owner's choice, and the native app's. */
export const UNDO_MS = 8_000;
/** For someone who isn't using a pointer: the button takes longer to reach. */
export const UNDO_KEYBOARD_MS = 20_000;
/** The clock stands still under the pointer and in a hidden tab, but not for longer. */
export const UNDO_MAX_MS = 60_000;
/** How long the server can still undo it: past the longest offer, with some room for a
 *  slow answer and for "Try again". */
export const UNDO_HOLD_MS = 90_000;
