// Automatic backups, from the API routes that carry a user's change.
import { backUpAfterChange } from './core/server';

/** Back up if it is time to, without holding up the answer. Tests of the routes work in
 *  folders that are gone a moment later, so there it does nothing: they call
 *  `backUpAfterChange` itself. */
export function queueBackup(): void {
  if (process.env.NODE_ENV === 'test') return;
  void backUpAfterChange();
}
