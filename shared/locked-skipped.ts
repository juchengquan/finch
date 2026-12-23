// Shared by the /api/mutate route and the browser client, so it lives outside
// both: backend/db/core is server-only (it pulls in node:crypto), and the route
// shouldn't import the client module.

/** Response header on /api/mutate. It used to say how many rows a bulk action
 *  skipped because they were created on iOS and the web couldn't change them
 *  yet; no row is locked now (#953), so it is never set. Kept for wire
 *  compatibility with older clients. */
export const SKIPPED_LOCKED_HEADER = 'x-finch-skipped-locked';
