// The backend program's bottom half (#1070): Node's http and the standard Request
// and Response, which the routes are written in.

import { gzipSync } from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** A request body past the API's limit (shared/upload-cap.ts). */
export class TooLarge extends Error {
  constructor() {
    super('the request body is too large');
    this.name = 'TooLarge';
  }
}

/** The Request Node's http request stands for. The body is read in full first,
 *  as Next reads every /api body for proxy.ts (it is what the routes do anyway,
 *  with `json()` or `formData()`), and refused past `cap` bytes. */
export async function toRequest(req: IncomingMessage, opts: { cap: number; signal?: AbortSignal }): Promise<Request> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const headers = new Headers();
  for (const [name, values] of Object.entries(req.headersDistinct)) for (const value of values ?? []) headers.append(name, value);
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const body = hasBody ? await readCapped(req, opts.cap) : undefined;
  return new Request(url, { method: req.method, headers, body: body as unknown as BodyInit, signal: opts.signal });
}

async function readCapped(req: IncomingMessage, cap: number): Promise<Buffer> {
  const given = Number(req.headers['content-length']);
  // Refused before a byte of it is read.
  if (Number.isFinite(given) && given > cap) throw new TooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > cap) throw new TooLarge();
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** What Next compresses: text, JSON, XML and JavaScript, not a file such as a
 *  receipt, a backup or a PDF. */
const COMPRESSIBLE = /^(text\/|application\/(json|xml|javascript)\b)|[+/](json|xml)\b/;

/** Send the answer: a file's body is streamed, a text one compressed as Next does,
 *  and HEAD gets the headers only. */
export async function send(res: ServerResponse, answer: Response, method: string, acceptEncoding = ''): Promise<void> {
  const headers = new Headers(answer.headers);
  const compressible = COMPRESSIBLE.test(headers.get('content-type') ?? '');
  const gzip = compressible && answer.body !== null && !headers.has('content-encoding') && /\bgzip\b/.test(acceptEncoding)
    && method !== 'HEAD' && answer.status !== 204 && answer.status !== 304;
  if (compressible && !headers.has('content-encoding')) headers.append('vary', 'accept-encoding');
  if (gzip) {
    const packed = gzipSync(Buffer.from(await answer.arrayBuffer()));
    headers.set('content-encoding', 'gzip');
    headers.set('content-length', String(packed.length));
    res.writeHead(answer.status, Object.fromEntries(headers));
    res.end(packed);
    return;
  }
  res.writeHead(answer.status, Object.fromEntries(headers));
  if (!answer.body || method === 'HEAD') {
    await answer.body?.cancel();
    res.end();
    return;
  }
  await pipeline(Readable.fromWeb(answer.body as never), res);
}
