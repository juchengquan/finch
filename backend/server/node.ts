// The backend program's bottom half (#1070): Node's http and the standard Request
// and Response, which the routes are written in.

import { gzipSync } from 'node:zlib';
import { STATUS_CODES, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable, type Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { API_VERSION, API_VERSION_HEADER } from '@/shared/api/version';

/** A request body past the API's limit (shared/upload-cap.ts). */
export class TooLarge extends Error {
  constructor() {
    super('the request body is too large');
    this.name = 'TooLarge';
  }
}

/** The Request Node's http request stands for. The body is read in full first
 *  (it is what the routes do anyway, with `json()` or `formData()`), and refused past `cap`
 *  bytes. */
export async function toRequest(req: IncomingMessage, opts: { cap: number; signal?: AbortSignal }): Promise<Request> {
  // Joined, not resolved: resolving takes the first part of `//api/state` for a host. The
  // Host isn't part of it either, as it can be anything; the guard reads it from the headers.
  const target = req.url ?? '/';
  const url = new URL(target.startsWith('/') ? `http://localhost${target}` : target, 'http://localhost');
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

/** Whether the client takes gzip: it is named (or `*` is), with a q above 0.
 *  `gzip;q=0` is a refusal, and `*;q=0` refuses what isn't named. */
export function acceptsGzip(header: string): boolean {
  const entries = header.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  const q = (name: string): number | null => {
    const entry = entries.find((e) => e.split(';')[0].trim() === name);
    if (!entry) return null;
    const given = /;\s*q=([0-9.]+)/.exec(entry);
    return given ? Number(given[1]) : 1;
  };
  return (q('gzip') ?? q('*') ?? 0) > 0;
}

/** What is compressed: text, JSON, XML and JavaScript, not a file such as a
 *  receipt, a backup or a PDF. */
const COMPRESSIBLE = /^(text\/|application\/(json|xml|javascript)\b)|[+/](json|xml)\b/;

/** Send the answer: a file's body is streamed, a text one compressed,
 *  and HEAD gets the headers only. */
export async function send(res: ServerResponse, answer: Response, method: string, acceptEncoding = ''): Promise<void> {
  const headers = new Headers(answer.headers);
  const compressible = COMPRESSIBLE.test(headers.get('content-type') ?? '');
  const gzip = compressible && answer.body !== null && !headers.has('content-encoding') && acceptsGzip(acceptEncoding)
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

/** The status Node itself gives a request it can't read. */
export const unreadableStatus = (code: string | undefined): number =>
  code === 'HPE_HEADER_OVERFLOW' ? 431 : code === 'HPE_CHUNK_EXTENSIONS_OVERFLOW' ? 413 : code === 'ERR_HTTP_REQUEST_TIMEOUT' ? 408 : 400;

/** A request that is broken, too slow to arrive, or whose headers are too large never becomes
 *  one: Node answers it by itself. This is that answer with the version, as every answer of
 *  finch has it: the screens take one without for somebody else's (frontend/lib/api-client.ts). */
export function refuseUnreadable(err: NodeJS.ErrnoException, socket: Duplex): void {
  // As Node does: nothing to a connection that is gone, or in the middle of another answer.
  const { _httpMessage: answering } = socket as { _httpMessage?: { headersSent: boolean } | null };
  if (err.code === 'ECONNRESET' || !socket.writable || answering?.headersSent) {
    socket.destroy(err);
    return;
  }
  const status = unreadableStatus(err.code);
  const body = JSON.stringify({ error: { message: STATUS_CODES[status] } });
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nconnection: close\r\ncontent-type: application/json\r\n`
    + `content-length: ${Buffer.byteLength(body)}\r\n${API_VERSION_HEADER}: ${API_VERSION}\r\n\r\n${body}`);
}
