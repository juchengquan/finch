// Shared by the /api/mutate route and the browser client, like
// shared/mutation-count.ts: the id of the entry an add action created. The body
// of a mutation response is always the projected state, so the id travels
// beside it in a header rather than changing that shape. The native app's
// engine returns the same id from its add call.

/** Response header on /api/mutate, set only when the action created an entry
 *  (addTransaction). Its value is that entry's id. */
export const MUTATION_ENTRY_ID_HEADER = 'x-finch-entry-id';
