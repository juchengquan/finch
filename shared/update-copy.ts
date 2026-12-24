// The name of a ledger copy that an update of finch made before it changed anything
// (frontend/scripts/service/): `finch-2026-12-25T01-02-03Z.update.kept.finch.bak`. The whole name
// tells it, and nothing less: updates delete the older ones of these and no other backup, and the
// Backups page marks them.

const NAME = /^finch-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ)(?:-(\d+))?\.update\.kept\.finch\.bak$/;

/** When it was made, by its name; `n` tells two of one second apart. Null for any other file. */
export function updateCopy(name: string): { at: string; n: number } | null {
  const m = NAME.exec(name);
  return m && { at: m[1], n: Number(m[2] ?? 1) };
}
