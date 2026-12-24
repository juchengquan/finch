// The order of the ledger states the server sends. Every answer with a state (or a slice of
// one) carries a stamp: the number of the server step that read the ledger, inside the one
// step at a time it handles ledger work in (backend/db/core/server.ts), and which server
// process made it, since the numbers start again with a new one. The screens show a state
// only when its stamp is not older than the one on screen, whatever order answers arrive in.

export const STATE_STAMP_HEADER = 'x-finch-state';

export interface StateStamp {
  /** The server process that made it. */
  instance: string;
  /** Grows by one with each state that server sends. */
  seq: number;
}

export function formatStateStamp(stamp: StateStamp): string {
  return `${stamp.instance}:${stamp.seq}`;
}

/** Null when absent or not a stamp (an older server sends none). */
export function parseStateStamp(value: string | null | undefined): StateStamp | null {
  if (!value) return null;
  const at = value.lastIndexOf(':');
  if (at <= 0) return null;
  const seq = Number(value.slice(at + 1));
  if (!Number.isSafeInteger(seq) || seq < 0) return null;
  return { instance: value.slice(0, at), seq };
}
