// The API: everything the screens can ask the server, in one place. Its types, and the one
// way a path is made from a described route (`apiPath`).
//
// Both sides take their types from here, so one that doesn't match fails `tsc`:
// - a route returns `Promise<ApiAnswer<'GET /api/state'>>`, reads its request with
//   `bodyOf`, `formOf` and `queryOf`, and answers with `answer` or `fileAnswer`
//   (backend/api-route.ts);
// - the screens ask with `callApi('GET /api/state')` (lib/api-client.ts).
// lib/api-routes.test.ts holds the files under backend/api to the list below.
//
// What every request and answer has, and no entry repeats:
// - The path is under the base path (shared/base-path.ts).
// - A request that isn't a GET carries `x-finch-request: 1` (shared/request-header.ts), or
//   it is a 403.
// - `x-finch-api` is the version of the API, in requests and in answers
//   (shared/api/version.ts). A write that names another version is a 409,
//   `error.apiVersion`, whatever its path.
// - An error is `{ error: WireError }` (shared/i18n-error.ts): a message, and a code with
//   params when it can be translated. 400 refuses what was asked; 403 is a Host that isn't
//   allowed or a write without `x-finch-request` (backend/api-guard.ts); 404 is something that
//   isn't there; 409 is a write from another version, a ledger finch won't open or an import
//   that would lose changes; 413 is a file that is too large, 500 a fault, 503 a busy
//   ledger or a server that is stopping. When the server itself is in trouble the body can be anything, so the screens
//   don't rely on it (`responseError`).
// - A route marked `textErrors` (the receipt, which the browser opens by itself) answers its
//   own errors as plain text: 400, 403 for a path outside the receipts, 404 and 500.

import type { ActionName, Args } from '@/shared/api/actions';
import type { WireError } from '@/shared/i18n-error';
import type { SKIPPED_LOCKED_HEADER } from '@/shared/locked-skipped';
import type { MUTATION_COUNT_HEADER } from '@/shared/mutation-count';
import type { MUTATION_ENTRY_ID_HEADER } from '@/shared/mutation-entry-id';
import type { AccountRow } from '@/shared/types/accounts';
import type { SAVES_HEADER } from '@/shared/saves';
import type { STATE_STAMP_HEADER } from '@/shared/state-stamp';
import type { DbInfoResponse } from '@/shared/types/audit';
import type { HealthResponse } from '@/shared/types/health';
import type { BackupEntry, DbMetadata, ImportResult, LedgerNotice, OutsideCopy } from '@/shared/types/backups';
import type { RateStatus, RefreshAnswer } from '@/shared/types/rates';
import type { ProjectedState } from '@/shared/types/state';
import type { UNDO_HEADER } from '@/shared/undo';

/** One entry of `Api`. All of it is optional; what isn't there, the route doesn't have. */
interface Described {
  /** What stands in the path's brackets. */
  params?: Record<string, string>;
  /** Names of query parameters. Each may be left out. */
  query?: string;
  /** A JSON body. */
  body?: object;
  /** A multipart body, by its parts. */
  form?: object;
  /** The JSON it answers with. */
  answer?: unknown;
  /** Or the content type of the file it answers with. */
  file?: string;
  /** Headers that come with the file. */
  headers?: string;
  /** Headers an answer has only when there is something to say. */
  sometimes?: string;
  /** Errors of its own are plain text: the browser shows them, not finch. */
  textErrors?: true;
}

/** The body of POST /api/mutate: one action with its args (shared/api/actions.ts). */
export type MutateRequest<A extends ActionName = ActionName> = {
  [K in A]: {
    action: K;
    /** Who asked: the user when it is left out. `ambient` is for what the app does on its
     *  own, and only the actions of AMBIENT_CAPABLE (backend/db/mutate.ts) may say so. */
    origin?: 'ambient';
  } & (NeedsArgs<K> extends true ? { args: Args[K] } : { args?: Args[K] });
}[A];

/** Whether an action can't be asked for without args. */
export type NeedsArgs<A extends ActionName> = Record<never, never> extends Args[A] ? false : true;

/** An import or restore that would lose changes is a 409, `error.importOverwrite.*`, until
 *  it is sent again with this. */
interface Overwrite { confirmOverwrite?: boolean }

export interface Api {
  // --- the ledger ---
  /** The whole ledger, as the screens hold it. */
  'GET /api/state': { answer: ProjectedState; sometimes: typeof STATE_STAMP_HEADER | typeof SAVES_HEADER };
  /** Every change. It answers with the whole ledger as it is afterwards. The request may
   *  carry `x-finch-save`, an id by which states say that they include it (shared/saves.ts). */
  'POST /api/mutate': {
    body: MutateRequest;
    answer: ProjectedState;
    sometimes: typeof MUTATION_COUNT_HEADER | typeof MUTATION_ENTRY_ID_HEADER | typeof UNDO_HEADER | typeof SKIPPED_LOCKED_HEADER | typeof STATE_STAMP_HEADER | typeof SAVES_HEADER;
  };
  /** The archived accounts, of one ledger or of all. */
  'GET /api/accounts/archived': { query: 'ledgerId'; answer: AccountRow[] };

