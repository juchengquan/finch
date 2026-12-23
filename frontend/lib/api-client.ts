// The one way from the screens to the server. The server owns the authoritative
// SQLite file; the store is a mirror hydrated from these calls.
//
// `callApi` takes a request as shared/api describes it. Nothing else in the screens
// fetches (lib/api-routes.test.ts).

import { apiPath, type ApiBody, type ApiForm, type ApiHeader, type ApiJson, type ApiParams, type ApiQuery, type ApiRoute, type ApiSometimes, type Api } from '@/shared/api';
import type { ActionName } from '@/shared/api/actions';
import { API_VERSION, API_VERSION_HEADER, API_VERSION_STATUS } from '@/shared/api/version';
import type { DbInfoResponse } from '@/shared/types/audit';
import type { LedgerNotice } from '@/shared/types/backups';
import type { ProjectedState } from '@/shared/types/state';
import { fromWireError } from '@/shared/i18n-error';
import { BASE_PATH } from '@/shared/base-path';
import { isGatewayError, readLimitMs, retryDelays, useReach } from '@/lib/reach';
import { API_REQUEST_HEADER } from '@/shared/request-header';
import { SKIPPED_LOCKED_HEADER } from '@/shared/locked-skipped';
import { MUTATION_COUNT_HEADER } from '@/shared/mutation-count';
import { MUTATION_ENTRY_ID_HEADER } from '@/shared/mutation-entry-id';
import { mutateBody, type Sending } from '@/lib/mutate-body';
import { isOutdated, useOutdated } from '@/lib/outdated';
import { UNDO_HEADER } from '@/shared/undo';

/** What a request has to say: exactly what is described for it. */
type Request<K extends ApiRoute> =
  & ('params' extends keyof Api[K] ? { params: ApiParams<K> } : unknown)
  & ('body' extends keyof Api[K] ? (undefined extends Api[K]['body'] ? { body?: ApiBody<K> } : { body: ApiBody<K> }) : unknown)
  & ('form' extends keyof Api[K] ? { form: ApiForm<K> } : unknown)
  /** Empty ones are left out. */
  & ('query' extends keyof Api[K] ? { query?: { [Q in ApiQuery<K>]?: string } } : unknown)
  & Pick<RequestInit, 'keepalive' | 'cache'>
  /** A read that isn't tried again: someone waits for what it says now. */
  & { once?: boolean };

/** The answer: its JSON and its headers are the described ones. */
export interface ApiResponse<K extends ApiRoute> extends Omit<Response, 'json' | 'headers'> {
  json(): Promise<ApiJson<K>>;
  headers: { get(name: ApiHeader<K> | ApiSometimes<K>): string | null };
}

interface Sent {
  params?: Record<string, string>;
  query?: Record<string, string | undefined>;
  body?: object;
  form?: Record<string, string | File | undefined>;
  keepalive?: boolean;
  cache?: RequestCache;
  once?: boolean;
}

/** Ask the server. An error is an answer too: look at `ok`, and `responseError` makes it
 *  an Error. Rejects only when no answer came. */
export async function callApi<K extends ApiRoute>(route: K, request: Request<K>): Promise<ApiResponse<K>> {
  const { params = {}, query = {}, body, form, keepalive, cache, once = false } = request as Sent;
  const method = route.slice(0, route.indexOf(' '));
  const path = apiPath(route, params);
  const search = new URLSearchParams(Object.entries(query).filter((q): q is [string, string] => !!q[1])).toString();

  const headers = new Headers({
    // proxy.ts requires it on whatever isn't a GET (backend/api-guard.ts).
    [API_REQUEST_HEADER]: '1',
    [API_VERSION_HEADER]: String(API_VERSION),
  });
  let sent: string | FormData | undefined;
  if (body) {
    headers.set('Content-Type', 'application/json');
    sent = JSON.stringify(body);
  } else if (form) {
    sent = new FormData();
    for (const [part, value] of Object.entries(form)) if (value !== undefined) sent.append(part, value);
  }

  const url = `${BASE_PATH}${path}${search && `?${search}`}`;
  const read = method === 'GET';
  const send = (signal?: AbortSignal) => fetch(url, { method, headers, body: sent, keepalive, cache, signal });
  const res = await reading(read && !(route in FILES) ? () => inTime(send) : () => send(), { read, once });
  if (res.status === API_VERSION_STATUS && isOutdated(await responseError(res.clone(), ''))) useOutdated.setState({ outdated: true });
  return res as ApiResponse<K>;
}

/** Routes that answer with a file. The server makes it before it answers, which can take long
 *  for a backup with every receipt: dropped and asked for again, it would never be done. */
type FileRoute = { [K in ApiRoute]: 'file' extends keyof Api[K] ? K : never }[ApiRoute];
const FILES: Record<FileRoute, true> = {
  'GET /api/attachments/[id]': true,
  'GET /api/export': true,
  'GET /api/export/transactions': true,
  'GET /api/export/report': true,
  'GET /api/backups/[name]': true,
};

/** A read dropped when no answer has begun in time, as a connection that is lost: a
 *  TypeError. Never for a save: the server may be doing it. */
async function inTime(send: (signal: AbortSignal) => Promise<Response>): Promise<Response> {
  const drop = new AbortController();
  const timer = setTimeout(() => drop.abort(), readLimitMs);
  try {
    return await send(drop.signal);
  } catch (err) {
    throw drop.signal.aborted ? new TypeError('No answer in time') : err;
  } finally {
    clearTimeout(timer);
  }
}

/** The answer. While none comes a read is tried again, with growing pauses (lib/reach.ts); a
 *  save never is. Without one after that, this is what the last try gave, and whether the
 *  server can be reached is noted for the bar. */
