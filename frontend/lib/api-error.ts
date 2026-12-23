import { NextResponse } from 'next/server';
import { I18nError, toWireError } from '@/shared/i18n-error';

// The one error shape every API route sends: `{ error: { message, code?, params? } }`.

/** A thrown error as a response. An I18nError is the engine refusing a request
 *  (unknown action, duplicate, a missing field…): 400. Anything else is a fault
 *  on our side: 500. Pass `status` to override. An I18nError that carries its
 *  own `status` (a ledger finch refused: 409, or busy: 503,
 *  lib/db/core/refusal.ts) keeps it whatever the route passes. */
export function errorResponse(err: unknown, status?: number): NextResponse {
  return NextResponse.json({ error: toWireError(err) }, { status: ownStatus(err) ?? status ?? (err instanceof I18nError ? 400 : 500) });
}

function ownStatus(err: unknown): number | undefined {
  const s = err instanceof I18nError ? (err as I18nError & { status?: unknown }).status : undefined;
  return typeof s === 'number' ? s : undefined;
}

/** The response for a live ledger finch won't open (refused: 409; busy: 503),
 *  or null for any other error. For routes whose other failures are a generic
 *  500. */
export function ledgerUnavailableResponse(err: unknown): NextResponse | null {
  if (!(err instanceof I18nError)) return null;
  if (!err.code.startsWith('error.ledgerRefused.') && err.code !== 'error.ledgerBusy') return null;
  return errorResponse(err);
}

/** A plain message as a response, for errors the route itself detects. */
export function errorMessage(message: string, status: number): NextResponse {
  return NextResponse.json({ error: { message } }, { status });
}
