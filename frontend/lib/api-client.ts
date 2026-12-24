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
import { SAVE_HEADER, SAVES_HEADER } from '@/shared/saves';
import { STATE_STAMP_HEADER } from '@/shared/state-stamp';
import { readLimitMs, retryDelays, saveQuietMs, useReach } from '@/lib/reach';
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
  & { once?: boolean }
  /** Of a read: whether to try it again still, asked before each try. */
  & { wanted?: () => boolean }
  /** Of a save: its id (shared/saves.ts). */
  & { save?: string };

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
  wanted?: () => boolean;
  save?: string;
}

/** Ask the server. An error is an answer too: look at `ok`, and `responseError` makes it
 *  an Error. Rejects only when no answer of finch's own came. */
export async function callApi<K extends ApiRoute>(route: K, request: Request<K>): Promise<ApiResponse<K>> {
  const { params = {}, query = {}, body, form, keepalive, cache, once = false, wanted, save } = request as Sent;
  const method = route.slice(0, route.indexOf(' '));
  const path = apiPath(route, params);
  const search = new URLSearchParams(Object.entries(query).filter((q): q is [string, string] => !!q[1])).toString();

  const headers = new Headers({
    // The backend requires it on whatever isn't a GET (backend/api-guard.ts).
    [API_REQUEST_HEADER]: '1',
    [API_VERSION_HEADER]: String(API_VERSION),
  });
  if (save) headers.set(SAVE_HEADER, save);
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
  const send = async (signal?: AbortSignal) => {
    const res = await fetch(url, { method, headers, body: sent, keepalive, cache, signal });
    if (res.headers.has(API_VERSION_HEADER)) return res;
    // Every answer of the backend names its version (backend/server/router.ts). This one is of
    // something in front of it, such as Tailscale Serve with no backend behind it, or the web
    // app when the way to the backend is missing: finch itself said nothing.
    void res.body?.cancel().catch(() => {});
    throw new TypeError(`An answer that isn't finch's (${res.status})`);
  };
  const file = route in FILES;
  // Every read of a page has the limit, and its body is read here so a stall halfway is one
  // too. A save never (the server may be doing it), and a file streams to its caller, which
  // holds it as it needs: one that breaks off fails there.
  const ask = file ? () => counted(send()) : () => whole(send, read ? readLimitMs : undefined);
  // A file can take as long as it likes, so it tells nothing about the server; nor does a read
  // in one of its pauses.
  const res = await reading(file ? ask : () => noted(ask(), read ? reads : saves), { read, once, wanted });
  if (res.status === API_VERSION_STATUS && isOutdated(await responseError(res.clone(), ''))) useOutdated.setState({ outdated: true });
  return res as ApiResponse<K>;
}

/** When each request that is out now was sent. */
const reads = new Set<{ at: number }>();
const saves = new Set<{ at: number }>();
/** Files the server hasn't begun to answer with. */
const files = new Set<object>();
/** Whether a change is on its way (a save, an import, a restore, an upgrade), or a file is
 *  being made. The server does one thing at a time with the ledger, an export of it too: a
 *  read sent now waits for that. It is done with the ledger before the first byte of a file. */
export const workOnItsWay = (): boolean => saves.size > 0 || files.size > 0;
let nextLook: ReturnType<typeof setTimeout> | undefined;
let lookedAt = 0;
/** How many answers have come, to anything. */
let answers = 0;

/** Goes up when a test ends: what an earlier one asked is not tried again. */
let era = 0;

/** Test-only: forget what was left unanswered. */
export function _forgetRequestsForTests(): void {
  era += 1;
  reads.clear();
  saves.clear();
  files.clear();
  clearTimeout(nextLook);
  nextLook = undefined;
  lookedAt = 0;
}

async function counted(answer: Promise<Response>): Promise<Response> {
  const file = {};
  files.add(file);
  try {
    return await answer;
  } finally {
    files.delete(file);
  }
}

