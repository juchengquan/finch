// Thin client for the server database API. The server owns the authoritative
// SQLite file; the store is a mirror hydrated from these calls.

import type { ProjectedState } from '@/shared/types/state';
import { fromWireError } from '@/shared/i18n-error';
import type { DbInfoResponse } from '@/shared/types/audit';
import { BASE_PATH } from '@/shared/base-path';
import { API_REQUEST_HEADER } from '@/shared/request-header';
import { SKIPPED_LOCKED_HEADER } from '@/shared/locked-skipped';
import { MUTATION_COUNT_HEADER } from '@/shared/mutation-count';
import { MUTATION_ENTRY_ID_HEADER } from '@/shared/mutation-entry-id';
import { mutateBody, type MutateOptions } from '@/lib/mutate-body';
import { UNDO_HEADER } from '@/shared/undo';

function api(path: string) {
  return `${BASE_PATH}/api/${path}`;
}

/** fetch() for `/api/<path>`: adds the base path and the header proxy.ts
 *  requires on state-changing requests (lib/api-guard.ts). Every client call
 *  to the API goes through here. */
export function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set(API_REQUEST_HEADER, '1');
  return fetch(api(path), { ...init, headers });
}

export async function fetchState(): Promise<ProjectedState> {
  const res = await apiFetch('state', { cache: 'no-store' });
  // Keeps the server's code: a ledger finch refused (409) carries the message
  // StoreHydration shows.
  if (!res.ok) throw await responseError(res, `GET /api/state ${res.status}`);
  return (await res.json()) as ProjectedState;
}

/** The one-time notice after finch recovered a ledger an older finch had opened
 *  (Q12 a, b): the number of problems its check found. Null when there is none. */
export async function fetchLedgerNotice(): Promise<{ problems: number } | null> {
  const res = await apiFetch('ledger-notice', { method: 'POST', cache: 'no-store' });
  if (!res.ok) return null;
  return ((await res.json()) as { notice: { problems: number } | null }).notice;
}

/** "Upgrade anyway" on a ledger finch is holding (Q12 c). Throws the server's error. */
export async function upgradeAnyway(): Promise<void> {
  const res = await apiFetch('upgrade-anyway', { method: 'POST' });
  if (!res.ok) throw await responseError(res, `POST /api/upgrade-anyway ${res.status}`);
}

export async function mutate(action: string, args?: Record<string, unknown>, opts?: MutateOptions): Promise<ProjectedState> {
  return (await mutateWithOutcome(action, args, opts)).state;
}

/** `mutate`, plus how many locked rows the server skipped (legacy) and how many
 *  rows a counting action inserted (`count`, only when the action reports one),
 *  and the entry an add action created (`entryId`), or the token to undo a delete with
 *  (`undo`). */
export async function mutateWithOutcome(
  action: string,
  args?: Record<string, unknown>,
  opts?: MutateOptions,
): Promise<{ state: ProjectedState; skippedLocked: number; count?: number; entryId?: string; undo?: string }> {
  const res = await apiFetch('mutate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: mutateBody(action, args, opts),
    keepalive: opts?.keepalive,
  });
  if (!res.ok) throw await responseError(res, `${res.status}`);
  const skipped = Number(res.headers.get(SKIPPED_LOCKED_HEADER) ?? 0);
  const countRaw = res.headers.get(MUTATION_COUNT_HEADER);
  const count = countRaw == null ? undefined : Number(countRaw);
  return {
    state: (await res.json()) as ProjectedState,
    skippedLocked: Number.isFinite(skipped) && skipped > 0 ? skipped : 0,
    count: count !== undefined && Number.isFinite(count) && count >= 0 ? count : undefined,
    entryId: res.headers.get(MUTATION_ENTRY_ID_HEADER) ?? undefined,
    undo: res.headers.get(UNDO_HEADER) ?? undefined,
  };
}

/** The Error a failed API response carries: `{ error: { message, code?, params? } }`
 *  (lib/api-error.ts), decoded by fromWireError so `toast.error(err.message)`
 *  works and `.code`/`.params` are there for callers that translate. A body
 *  that isn't JSON gives `fallback`. `.status` says it is an answer: an error
 *  without one means the server's never arrived. */
export async function responseError(res: Response, fallback: string): Promise<Error & { status: number }> {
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
  const res = await apiFetch('db-info', { cache: 'no-store' });
  if (!res.ok) throw await responseError(res, `GET /api/db-info ${res.status}`);
  return (await res.json()) as DbInfoResponse;
}

/** Upload a receipt attachment (image / PDF) for a transaction. POSTs
 *  multipart/form-data to `/api/attachments`; the server processes the
 *  bytes (EXIF strip + JPEG transcode for images; passthrough for PDFs),
 *  writes the file under FINCH_DB_DIR, inserts the pointer row, and
 *  returns the fresh ProjectedState — same shape as `/api/mutate`. `id` is the
 *  receipt's, chosen here: sent again it is found, not attached twice.
 *  RECEIPT_PHOTOS_PLAN §5.1. */
export async function uploadAttachment(
  transactionId: string,
  file: File,
  id: string,
): Promise<ProjectedState> {
  const form = new FormData();
  form.append('id', id);
  form.append('transactionId', transactionId);
  form.append('file', file, file.name);
  const res = await apiFetch('attachments', { method: 'POST', body: form });
  if (!res.ok) throw await responseError(res, `${res.status}`);
  return (await res.json()) as ProjectedState;
}

/** Browser URL that serves the bytes of one attachment, with the stored
 *  mime + the original filename in Content-Disposition. */
export function attachmentUrl(id: string): string {
  return api(`attachments/${encodeURIComponent(id)}`);
}
