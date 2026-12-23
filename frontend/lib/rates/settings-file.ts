// The "Auto-update exchange rates" switch and when rates were last fetched, in a small
// file beside the ledger, `<ledger file>.rates.json`. Server only.
//
// Not in the ledger: iOS keeps them on the device (UserDefaults), and here the server is
// the device, since it is what reaches out. So a switch turned off stays off when a
// backup from another machine is restored, neither app sees the other's, and changing it
// is no change to the ledger.
//
// Read and written in one go (sync), so two requests can't lose each other's change.

import fs from 'node:fs';
import path from 'node:path';
import { dbDir } from '@/lib/db/core/paths';

export interface RateSettings {
  auto: boolean;
  /** ISO, or null. */
  lastUpdated: string | null;
  lastFailed: string | null;
}

const filePath = () => path.join(dbDir(), `${process.env.FINCH_DB_FILE || 'finch.sqlite3'}.rates.json`);

const moment = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);

/** On until someone switches it off. A file that is there but can't be read counts as
 *  off: it may say so. */
export function readRateSettings(): RateSettings {
  const off = { auto: false, lastUpdated: null, lastFailed: null };
  let text: string;
  try {
    text = fs.readFileSync(filePath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...off, auto: true };
    console.error('Could not read the exchange rate settings; not fetching rates', err);
    return off;
  }
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    return { auto: v.auto === true, lastUpdated: moment(v.lastUpdated), lastFailed: moment(v.lastFailed) };
  } catch (err) {
    console.error('The exchange rate settings are damaged; not fetching rates', err);
    return off;
  }
}

export function writeRateSettings(patch: Partial<RateSettings>): RateSettings {
  const next = { ...readRateSettings(), ...patch };
  const file = filePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Under another name first, so a crash can't leave half a file.
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(next)}\n`);
  fs.renameSync(`${file}.tmp`, file);
  return next;
}
