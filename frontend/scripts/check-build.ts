// Looks for the server in the web app's build (.next): a database driver, or code of
// backend/. The web app is screens only (#1071); anything of the server that gets in would
// open the ledger a second time, or send its code to the browser. `bun run check:build` builds
// with the maps this needs and then runs it, as CI does.
//
// It reads what the build itself says: the source maps name every file a bundle was made of,
// the traces (*.nft.json) every file it reads when it runs, and the bundles name the packages
// left out of them.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const DRIVER = /better-sqlite3|bun:sqlite|node:sqlite/;

interface SourceMap {
  sources?: string[];
  sections?: { map: SourceMap }[];
}
const sourcesOf = (map: SourceMap): string[] => [...(map.sources ?? []), ...(map.sections ?? []).flatMap((s) => sourcesOf(s.map))];

/** What of the server is in the build of `root`'s web app, a line each. Throws when it can't
 *  tell: no build, or one whose maps or traces are missing or name files in a way it can't read. */
export function serverIn(root: string): string[] {
  const next = path.join(root, 'frontend/.next');
  if (!existsSync(path.join(next, 'BUILD_ID'))) throw new Error(`there is no build in ${next}`);
  const found = new Set<string>();
  /** How many of each named a file of the web app, as every kind must. */
  const read = { server: 0, browser: 0, traces: 0 };
  // Not what is served: `dev` and `cache` are other builds' leftovers, `build` is what made this one.
  const names = (readdirSync(next, { recursive: true }) as string[]).filter((f) => !/^(cache|dev|build|types|diagnostics)\//.test(f));
  for (const name of names) {
    if (!/\.(js|mjs|map|nft\.json)$/.test(name)) continue;
    const text = readFileSync(path.join(next, name), 'utf8');
    const driver = DRIVER.exec(text);
    if (driver) found.add(`${name}: ${driver[0]}`);
    const kind = name.endsWith('.nft.json') ? 'traces' : !name.endsWith('.map') ? null : name.startsWith('static/') ? 'browser' : 'server';
    if (!kind) continue;
    const files = kind === 'traces' ? (JSON.parse(text) as { files: string[] }).files : sourcesOf(JSON.parse(text));
    let own = false;
    for (const file of files) {
      // From where the map is, or from the repository: Next.js writes both.
      const inRepository = /^(?:turbopack:\/\/\/)?\[project\]\/(.*)/.exec(file);
      const full = inRepository ? path.join(root, decodeURI(inRepository[1])) : /^\.\.?\//.test(file) ? path.resolve(next, path.dirname(name), decodeURI(file)) : null;
      const at = full && path.relative(root, full);
      if (at?.startsWith('backend/')) found.add(`${name}: ${at}`);
      if (at?.startsWith('frontend/')) own = true;
    }
    if (own) read[kind]++;
  }
  if (Object.values(read).includes(0)) throw new Error(`can't tell what is in ${next}: files of the web app named by ${read.server} maps of its server, ${read.browser} of the browser's and ${read.traces} traces. Build it with bun run check:build`);
  return [...found].sort();
}

if (import.meta.main) {
  const found = serverIn(path.join(import.meta.dir, '../..'));
  if (found.length > 0) {
    console.error(`check-build: the web app's build has the server in it:\n${found.slice(0, 20).map((f) => `  ${f}`).join('\n')}${found.length > 20 ? `\n  and ${found.length - 20} more` : ''}`);
    process.exit(1);
  }
  console.log("check-build: no database driver and nothing of backend/ in the web app's build");
}
