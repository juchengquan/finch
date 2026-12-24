// What a fault leaves in the log. The log is a plain file that is kept for long, and must
// hold no amounts and no names (#1072), while the message of an error often does: a refusal
// names the budget, a damaged JSON is quoted, an audit gives its figures. So never the message:
// the kind of error, its code, and the places in the code it came from. SQLite's own words
// about a constraint stay, as they name columns and not values.
//
// ESLint refuses `console` in backend/ outside of this file and server/main.ts.

/** A word of a fixed set, such as a class or a code. Anything else could be text of the user's. */
const word = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z][\w.]{0,60}$/.test(v) ? v : null);

/** "UNIQUE constraint failed: tags.ledger_id, tags.name". */
const CONSTRAINT = /^(UNIQUE|NOT NULL|CHECK|FOREIGN KEY) constraint failed(: [\w.]+(, [\w.]+)*)?$/;
const SHOWN_PLACES = 8;

function describe(err: unknown): string {
  if (!(err instanceof Error)) return `threw ${err === null ? 'null' : typeof err}`;
  const { code, syscall } = err as { code?: unknown; syscall?: unknown };
  const what = [word(err.name) ?? 'Error', word(code), word(syscall)].filter(Boolean).join(' ');
  return CONSTRAINT.test(err.message) ? `${what}: ${err.message}` : what;
}

/** Only the lines that name a place. The message comes before them, and can have lines that
 *  look like one: it is cut off first. */
function places(err: unknown): string[] {
  if (!(err instanceof Error) || typeof err.stack !== 'string') return [];
  const from = err.message ? err.stack.lastIndexOf(err.message) : -1;
  return (from < 0 ? err.stack : err.stack.slice(from + err.message.length))
    .split('\n').filter((line) => /^\s+at .+:\d+\)?$/.test(line)).slice(0, SHOWN_PLACES);
}

/** Something went wrong on finch's side, or was refused. `where` is a text of ours. */
export function logFault(where: string, err: unknown): void {
  const lines = [`${where}: ${describe(err)}`, ...places(err)];
  const seen = new Set<unknown>([err]);
  for (let cause = (err as { cause?: unknown } | null)?.cause; cause !== undefined && !seen.has(cause); cause = (cause as { cause?: unknown } | null)?.cause) {
    seen.add(cause);
    lines.push(`  because of ${describe(cause)}`, ...places(cause));
  }
  console.error(lines.join('\n'));
}

/** Something worth knowing that is no fault. `text` is ours: no name, no amount. */
export const logNote = (text: string): void => console.warn(text);