async function reading(ask: () => Promise<Response>, { read, once }: { read: boolean; once: boolean }): Promise<Response> {
  const { lost, back } = useReach.getState();
  const pauses = read && !once ? retryDelays : [];
  for (let attempt = 0; ; attempt++) {
    // Only what `fetch` or `inTime` throws is looked at here, so a TypeError is "no connection".
    const got = await ask().catch((err: unknown) => ({ err }));
    if (!('err' in got) && !isGatewayError(got.status)) {
      back();
      return got;
    }
    const noAnswer = !('err' in got) || got.err instanceof TypeError;
    if (read && noAnswer) lost();
    if (!noAnswer || attempt >= pauses.length) {
      if ('err' in got) throw got.err;
      return got;
    }
    if (!('err' in got)) await got.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, pauses[attempt]));
  }
}

/** `callApi` for an answer that is only of use when it worked. Throws the server's error. */
export async function ask<K extends ApiRoute>(route: K, request: Request<K>): Promise<ApiResponse<K>> {
  const res = await callApi(route, request);
  if (!res.ok) throw await responseError(res, `${route} ${res.status}`);
  return res;
}

export async function fetchState({ once }: { once?: boolean } = {}): Promise<ProjectedState> {
  // Keeps the server's code: a ledger finch refused (409) carries the message
  // StoreHydration shows.
  return (await ask('GET /api/state', { cache: 'no-store', once })).json();
}

/** The one-time notice after finch recovered a ledger an older finch had opened
 *  (Q12 a, b): the number of problems its check found. Null when there is none. */
export async function fetchLedgerNotice(): Promise<LedgerNotice | null> {
  const res = await callApi('POST /api/ledger-notice', { cache: 'no-store' });
  if (!res.ok) return null;
  return (await res.json()).notice;
}

/** "Upgrade anyway" on a ledger finch is holding (Q12 c). Throws the server's error. */
export async function upgradeAnyway(): Promise<void> {
  await ask('POST /api/upgrade-anyway', {});
}

export async function mutate<A extends ActionName>(action: A, ...sending: Sending<A>): Promise<ProjectedState> {
  return (await mutateWithOutcome(action, ...sending)).state;
}

/** `mutate`, plus how many locked rows the server skipped (legacy) and how many
 *  rows a counting action inserted (`count`, only when the action reports one),
 *  and the entry an add action created (`entryId`), or the token to undo a delete with
 *  (`undo`). */
export async function mutateWithOutcome<A extends ActionName>(
  action: A,
  ...sending: Sending<A>
): Promise<{ state: ProjectedState; skippedLocked: number; count?: number; entryId?: string; undo?: string }> {
  const res = await callApi('POST /api/mutate', { body: mutateBody(action, ...sending), keepalive: sending[1]?.keepalive });
  if (!res.ok) throw await responseError(res, `${res.status}`);
  const skipped = Number(res.headers.get(SKIPPED_LOCKED_HEADER) ?? 0);
  const countRaw = res.headers.get(MUTATION_COUNT_HEADER);
  const count = countRaw == null ? undefined : Number(countRaw);
  return {
    state: await res.json(),
    skippedLocked: Number.isFinite(skipped) && skipped > 0 ? skipped : 0,
    count: count !== undefined && Number.isFinite(count) && count >= 0 ? count : undefined,
    entryId: res.headers.get(MUTATION_ENTRY_ID_HEADER) ?? undefined,
    undo: res.headers.get(UNDO_HEADER) ?? undefined,
  };
}

/** The Error a failed API response carries: `{ error: { message, code?, params? } }`
 *  (backend/api-error.ts), decoded by fromWireError so `toast.error(err.message)`
 *  works and `.code`/`.params` are there for callers that translate. A body
 *  that isn't JSON gives `fallback`. `.status` says it is an answer: an error
 *  without one means the server's never arrived. */
export async function responseError(res: { status: number; json(): Promise<unknown> }, fallback: string): Promise<Error & { status: number }> {
  let error = new Error(fallback);
  try {
    const body = (await res.json()) as { error?: unknown };
    if (body?.error != null) error = fromWireError(body.error);
  } catch {
    // not JSON
  }
  return Object.assign(error, { status: res.status });
}

export async function fetchDbInfo(): Promise<DbInfoResponse> {
  return (await ask('GET /api/db-info', { cache: 'no-store' })).json();
}

/** Upload a receipt attachment (image / PDF) for a transaction. The server
 *  processes the bytes (EXIF strip + JPEG transcode for images; passthrough
 *  for PDFs), writes the file under FINCH_DB_DIR, inserts the pointer row, and
 *  returns the fresh ProjectedState — same shape as `/api/mutate`. `id` is the
 *  receipt's, chosen here: sent again it is found, not attached twice.
 *  RECEIPT_PHOTOS_PLAN §5.1. */
export async function uploadAttachment(
  transactionId: string,
  file: File,
  id: string,
): Promise<ProjectedState> {
  const res = await callApi('POST /api/attachments', { form: { id, transactionId, file } });
  if (!res.ok) throw await responseError(res, `${res.status}`);
  return res.json();
}

/** The address of one receipt, for the browser to open by itself: a thumbnail, the
 *  viewer, its download link. The only one there is; every other file is fetched and then
 *  saved (lib/download.ts). Such a request can't carry a header, so it names no version,
 *  and it doesn't need to: it only reads, and reads go on whatever they name
 *  (shared/api/version.ts). */
export function attachmentUrl(id: string): string {
  return `${BASE_PATH}${apiPath('GET /api/attachments/[id]', { id })}`;
}
