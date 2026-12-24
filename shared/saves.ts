// Which of a page's saves a ledger state includes. A page numbers its saves and sends the
// number along; the server lists the ones it has done with every state, read in the same step
// as the state itself. So a page still waiting for an answer can tell a change that isn't in
// the ledger from one that is, and only its answer is late.
//
// Both headers are optional. Without the second (an older server) nothing is known.

/** On a save: its id, `<page>:<number>`. */
export const SAVE_HEADER = 'x-finch-save';
/** On a state: the saves it includes, `<page>:<numbers>` for each page, such as
 *  `k3x9d0ab:1-14.16,p0q1r2s3:1`; `none` when there are none to name. */
export const SAVES_HEADER = 'x-finch-saves';

/** The numbers from the first to the last, both included. */
export type Run = [first: number, last: number];

export function parseSave(id: string | null | undefined): { page: string; n: number } | null {
  const [, page, n] = /^([a-z0-9]{8}):([1-9]\d{0,8})$/.exec(id ?? '') ?? [];
  return page ? { page, n: Number(n) } : null;
}

export function formatSaves(pages: ReadonlyMap<string, readonly Run[]>): string {
  return [...pages].map(([page, runs]) => `${page}:${runs.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join('.')}`).join(',') || 'none';
}

export function includesSave(list: string, id: string): boolean {
  const save = parseSave(id);
  const runs = save && list.split(',').find((page) => page.startsWith(`${save.page}:`))?.slice(save.page.length + 1);
  return !!runs && runs.split('.').some((run) => {
    const [first, last = first] = run.split('-').map(Number);
    return first <= save.n && save.n <= last;
  });
}
