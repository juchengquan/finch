// Shared by the /api/mutate route and the browser client, like
// shared/locked-skipped.ts: how many a counting action did something to:
// the rows a copy inserted, the picked transactions a bulk action changed.
// The body of a mutation response is always the projected state, so the count
// travels beside it in a header rather than changing that shape.

/** Response header on /api/mutate, set only when the action returned a count
 *  (the copies and the bulk actions). Its value is a non-negative integer. */
export const MUTATION_COUNT_HEADER = 'x-finch-count';
