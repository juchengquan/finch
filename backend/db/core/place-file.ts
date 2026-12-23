// Giving a finished file its final name, never overwriting: a hard link where the drive
// has them, which is one step; where it doesn't (ExFAT, some network drives), the name
// is reserved empty and the synced file renamed over it. A crash can then only leave an
// empty reservation, which `listBackups` skips, never part of a file that looks whole.

import fs from 'node:fs/promises';

/** The errors of a drive with no hard links. ENOTSUP and EOPNOTSUPP are the same
 *  number on some systems and told apart on others, so both are listed. */
const NO_LINKS = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS']);

/** What placing one file does. Replaceable so a test can be the drive. */
export interface PlaceOps {
  link: (from: string, to: string) => Promise<void>;
  /** Make an empty file at `to`, failing EEXIST when the name is already taken. */
  reserve: (to: string) => Promise<void>;
  /** Rename `from` over `to`, the empty file this call reserved. */
  rename: (from: string, to: string) => Promise<void>;
  remove: (file: string) => Promise<void>;
}

export const realPlace: PlaceOps = {
  link: (from, to) => fs.link(from, to),
  reserve: async (to) => { await (await fs.open(to, 'wx')).close(); },
  rename: (from, to) => fs.rename(from, to),
  remove: (file) => fs.rm(file, { force: true }),
};

/** Give `from` the name `to`, never overwriting (EEXIST when it is taken). `from` must
 *  be synced already: on a drive without links it is renamed, not copied. On such a
 *  drive the name is reserved empty first, so a half-written file is never under it,
 *  and only a name this call made is removed when renaming fails. */
export async function placeFile(from: string, to: string, ops: PlaceOps = realPlace): Promise<void> {
  try {
    await ops.link(from, to);
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (!code || !NO_LINKS.has(code)) throw err;
  }
  // A reservation that fails made nothing: the name is another file's, so leave it.
  await ops.reserve(to);
  try {
    await ops.rename(from, to);
  } catch (err) {
    await ops.remove(to).catch(() => {});
    // The name was free: passed on as EEXIST, the caller would try one name after another.
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`can't rename over ${to}`, { cause: err });
    throw err;
  }
}
