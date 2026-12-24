// The body of a POST /api/mutate request. Its own module so a test can read it
// directly while stubbing fetch at the network boundary.

import type { MutateRequest, NeedsArgs } from '@/shared/api';
import type { ActionName, Args } from '@/shared/api/actions';

export type MutateOptions = {
  /** Who asked (design §7.2): the user by default. `ambient` is for what the app
   *  runs on its own, and the server takes it only for those actions
   *  (AMBIENT_CAPABLE); an ambient write isn't counted for the overwrite warning. */
  origin?: MutateRequest['origin'];
  /** The browser finishes the request also when the page goes away meanwhile. For small
   *  writes only: it refuses more than 64 KB. */
  keepalive?: boolean;
  /** The save's id, by which a state says that it includes it (shared/saves.ts). */
  save?: string;
};

/** What follows an action's name in `mutate`, `syncMutation` and `trySync`: its args, which
 *  only an action that needs none can leave out, and the options. */
export type Sending<A extends ActionName> = NeedsArgs<A> extends true
  ? [args: Args[A], opts?: MutateOptions]
  : [args?: Args[A], opts?: MutateOptions];

export function mutateBody<A extends ActionName>(action: A, ...[args, opts]: Sending<A>): MutateRequest {
  return { action, args, ...(opts?.origin && { origin: opts.origin }) } as MutateRequest;
}
