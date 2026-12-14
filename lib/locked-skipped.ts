// Shared by the /api/mutate route and the browser client, so it lives outside
// both: lib/db/core is server-only (it pulls in node:crypto), and the route
// shouldn't import the client module.

/** Response header on /api/mutate: how many rows created on iOS a bulk action
 *  skipped because the web can't change them yet (lib/db/core/locked-entries.ts).
 *  Absent when none were. */
export const SKIPPED_LOCKED_HEADER = 'x-finch-skipped-locked';
