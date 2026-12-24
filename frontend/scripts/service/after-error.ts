// An error that no step has an answer to, such as a full disk, after something was changed. What
// the agents' files say is a good state at every step: it is what a login after a power cut would
// start (install.ts). So that is started, and the message says what runs and how to go on.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { installed } from './agents';
import { singleServes } from './check';
import type { Mac } from './mac';
import { goOn, readNote, Told } from './note';
import { agentFile, CALLED, HALVES, type Places } from './places';
import { bothFail } from './update';

/** What runs after all there is was started. Null when finch is well. */
async function start(mac: Mac, p: Places): Promise<string | null> {
  const there = installed(p);
  if (there.kind === 'none' || there.kind === 'unknown') return "it isn't installed";
  // It would make a new ledger where it finds none.
  if (there.kind === 'single' && !existsSync(join(there.data, 'finch.sqlite3'))) return `there is no ledger in ${there.data}`;
  const refused: string[] = [];
  for (const h of HALVES) if (existsSync(agentFile(p, h)) && !mac.loaded(p.labels[h]) && !(await mac.load(agentFile(p, h)))) refused.push(CALLED[h]);
  if (refused.length > 0) return `launchd doesn't take ${refused.join(' and ')}`;
  if (there.kind === 'single') { const got = await singleServes(mac, there.port); return typeof got === 'string' ? got : null; }
  if (there.missing.length > 0) return `the agent of ${there.missing.map((h) => CALLED[h]).join(' and ')} is missing`;
  const now = await bothFail(mac, p);
  return 'why' in now ? now.why : null;
}

/** `again`: the command that this happened to. */
export async function afterError(mac: Mac, p: Places, err: Error, again: string): Promise<Told> {
  const what = err.message.replace(/\. Nothing was changed$/, '');
  let why: string | null;
  try { why = await start(mac, p); } catch (e) { why = `it can't be told what runs (${(e as Error).message})`; }
  const { unfinished } = readNote(p);
  const { kind } = installed(p);
  if (why === null) return new Told(`${what}. ${kind === 'single' ? 'The finch from before runs' : 'The two programs run'}.${unfinished ? ` But this isn't finished. To go on: ${goOn(unfinished)}` : ''}`);
  return new Told(`${what}. AND FINCH DOESN'T RUN: ${why}. To go on: ${unfinished ? goOn(unfinished) : again}`);
}
