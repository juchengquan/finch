// frontend/scripts/clear-old-install.ts — run by `bun install` (the root
// package.json's postinstall).
//
// Packages used to be installed in frontend/node_modules; since backend/ and
// shared/ have moved beside frontend/ they are installed in node_modules at the
// repository root. bun leaves the old folder alone, and Node and Next look there
// first, so frontend/ would stay on the old packages through every later upgrade.
// This removes that folder, once: a real `next` in it is the sign, because now
// next is only ever installed at the root. bun may itself nest a package there, and
// has by now, so it installs once more after that.

import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Removes `<repo>/frontend/node_modules` if it is the old layout's. True if it was. */
export function clearOldInstall(repo: string): boolean {
  const modules = join(repo, 'frontend', 'node_modules');
  const isRealFolder = (dir: string) => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
  // A node_modules that is itself a link belongs to another checkout.
  if (!isRealFolder(modules) || !isRealFolder(join(modules, 'next'))) return false;
  // `next` goes last: if this is interrupted, the next install still finds it and goes on.
  for (const name of readdirSync(modules)) if (name !== 'next') rmSync(join(modules, name), { recursive: true });
  rmSync(join(modules, 'next'), { recursive: true });
  rmSync(modules, { recursive: true });
  return true;
}

if (import.meta.main && clearOldInstall(join(import.meta.dir, '..', '..'))) {
  console.log('Removed the old frontend/node_modules: packages are now installed at the repository root.');
  process.exit(spawnSync(process.execPath, ['install', '--frozen-lockfile'], { stdio: 'inherit' }).status ?? 1);
}
