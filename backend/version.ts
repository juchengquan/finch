// Which installed version runs, for GET /api/health: an update asks it, to know that the new
// one answers and not the one before. Its name is in version.json at the root of the version's
// folder, written when it was built (frontend/scripts/service/versions.ts). In a checkout there
// is none.

import { readFileSync } from 'node:fs';

let name: string | null = null;

export function setInstalledVersion(file: string): void {
  try {
    const { id } = JSON.parse(readFileSync(file, 'utf8')) as { id?: unknown };
    name = typeof id === 'string' ? id : null;
  } catch {
    name = null;
  }
}

export const installedVersion = (): string | null => name;
