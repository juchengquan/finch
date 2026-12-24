// What a route under backend/api uses to keep to the description of the API (shared/api).
// Types around the standard Request and Response; nothing here is Next.js's.

import type { ApiFailure } from '@/backend/api-error';
import { stateStampHeaders } from '@/backend/db/core/state-stamp';
import type { ApiBody, ApiErrorKind, ApiFile, ApiForm, ApiHeader, ApiJson, ApiParams, ApiQuery, ApiRoute, ApiSometimes } from '@/shared/api';

declare const ANSWERS: unique symbol;
/** The described answer. Only `answer` and `fileAnswer` make one. */
type Answered<K extends ApiRoute> = Response & { readonly [ANSWERS]: K };

/** What the handler of a route returns: its own answer, or an error (backend/api-error.ts). A
 *  Response made by hand is neither. */
export type ApiAnswer<K extends ApiRoute> = Answered<K> | ApiFailure<ApiErrorKind<K>>;

/** The headers that have a value. */
const given = (headers: Record<string, string | undefined>) =>
  Object.entries(headers).filter((h): h is [string, string] => h[1] !== undefined);

/** The JSON a route answers with. A header that is undefined is left out. */
export function answer<K extends ApiRoute>(body: ApiJson<K>, headers: { [H in ApiSometimes<K>]?: string } = {}): Answered<K> {
  // A state read from the ledger goes out with its stamp (shared/state-stamp.ts).
  return Response.json(body, { headers: { ...Object.fromEntries(given(headers)), ...stateStampHeaders(body) } }) as Answered<K>;
}

/** The file a route answers with. */
export function fileAnswer<K extends ApiRoute>(
  body: BodyInit,
  headers: { 'Content-Type': ApiFile<K> } & Record<ApiHeader<K>, string> & { [H in ApiSometimes<K>]?: string },
): Answered<K> {
  return new Response(body, { headers: given(headers) }) as Answered<K>;
}

/** The second argument of a route with brackets in its path. */
export interface ApiContext<K extends ApiRoute> { params: Promise<ApiParams<K>> }

/** A JSON body as it came: the names are the described ones, the values are anybody's. */
export type SentBody<K extends ApiRoute> = { [P in keyof ApiBody<K>]?: unknown } | null | undefined;

/** A multipart body as it came. */
export interface SentForm<K extends ApiRoute> { get(part: keyof ApiForm<K> & string): FormDataEntryValue | null }

/** The JSON body. Rejects when it isn't JSON. */
export async function bodyOf<K extends ApiRoute>(req: Request): Promise<SentBody<K>> {
  return (await req.json()) as SentBody<K>;
}

/** The multipart body. Rejects when it isn't one. */
export async function formOf<K extends ApiRoute>(req: Request): Promise<SentForm<K>> {
  return req.formData();
}

export function queryOf<K extends ApiRoute>(req: Request): { get(name: ApiQuery<K>): string | null } {
  return new URL(req.url).searchParams;
}
