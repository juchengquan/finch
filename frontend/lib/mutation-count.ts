// Shared by the /api/mutate route and the browser client, like
// lib/locked-skipped.ts: how many rows a counting action (a copy) inserted.
// The body of a mutation response is always the projected state, so the count
// travels beside it in a header rather than changing that shape.

/** Response header on /api/mutate, set only when the action returned a count
 *  (the copy actions). Its value is a non-negative integer. */
export const MUTATION_COUNT_HEADER = 'x-finch-count';
