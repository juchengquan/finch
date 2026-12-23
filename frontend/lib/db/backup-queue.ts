// Automatic backups, from the API routes that carry a user's change.
import { backUpAfterChange, backUpIfBehind } from './core/server';

/** Back up if it is time to, without holding up the answer. `opening` is what finch does by
 *  itself when it is opened: that is only worth a backup when something isn't in one yet.
 *  Tests of the routes work in folders that are gone a moment later, so there it does
 *  nothing: they call the two functions themselves. */
export function queueBackup({ opening = false }: { opening?: boolean } = {}): void {
  if (process.env.NODE_ENV === 'test') return;
  void (opening ? backUpIfBehind() : backUpAfterChange());
}
