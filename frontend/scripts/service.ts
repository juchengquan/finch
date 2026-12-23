// `bun run service:install` and `service:uninstall`: finch as a launchd agent (local.finch),
// started at login and restarted if it exits.
//
//   bun run service:install [--data <folder>] [--port <port>]
//
// It runs the build of the checkout it is installed from, on the ledger in --data (this
// checkout's .data unless given). Installing again from another checkout moves finch there: so an
// update is built in a folder of its own while the old one runs, and installing from the old
// folder is the way back. A version that doesn't answer is taken back at once. The ledger never
// moves.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const LABEL = 'local.finch';
const TREE = resolve(import.meta.dir, '..');

export interface Service { tree: string; data: string; port: number; home: string }

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export const plistPath = (home: string) => join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);

export function renderPlist({ tree, data, port, home }: Service): string {
  const values: Record<string, string> = { TREE: tree, DATA: data, PORT: String(port), HOME: home };
  // In one pass, so that a folder called __HOME__ stays what it is.
  return readFileSync(join(import.meta.dir, 'local.finch.plist'), 'utf8').replace(/__([A-Z]+)__/g, (_, key: string) => xml(values[key]));
}

export function parseArgs(args: string[], tree: string): { data: string; port: number } {
  const out = { data: join(tree, '.data'), port: 3000 };
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (args[i] === '--data' && value) out.data = resolve(value);
    else if (args[i] === '--port' && /^[1-9]\d{1,4}$/.test(value ?? '') && Number(value) < 65536) out.port = Number(value);
    else throw new Error(`service: can't read "${[args[i], value].join(' ').trim()}"`);
  }
  return out;
}

/** The port an installed agent answers on. */
export const portOf = (plist: string): number | null => Number(/<string>-p<\/string>\s*<string>(\d+)</.exec(plist)?.[1]) || null;

/** Why it can't be installed, or null. A port someone else holds would have launchd start finch
 *  again and again; a mistyped folder would give the owner an empty ledger. */
export function refusal(s: Service, now: { ownPort: number | null; portTaken: boolean; dataGiven: boolean }): string | null {
  if (!existsSync(join(s.tree, '.next', 'BUILD_ID'))) return `${s.tree} has no build: run bun run build there first`;
  if (now.dataGiven && !existsSync(s.data)) return `${s.data} doesn't exist`;
  if (now.portTaken && now.ownPort !== s.port) return `something else answers on port ${s.port}: stop it first`;
  return null;
}

function run(...argv: string[]): boolean {
  return Bun.spawnSync(argv, { stdout: 'ignore', stderr: 'ignore' }).exitCode === 0;
}

async function until(what: () => boolean | Promise<boolean>, seconds: number): Promise<boolean> {
  for (let i = 0; i < seconds * 4; i++) {
    if (await what()) return true;
    await Bun.sleep(250);
  }
  return false;
}

async function main(action: string | undefined, args: string[]): Promise<void> {
  const target = `gui/${process.getuid!()}/${LABEL}`;
  const loaded = () => run('launchctl', 'print', target);
  const home = homedir();
  const stop = async () => {
    if (!loaded()) return;
    run('launchctl', 'bootout', target);
    // It goes on in the background: loading it again too soon fails.
    if (!(await until(() => !loaded(), 40))) throw new Error(`service: ${LABEL} doesn't stop`);
  };

  if (action === 'uninstall') {
    await stop();
    rmSync(plistPath(home), { force: true });
    console.log(`removed ${LABEL}. The ledger and the logs stay.`);
    return;
  }
  if (action !== 'install') throw new Error('usage: bun run service:install [--data <folder>] [--port <port>] | service:uninstall');

  const service: Service = { tree: TREE, home, ...parseArgs(args, TREE) };
  const before = loaded() && existsSync(plistPath(home)) ? readFileSync(plistPath(home), 'utf8') : null;
  const url = `http://127.0.0.1:${service.port}`;
  const portTaken = await fetch(url).then(() => true, () => false);
  const why = refusal(service, { ownPort: before === null ? null : portOf(before), portTaken, dataGiven: args.includes('--data') });
  if (why) throw new Error(`service: not installed: ${why}`);

  mkdirSync(join(home, 'Library', 'Logs', 'finch'), { recursive: true });
  mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
  const start = async (plist: string) => {
    await stop();
    writeFileSync(plistPath(home), plist);
    const at = `http://127.0.0.1:${portOf(plist)}/api/db-info`;
    return run('launchctl', 'bootstrap', `gui/${process.getuid!()}`, plistPath(home))
      && until(() => fetch(at).then((r) => r.ok, () => false), 30);
  };
  if (!(await start(renderPlist(service)))) {
    const log = 'See ~/Library/Logs/finch/finch.log';
    if (!before) throw new Error(`service: installed, but finch doesn't answer. ${log}`);
    const back = await start(before);
    throw new Error(`service: finch didn't answer from ${service.tree}. ${back ? 'The version before runs again' : 'THE VERSION BEFORE DOESN\'T ANSWER EITHER'}. ${log}`);
  }
  console.log(`${LABEL} runs ${service.tree} on port ${service.port}, with the ledger in ${service.data}`);
}

if (import.meta.main) {
  await main(process.argv[2], process.argv.slice(3)).catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
}
