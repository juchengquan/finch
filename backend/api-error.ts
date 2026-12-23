import type { ApiErrorBody } from '@/shared/api';
import { I18nError, toWireError } from '@/shared/i18n-error';

// The one error shape every API route sends: `{ error: { message, code?, params? } }`.

declare const FAILS: unique symbol;

/** A Response that is known to be an error of the API. Only the functions below make one. */
export type ApiFailure<Kind extends 'json' | 'text' = 'json'> = Response & { readonly [FAILS]: Kind };

const failure = (body: ApiErrorBody, status: number) => Response.json(body, { status }) as ApiFailure;

/** A thrown error as a response. An I18nError is the engine refusing a request
 *  (unknown action, duplicate, a missing field…): 400. Anything else is a fault
 *  on our side: 500. Pass `status` to override. An I18nError that carries its
 *  own `status` (a ledger finch refused: 409, or busy: 503,
 *  backend/db/core/refusal.ts) keeps it whatever the route passes. */
export function errorResponse(err: unknown, status?: number): ApiFailure {
  return failure({ error: toWireError(err) }, ownStatus(err) ?? status ?? (err instanceof I18nError ? 400 : 500));
}

function ownStatus(err: unknown): number | undefined {
  const s = err instanceof I18nError ? (err as I18nError & { status?: unknown }).status : undefined;
  return typeof s === 'number' ? s : undefined;
}

/** The response for a live ledger that can't be had: finch won't open it (409), it is
 *  busy, or the program is stopping (503). Null for any other error. For routes whose other failures are a generic
 *  500. */
export function ledgerUnavailableResponse(err: unknown): ApiFailure | null {
  if (!(err instanceof I18nError)) return null;
  if (!err.code.startsWith('error.ledgerRefused.') && err.code !== 'error.ledgerBusy' && err.code !== 'error.shuttingDown') return null;
  return errorResponse(err);
}

/** A plain message as a response, for errors the route itself detects. */
export function errorMessage(message: string, status: number): ApiFailure {
  return failure({ error: { message } }, status);
}

/** The same as plain text, where the browser shows the answer (`textErrors` in shared/api). */
export function errorText(message: string, status: number): ApiFailure<'text'> {
  return new Response(message, { status }) as ApiFailure<'text'>;
}
