// GET /api/health: what the backend program is, and whether it has the ledger open.
// No ledger data: not a row, not a name, not the file's path.

export interface HealthResponse {
  app: 'finch';
  /** The version of the program (backend/package.json). */
  version: string;
  /** The name of the installed version that runs; absent in a checkout. */
  build?: string;
  /** The API's version (shared/api/version.ts). */
  apiVersion: number;
  /** The ledger, as the program has it: open; not opened yet; busy, with why; or refused, with why. */
  ledger:
    | { state: 'open' }
    | { state: 'notOpen' }
    | { state: 'busy'; code: string; message: string }
    | { state: 'refused'; code: string; message: string };
}