async function noted<T>(answer: Promise<T>, among: Set<{ at: number }>): Promise<T> {
  const request = { at: Date.now() };
  among.add(request);
  if (among === saves) lookBeside();
  try {
    return await answer;
  } finally {
    among.delete(request);
    if (saves.size === 0) {
      clearTimeout(nextLook);
      nextLook = undefined;
    }
  }
}

/** A save is waited for without an end, so by itself it never tells that the server is gone.
 *  While one has had no answer for a while, a read beside it does, one at a time and as often as
 *  that while. It asks for `/api/health`: that doesn't wait for a save the server is still busy
 *  with, and holds nothing of the ledger to put on screen. */
function lookBeside(): void {
  if (nextLook !== undefined || saves.size === 0) return;
  const oldest = Math.min(...[...saves].map(({ at }) => at));
  nextLook = setTimeout(() => {
    nextLook = undefined;
    if ([...saves].some(({ at }) => Date.now() - at >= saveQuietMs)) {
      lookedAt = Date.now();
      // Another read on its way finds out just the same: the one before this, too.
      if (reads.size === 0) void callApi('GET /api/health', { cache: 'no-store', once: true }).catch(() => {});
    }
    lookBeside();
  }, Math.max(0, Math.max(oldest, lookedAt) + saveQuietMs - Date.now()));
}

/** Routes that answer with a file: no limit (owner decision, 2026-12-23). The server makes it
 *  before it answers, which can take long for a backup with every receipt: dropped and asked
 *  for again, it would never be done. */
type FileRoute = { [K in ApiRoute]: 'file' extends keyof Api[K] ? K : never }[ApiRoute];
const FILES: Record<FileRoute, true> = {
  'GET /api/attachments/[id]': true,
  'GET /api/export': true,
  'GET /api/export/transactions': true,
  'GET /api/export/report': true,
  'GET /api/backups/[name]': true,
};

/** An answer with all of its body: one that only begins is none. With `quietMs` it is dropped
 *  once nothing has arrived for so long, before it begins or halfway; data arriving starts
 *  that anew, so a slow answer is never cut off. No answer is a TypeError, as fetch has it. */
async function whole(send: (signal?: AbortSignal) => Promise<Response>, quietMs?: number): Promise<Response> {
  const drop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let quiet!: (err: Error) => void;
  const silence = new Promise<never>((_, reject) => { quiet = reject; });
  silence.catch(() => {}); // looked at only while something is waited for
  const heard = () => {
    clearTimeout(timer);
    if (quietMs !== undefined) timer = setTimeout(() => { quiet(new TypeError('No answer in time')); drop.abort(); }, quietMs);
  };
  heard();
  try {
    const res = await Promise.race([send(quietMs === undefined ? undefined : drop.signal), silence]);
    if (!res.body) return res;
    const body = res.body.getReader();
    const parts: Uint8Array<ArrayBuffer>[] = [];
    try {
      for (;;) {
        heard();
        const { done, value } = await Promise.race([body.read(), silence]);
        if (done) break;
        parts.push(value);
      }
    } catch (cause) {
      throw new TypeError('The answer broke off', { cause });
    }
    return new Response(new Blob(parts), { status: res.status, statusText: res.statusText, headers: res.headers });
  } finally {
    clearTimeout(timer);
  }
}

/** The answer. While none comes a read is tried again, with growing pauses (lib/reach.ts); a
 *  save never is. Without one after that, or once it isn't `wanted` any more, it throws what the
 *  last try did. Whether the server can be reached is noted for the bar. */