  // --- receipts ---
  /** `id` is the receipt's, chosen by the caller: sent again it isn't attached twice. */
  'POST /api/attachments': { form: { id?: string; transactionId: string; file: File }; answer: ProjectedState; sometimes: typeof STATE_STAMP_HEADER | typeof SAVES_HEADER };
  /** The receipt itself, for `<img>`, `<object>` and links (`attachmentUrl`). */
  'GET /api/attachments/[id]': {
    params: { id: string };
    file: string;
    headers: 'Content-Length' | 'Content-Disposition' | 'Cache-Control' | 'X-Content-Type-Options';
    textErrors: true;
  };

  // --- exchange rates ---
  /** Asks nobody outside. */
  'GET /api/rates': { answer: RateStatus };
  /** Fetch rates when it is time to; at once with `force`. */
  'POST /api/rates': { body?: { force?: boolean }; answer: RefreshAnswer; sometimes: typeof STATE_STAMP_HEADER };
  'PUT /api/rates': { body: { auto: boolean }; answer: RateStatus };

  // --- the ledger as a file ---
  /** A `.finch` pack with the receipts (`withAttachments`), or the bare database. */
  'GET /api/export': {
    query: 'withAttachments';
    file: 'application/zip' | 'application/x-sqlite3';
    headers: 'Content-Disposition';
    sometimes: 'Cache-Control';
  };
  'GET /api/export/metadata': { answer: Omit<DbMetadata, 'rowCounts'> & { rowCounts: Record<string, number> } };
  /** `month` is YYYY-MM. */
  'GET /api/export/transactions': {
    query: 'ledger' | 'month';
    file: 'text/csv; charset=utf-8';
    headers: 'Content-Disposition';
  };
  /** The PDF of one ledger, `from` and `to` (YYYY-MM-DD) included. */
  'GET /api/export/report': {
    query: 'ledger' | 'from' | 'to' | 'locale';
    file: 'application/pdf';
    headers: 'Content-Disposition' | 'Cache-Control';
  };
  /** A `.finch` pack or a bare database. The part `confirmOverwrite` is the text `true`. */
  'POST /api/import': { form: { file: File; confirmOverwrite?: 'true' }; answer: ImportResult };

  // --- backups ---
  /** Newest first. `failedAt` is when the last one failed, if that was the last try.
   *  `outsideCopy` is null when no job ever reported one. */
  'GET /api/backups': { answer: { backups: BackupEntry[]; failedAt: string | null; outsideCopy: OutsideCopy | null } };
  /** `force` is "Backup now": without it the settings decide whether it is time. */
  'POST /api/backups': { body?: { force?: boolean }; answer: { path: string; created: boolean } };
  'GET /api/backups/[name]': {
    params: { name: string };
    file: 'application/octet-stream';
    headers: 'Content-Length' | 'Content-Disposition' | 'Cache-Control';
  };
  'DELETE /api/backups/[name]': { params: { name: string }; answer: { ok: true } };
  /** Not for the page: the job that copies the ledger to iCloud Drive says whether it worked. */
  'POST /api/outside-copy': { body: { ok: boolean }; answer: OutsideCopy };
  'POST /api/restore-backup': { body: { name: string } & Overwrite; answer: ImportResult };

  // --- about the ledger ---
  'GET /api/db-info': { answer: DbInfoResponse };
  /** The program, and whether it has the ledger open. What a health check asks. */
  'GET /api/health': { answer: HealthResponse };
  /** What to tell the user once. Taking it clears it, so it isn't a GET. */
  'POST /api/ledger-notice': { answer: { notice: LedgerNotice | null } };
  /** "Upgrade anyway" on a ledger finch holds. */
  'POST /api/upgrade-anyway': { answer: { keptPath: string } };
}

/** The names in `T`, each of whose entries is held to `Described`. */
type NamesOf<T extends { [K in keyof T]: Described }> = keyof T & string;

/** A method and a path, as written above. */
export type ApiRoute = NamesOf<Api>;

type Part<K extends ApiRoute, P extends keyof Described> = P extends keyof Api[K] ? NonNullable<Api[K][P]> : never;

export type ApiParams<K extends ApiRoute> = Part<K, 'params'>;
export type ApiQuery<K extends ApiRoute> = Extract<Part<K, 'query'>, string>;
export type ApiBody<K extends ApiRoute> = Part<K, 'body'>;
export type ApiForm<K extends ApiRoute> = Part<K, 'form'>;
export type ApiJson<K extends ApiRoute> = Part<K, 'answer'>;
export type ApiFile<K extends ApiRoute> = Extract<Part<K, 'file'>, string>;
export type ApiHeader<K extends ApiRoute> = Extract<Part<K, 'headers'>, string>;
export type ApiSometimes<K extends ApiRoute> = Extract<Part<K, 'sometimes'>, string>;
/** Whether the route's errors can be plain text. */
export type ApiErrorKind<K extends ApiRoute> = Api[K] extends { textErrors: true } ? 'json' | 'text' : 'json';

/** The body of every error. */
export interface ApiErrorBody { error: WireError }

/** The path of a described route — what follows the method — with its brackets filled from
 *  `params`. The one place a path is built from a route: `callApi` and `attachmentUrl`.
 *  Throws when a bracket has no param. */
export function apiPath(route: ApiRoute, params: Record<string, string> = {}): string {
  const template = route.slice(route.indexOf(' ') + 1);
  return template.replace(/\[(\w+)\]/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`${route} needs a parameter named ${name}`);
    return encodeURIComponent(value);
  });
}
