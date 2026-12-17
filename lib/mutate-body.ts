// The body of a POST /api/mutate request. Its own module so a test can read it
// directly: test files mock '@/lib/api-client' for the whole run.

/** Who asked (design §7.2): the user by default. `ambient` is for what the app
 *  runs on its own, and the server takes it only for those actions
 *  (AMBIENT_CAPABLE); an ambient write isn't counted for the overwrite warning. */
export type MutateOptions = { origin?: 'ambient' };

export function mutateBody(action: string, args: Record<string, unknown> | undefined, opts?: MutateOptions): string {
  return JSON.stringify(opts?.origin ? { action, args, origin: opts.origin } : { action, args });
}
