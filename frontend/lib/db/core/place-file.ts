// Giving a finished file its final name, never overwriting: a hard link where the drive
// has them, which is one step, and a synced copy where it doesn't (ExFAT, some network
// drives). Only there can a crash in the middle leave part of a file under the name: a
// rename would be one step too, but overwrites.

import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { fsyncPath } from './swap-marker';

/** The errors of a drive with no hard links. ENOTSUP and EOPNOTSUPP are the same
 *  number on some systems and told apart on others, so both are listed. */
const NO_LINKS = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS']);

/** What placing one file does. Replaceable so a test can be the drive. */
export interface PlaceOps {
  link: (from: string, to: string) => Promise<void>;
  copy: (from: string, to: string) => Promise<void>;
  remove: (file: string) => Promise<void>;
  sync: (file: string) => Promise<void>;
}

const realPlace: PlaceOps = {
  link: (from, to) => fs.link(from, to),
  copy: (from, to) => fs.copyFile(from, to, constants.COPYFILE_EXCL),
  remove: (file) => fs.rm(file, { force: true }),
  sync: (file) => fsyncPath(file),
};

/** Give `from` the name `to`, never overwriting (EEXIST when it is taken). A drive
 *  without hard links gets a copy, synced before it is trusted: a half-written backup
 *  is worse than none. A copy that fails leaves nothing behind under the name. */
export async function placeFile(from: string, to: string, ops: PlaceOps = realPlace): Promise<void> {
  try {
    await ops.link(from, to);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (!code || !NO_LINKS.has(code)) throw err;
  }
  try {
    await ops.copy(from, to);
    await ops.sync(to);
  } catch (err) {
    // The name was taken: the copy made nothing, and the file there is not ours to remove.
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') await ops.remove(to).catch(() => {});
    throw err;
  }
}
