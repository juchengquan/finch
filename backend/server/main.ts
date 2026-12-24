// The backend as a program of its own (#1070): Node, better-sqlite3, the routes of
// backend/api, and no Next.js. It serves one ledger, on this machine only, and holds
// it alone while it runs. The web app has no routes of its own (#1071).
//
//   FINCH_DB_DIR=<folder> [FINCH_PORT=3001] node dist/main.js
//
// FINCH_DB_DIR is required, and its folder must be there: otherwise finch would make an
// empty ledger somewhere else, and look as if everything was gone. The build fixes NODE_ENV to production
// (package.json): bun writes the value it is built with into the bundle, and one built
// under `bun test` would make no automatic backups.

import http from 'node:http';
import { statSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { refuseUnreadable, send, toRequest, TooLarge } from './node';
import { handleRequest } from './router';
import { beginStopping, closeLedger, holdLedgerExclusively, ownShutdown } from '@/backend/db/core/server';
import { LedgerBusyError, ShuttingDownError } from '@/backend/db/core/refusal';
import { logFault } from '@/backend/log';
import { setReportFontFolder } from '@/backend/report/font';
import { setInstalledVersion } from '@/backend/version';
import { API_VERSION, API_VERSION_HEADER } from '@/shared/api/version';
import { toWireError } from '@/shared/i18n-error';
import { uploadCapMb } from '@/shared/upload-cap';

/** How long a stop waits for the request in progress before closing anyway. launchd
 *  kills after 30 seconds; a half-finished write is what the next open recovers. */
const STOP_LIMIT_MS = 25_000;

let stopping = false;
let inFlight = 0;

const refusal = (res: http.ServerResponse, status: number, error: object) => {
  const body = JSON.stringify({ error });
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': String(Buffer.byteLength(body)),
    [API_VERSION_HEADER]: String(API_VERSION),
  });
  res.end(body);
};

/** Say why, and exit. */
function giveUp(why: string): never {
  console.error(`backend: ${why}`);
  process.exit(1);
}

/** FINCH_PORT, or 3001 when it isn't set. */
function portFromEnv(): number {
  const given = process.env.FINCH_PORT;
  if (given === undefined) return 3001;
  const port = /^\d+$/.test(given) ? Number(given) : 0;
  if (port < 1 || port > 65535) giveUp(`FINCH_PORT is not a port number: "${given}"`);
  return port;
}

async function serve(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (stopping) {
    refusal(res, 503, toWireError(new ShuttingDownError()));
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
      // Answered, and the rest of it is dropped unread: the connection closes.
      res.setHeader('connection', 'close');
      refusal(res, 413, { message: `The request is larger than ${uploadCapMb()} MB` });
      req.resume();
    } else if (!res.headersSent) {
      logFault('backend: request failed', err);
      refusal(res, 500, { message: 'Server error' });
    } else {
      res.destroy();
    }
  } finally {
    inFlight--;
  }
}

async function main(): Promise<void> {
  // Node would print the whole error, with what it is about, before it ends the program.
  process.on('uncaughtException', (err) => {
    logFault('backend: it ends, after a fault nothing caught', err);
    process.exit(1);
  });
  const folder = process.env.FINCH_DB_DIR;
  if (!folder) giveUp('FINCH_DB_DIR is not set: give the folder of the ledger');
  // finch makes a ledger where it finds none; here that would look as if everything was
  // gone, and leave a new one beside the old folder's name (owner decision, 2026-12-23).
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) giveUp(`there is no ledger folder at ${folder}`);
  const port = portFromEnv();
  // This file is in backend/dist (built) or backend/server, both beside backend/report.
  setReportFontFolder(path.join(import.meta.dirname, '../report/fonts'));
  // An installed version has its name in a file at its root (frontend/scripts/service/).
  setInstalledVersion(path.join(import.meta.dirname, '../../version.json'));

  const server = http.createServer((req, res) => void serve(req, res));
  server.on('clientError', refuseUnreadable);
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
  // Before anything takes time: opening a ledger can mean upgrading it, and from
  // ownShutdown() on nothing else ends the program on a signal.
  ownShutdown();
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));

  server.on('error', (err: NodeJS.ErrnoException) => giveUp(err.code === 'EADDRINUSE' ? `port ${port} is in use` : err.message));
  // The port first: a program that can't have it must not make a ledger on the way.
  await new Promise<void>((listening) => server.listen(port, '127.0.0.1', listening));
  if (stopping) return;
  console.log(`backend: http://127.0.0.1:${port}`);
  try {
    await holdLedgerExclusively();
  } catch (err) {
    if (stopping) return; // stop() ends the program
    if (err instanceof LedgerBusyError) giveUp('another program has this ledger open. Stop it first.');
    // A ledger finch refuses to open: the program stays up, so /api/health can say why,
    // and an import or restore can still replace it.
    logFault('backend: the ledger is not open', err);
  }
}

void main();
