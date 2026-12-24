// Answers for a faked fetch. The screens take only finch's own for an answer: those carry
// the version header, as each of the backend's does (backend/server/answers.test.ts).

import { API_VERSION, API_VERSION_HEADER } from '@/shared/api/version';

/** Of something in front of finch, or of the web app where the way to the backend is missing. */
export class ForeignAnswer extends Response {}

/** The same answer, as the backend gives it. A `ForeignAnswer` stays what it is. */
export function asFinch(res: Response): Response {
  if (!(res instanceof ForeignAnswer) && !res.headers.has(API_VERSION_HEADER)) res.headers.set(API_VERSION_HEADER, String(API_VERSION));
  return res;
}

/** An answer of finch's. */
export const finchAnswer = (body?: BodyInit | null, init?: ResponseInit): Response => asFinch(new Response(body, init));
