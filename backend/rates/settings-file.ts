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
import { dbDir } from '@/backend/db/core/paths';
import { heldRate, type HeldRates } from './held';
import { logFault } from '@/backend/log';

export interface RateSettings {
  auto: boolean;
  /** ISO, or null. */
  lastUpdated: string | null;
  lastFailed: string | null;
  /** The fetched rates held back as too far from the last ones, by currency. */
  held: HeldRates;
}

const filePath = () => path.join(dbDir(), `${process.env.FINCH_DB_FILE || 'finch.sqlite3'}.rates.json`);

const moment = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);

/** What of `v` is a held rate: a currency's days of it, each one checked. */
function heldRates(v: unknown): HeldRates {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: HeldRates = {};
  for (const [code, days] of Object.entries(v as Record<string, unknown>)) {
    if (!Array.isArray(days)) continue;
    const kept = days.map(heldRate).filter((d) => d !== null);
    if (kept.length > 0) out[code] = kept;
  }
  return out;
}

/** On until someone switches it off. A file that is there but can't be read counts as
 *  off: it may say so. */
export function readRateSettings(): RateSettings {
  const off = { auto: false, lastUpdated: null, lastFailed: null, held: {} };
  let text: string;
  try {
    text = fs.readFileSync(filePath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...off, auto: true };
    logFault('Could not read the exchange rate settings; not fetching rates', err);
    return off;
  }
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    return { auto: v.auto === true, lastUpdated: moment(v.lastUpdated), lastFailed: moment(v.lastFailed), held: heldRates(v.held) };
  } catch (err) {
    logFault('The exchange rate settings are damaged; not fetching rates', err);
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
