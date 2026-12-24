// Loaded into both installed programs before anything else. launchd writes what a program says
// into its log and never shortens it. So the program looks at its own log when it starts and
// every hour: over 1 MB, a copy goes to <log>.1 and the log is emptied where it is. launchd
// holds the file open to append, so what comes next begins at the front again. Renaming the
// file instead would have the program write on into the old one.
import { copyFileSync, fstatSync, statSync, truncateSync } from 'node:fs';

const LIMIT = 1024 * 1024;
const EVERY = 60 * 60 * 1000;
const file = process.env.FINCH_LOG;

export function keepSmall(log, limit = LIMIT) {
  try {
    const at = statSync(log);
    const mine = fstatSync(1);
    // Only the file this program writes into: started by hand, it may be anything.
    if (at.size <= limit || at.ino !== mine.ino || at.dev !== mine.dev) return false;
    copyFileSync(log, `${log}.1`);
    truncateSync(log, 0);
    return true;
  } catch {
    return false; // a log is never worth stopping for
  }
}

if (file) {
  keepSmall(file);
  setInterval(() => keepSmall(file), EVERY).unref();
}
