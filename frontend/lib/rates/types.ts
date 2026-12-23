// What the server says about automatic exchange rates. Types only: the client imports
// them without pulling in the server's modules.

import type { ExchangeRate } from '@/lib/db/domain/_app/system.types';

/** GET /api/rates. */
export interface RateStatus {
  /** False when FINCH_FETCH_RATES turns every outside call off. */
  allowed: boolean;
  /** The "Auto-update exchange rates" switch. */
  auto: boolean;
  /** When a service last answered, ISO. */
  lastUpdated: string | null;
  /** When none did, if that is the last thing that happened, ISO. */
  lastFailed: string | null;
  /** Currencies whose fetched rates are being held back, as too far from the one in use. */
  held: string[];
}

export type RefreshResult =
  /** Nobody was asked: outside calls or the switch are off, or it isn't time yet. */
  | { kind: 'off' | 'notDue' }
  /** No currency is on, so there is nothing to ask for. */
  | { kind: 'skipped' }
  /** No service gave a usable answer. The stored rates are as they were. */
  | { kind: 'failed' }
  | {
      kind: 'done';
      /** Rates stored, new or changed. */
      written: number;
      /** Rates finch had already. */
      same: number;
      /** Rates held back for one typed by hand for that day. */
      kept: number;
      /** Currencies whose fetched rate was too far from the last one to be believed. The
       *  last one stays in use. */
      held: string[];
      /** Currencies no service had a rate for. */
      missing: string[];
    };

/** POST /api/rates. `rates` is every stored rate, when some were written: nothing else
 *  changed, so the page needs nothing else. */
export interface RefreshAnswer {
  result: RefreshResult;
  status: RateStatus;
  rates?: ExchangeRate[];
}
