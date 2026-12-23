// The body of a POST /api/mutate request. Its own module so a test can read it
// directly while stubbing fetch at the network boundary.

/** Who asked (design §7.2): the user by default. `ambient` is for what the app
 *  runs on its own, and the server takes it only for those actions
 *  (AMBIENT_CAPABLE); an ambient write isn't counted for the overwrite warning. */
export type MutateOptions = {
  origin?: 'ambient';
  /** The browser finishes the request also when the page goes away meanwhile. For small
   *  writes only: it refuses more than 64 KB. */
  keepalive?: boolean;
};

export function mutateBody(action: string, args: Record<string, unknown> | undefined, opts?: MutateOptions): string {
  return JSON.stringify(opts?.origin ? { action, args, origin: opts.origin } : { action, args });
}
