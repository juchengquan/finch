// The backend as a program of its own (#1070): Node, better-sqlite3, the routes of
// backend/api, and no Next.js. It serves one ledger, on this machine only, and holds
// it alone while it runs. The web app keeps its own routes until step 4 (#1071).
//
//   FINCH_DB_DIR=<folder> [FINCH_PORT=3000] node dist/server.js
//
// FINCH_DB_DIR is required: without it finch would make an empty ledger somewhere
// else, and look as if everything was gone.

import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { send, toRequest, TooLarge } from './node';
import { handleRequest } from './router';
import { beginStopping, closeLedger, holdLedgerExclusively, ownShutdown } from '@/backend/db/core/server';
import { LedgerBusyError } from '@/backend/db/core/refusal';
import { uploadCapMb } from '@/shared/upload-cap';
import { API_VERSION_HEADER } from '@/shared/api/version';
import { API_VERSION } from '@/shared/api/version';

/** How long a stop waits for the request in progress before closing anyway. launchd
 *  kills after 30 seconds; a half-finished write is what the next open recovers. */
const STOP_LIMIT_MS = 25_000;

const port = Number(process.env.FINCH_PORT ?? 3000);
let stopping = false;
let inFlight = 0;

const refusal = (res: http.ServerResponse, status: number, message: string) => {
  const body = JSON.stringify({ error: { message } });
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(body)),
    [API_VERSION_HEADER]: String(API_VERSION),
  });
  res.end(body);
};

async function serve(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (stopping) {
    refusal(res, 503, 'finch is stopping');
    return;
  }
  inFlight++;
  const gone = new AbortController();
  res.once('close', () => {
    if (!res.writableFinished) gone.abort();
  });
  try {
    const request = await toRequest(req, { cap: uploadCapMb() * 1024 * 1024, signal: gone.signal });
    const answer = await handleRequest(request);
    await send(res, answer, req.method ?? 'GET', req.headers['accept-encoding'] ?? '');
  } catch (err) {
    if (err instanceof TooLarge) {
      // Refused before it was read: the rest of it is not wanted.
      // Answered, and the rest of it is dropped unread: the connection closes.
      res.setHeader('connection', 'close');
      refusal(res, 413, `The request is larger than ${uploadCapMb()} MB`);
      req.resume();
    } else if (!res.headersSent) {
      console.error('backend: request failed', err);
      refusal(res, 500, 'Server error');
    } else {
      res.destroy();
    }
  } finally {
    inFlight--;
  }
}

async function main(): Promise<void> {
  if (!process.env.FINCH_DB_DIR) {
    console.error('backend: FINCH_DB_DIR is not set: give the folder of the ledger');
    process.exit(1);
  }
  ownShutdown();
  const server = http.createServer((req, res) => void serve(req, res));
  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`backend: ${err.code === 'EADDRINUSE' ? `port ${port} is in use` : err.message}`);
    process.exit(1);
  });
  // The port first: a program that can't have it must not make a ledger on the way.
  await new Promise<void>((listening) => server.listen(port, '127.0.0.1', listening));
  console.log(`backend: http://127.0.0.1:${port}`);
  try {
    await holdLedgerExclusively();
  } catch (err) {
    if (err instanceof LedgerBusyError) {
      server.close();
      console.error('backend: another program has this ledger open. Stop it first.');
      process.exit(1);
    }
    // A ledger finch refuses to open: the program stays up, so /api/health can say why,
    // and an import or restore can still replace it.
    console.error(`backend: the ledger is not open: ${(err as Error).message}`);
  }
  const stop = async (signal: string): Promise<void> => {
    if (stopping) process.exit(1); // a second one: now
    stopping = true;
    console.log(`backend: ${signal}, stopping`);
    // What waits for the ledger is refused; what runs finishes.
    beginStopping();
    const closed = new Promise<void>((done) => server.close(() => done()));
    server.closeIdleConnections();
    const idle = setInterval(() => server.closeIdleConnections(), 50);
    idle.unref();
    const deadline = Date.now() + STOP_LIMIT_MS;
    while (inFlight > 0 && Date.now() < deadline) await sleep(25);
    clearInterval(idle);
    await Promise.race([closed, sleep(1000)]);
    await Promise.race([closeLedger(), sleep(Math.max(0, deadline - Date.now()))]).catch(() => {});
    console.log('backend: stopped');
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));
}

void main();