async function reading(ask: () => Promise<Response>, { read, once, wanted = () => true }: { read: boolean; once: boolean; wanted?: () => boolean }): Promise<Response> {
  const { lost, back } = useReach.getState();
  const pauses = read && !once ? retryDelays : [];
  const mine = era;
  for (let attempt = 0; ; attempt++) {
    const before = answers;
    // Only what `send` and `whole` throw is looked at here, so a TypeError is "no answer".
    const got = await ask().catch((err: unknown) => ({ err }));
    if (mine !== era) throw new Error('asked by a test that is over');
    if (!('err' in got)) {
      answers += 1;
      back();
      return got;
    }
    const noAnswer = got.err instanceof TypeError;
    // One made only once has no next try to take the bar away: it says nothing when the server
    // has answered something else meanwhile.
    if (read && noAnswer && !(once && answers > before)) lost();
    if (!noAnswer || attempt >= pauses.length) throw got.err;
    await new Promise((resolve) => setTimeout(resolve, pauses[attempt]));
    if (mine !== era) throw new Error('asked by a test that is over');
    if (!wanted()) throw got.err;
  }
}

/** `callApi` for an answer that is only of use when it worked. Throws the server's error. */
export async function ask<K extends ApiRoute>(route: K, request: Request<K>): Promise<ApiResponse<K>> {
  const res = await callApi(route, request);
  if (!res.ok) throw await responseError(res, `${route} ${res.status}`);
  return res;
}

export async function fetchState({ once }: { once?: boolean } = {}): Promise<ProjectedState> {
  return (await fetchStateStamped({ once })).state;
}

/** Where a state stands: the stamp of the server step that read it (shared/state-stamp.ts), and
 *  the saves it includes (shared/saves.ts). An older server says neither. */
const placeOf = (res: { headers: { get(name: typeof STATE_STAMP_HEADER | typeof SAVES_HEADER): string | null } }) =>
  ({ stamp: res.headers.get(STATE_STAMP_HEADER) ?? undefined, saves: res.headers.get(SAVES_HEADER) ?? undefined });

/** The state, and where it stands (`placeOf`). Throws with the server's code: a ledger finch refused (409) carries
 *  the message StoreHydration shows. */
export async function fetchStateStamped({ once, wanted }: { once?: boolean; wanted?: () => boolean } = {}): Promise<{ state: ProjectedState; stamp?: string; saves?: string }> {
  const res = await ask('GET /api/state', { cache: 'no-store', once, wanted });
  return { state: await res.json(), ...placeOf(res) };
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
): Promise<{ state: ProjectedState; stamp?: string; saves?: string; skippedLocked: number; count?: number; entryId?: string; undo?: string }> {
  const res = await callApi('POST /api/mutate', { body: mutateBody(action, ...sending), keepalive: sending[1]?.keepalive, save: sending[1]?.save });
  if (!res.ok) throw await responseError(res, `${res.status}`);
  const skipped = Number(res.headers.get(SKIPPED_LOCKED_HEADER) ?? 0);
  const countRaw = res.headers.get(MUTATION_COUNT_HEADER);
  const count = countRaw == null ? undefined : Number(countRaw);
  return {
    state: await res.json(),
    ...placeOf(res),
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

export async function fetchDbInfo({ wanted }: { wanted?: () => boolean } = {}): Promise<DbInfoResponse> {
  return (await ask('GET /api/db-info', { cache: 'no-store', wanted })).json();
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
): Promise<{ state: ProjectedState; stamp?: string; saves?: string }> {
  const res = await callApi('POST /api/attachments', { form: { id, transactionId, file } });
  if (!res.ok) throw await responseError(res, `${res.status}`);
  return { state: await res.json(), ...placeOf(res) };
}

/** The address of one receipt, for the browser to open by itself: a thumbnail, the
 *  viewer, its download link. The only one there is; every other file is fetched and then
 *  saved (lib/download.ts). Such a request can't carry a header, so it names no version,
 *  and it doesn't need to: it only reads, and reads go on whatever they name
 *  (shared/api/version.ts). */
export function attachmentUrl(id: string): string {
  return `${BASE_PATH}${apiPath('GET /api/attachments/[id]', { id })}`;
}
