// Where the installed finch lives on this Mac, and what its two agents are called.
//
//   ~/.local/share/finch/         its code: versions/, node/, the links `backend` and `web`, note.json
//   ~/Library/Application Support/finch   the ledger, its receipts and backups
//   ~/Library/LaunchAgents, ~/Library/Logs/finch
//
// A try (`bun run service:try`) has a home, names and ports of its own. It says so in three
// settings, and nothing real is reachable then: see `placesOf`.
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type Half = 'backend' | 'web';
export const HALVES: readonly Half[] = ['backend', 'web'];
/** How each half is called in what is said. */
export const CALLED: Record<Half, string> = { backend: 'the backend', web: 'the web app' };

export interface Places {
  home: string;
  code: string;
  agents: string;
  logs: string;
  /** The ledger's folder when none is named. */
  data: string;
  labels: Record<Half, string>;
  ports: Record<Half, number>;
}

export const LABEL = 'local.finch';

/** The real places, or those of a try: `FINCH_TRY_HOME`, a folder below the temporary one;
 *  `FINCH_TRY_NAME`, `local.finch-test-<number>`; `FINCH_TRY_PORTS`, "<backend>,<web>", both
 *  above 3090. All three or none, and nothing else will do: a try never touches the real one. */
export function placesOf(home: string, env: Record<string, string | undefined>): Places {
  const { FINCH_TRY_HOME, FINCH_TRY_NAME, FINCH_TRY_PORTS } = env;
  let [label, backend, web] = [LABEL, 3001, 3000];
  if (FINCH_TRY_HOME !== undefined || FINCH_TRY_NAME !== undefined || FINCH_TRY_PORTS !== undefined) {
    const inTemp = (dir: string) => { try { return realpathSync(dir).startsWith(`${realpathSync(tmpdir())}/`); } catch { return false; } };
    const ports = /^(\d{4,5}),(\d{4,5})$/.exec(FINCH_TRY_PORTS ?? '')?.slice(1).map(Number) ?? [];
    if (!FINCH_TRY_HOME || !inTemp(FINCH_TRY_HOME)) throw new Error('a try needs FINCH_TRY_HOME, a folder below the temporary one');
    if (!/^local\.finch-test-\d+$/.test(FINCH_TRY_NAME ?? '')) throw new Error('a try needs FINCH_TRY_NAME, local.finch-test-<number>');
    if (ports.length !== 2 || ports[0] === ports[1] || ports.some((p) => p <= 3090 || p === 8443 || p > 65535)) throw new Error('a try needs FINCH_TRY_PORTS, two ports above 3090');
    [home, label, [backend, web]] = [realpathSync(FINCH_TRY_HOME), FINCH_TRY_NAME!, ports];
  }
  return {
    home,
    code: join(home, '.local/share/finch'),
    agents: join(home, 'Library/LaunchAgents'),
    logs: join(home, 'Library/Logs/finch'),
    data: join(home, 'Library/Application Support/finch'),
    // The web app keeps the name finch had as one program.
    labels: { backend: `${label}-backend`, web: label },
    ports: { backend, web },
  };
}

export const agentFile = (p: Places, half: Half) => join(p.agents, `${p.labels[half]}.plist`);
export const linkOf = (p: Places, half: Half) => join(p.code, half);
export const versionsIn = (p: Places) => join(p.code, 'versions');
