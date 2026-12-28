// The API: a Request in, a Response out, for every route shared/api describes. Paths,
// methods and answers are as they were when Next.js served the routes; server/answers.test.ts
// holds them, request by request, against the program.

import * as accountsArchived from '@/backend/api/accounts/archived/route';
import * as attachment from '@/backend/api/attachments/[id]/route';
import * as attachments from '@/backend/api/attachments/route';
import * as backup from '@/backend/api/backups/[name]/route';
import * as backups from '@/backend/api/backups/route';
import * as dbInfo from '@/backend/api/db-info/route';
import * as exportDb from '@/backend/api/export/route';
import * as exportMetadata from '@/backend/api/export/metadata/route';
import * as exportReport from '@/backend/api/export/report/route';
import * as exportTransactions from '@/backend/api/export/transactions/route';
import * as health from '@/backend/api/health/route';
import * as importDb from '@/backend/api/import/route';
import * as ledgerNotice from '@/backend/api/ledger-notice/route';
import * as mutate from '@/backend/api/mutate/route';
import * as outsideCopy from '@/backend/api/outside-copy/route';
import * as rates from '@/backend/api/rates/route';
import * as restoreBackup from '@/backend/api/restore-backup/route';
import * as state from '@/backend/api/state/route';
import * as upgradeAnyway from '@/backend/api/upgrade-anyway/route';
import { allowedHostsFromEnv, checkApiRequest, isApiRequest } from '@/backend/api-guard';
import { API_VERSION, API_VERSION_HEADER } from '@/shared/api/version';
import { CONFIGURED_BASE_PATH } from '@/shared/base-path';
import { logFault } from '@/backend/log';

type Handler = (req: Request, ctx: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<string, unknown>;

/** Every route, by its described path (shared/api/index.ts). */
export const ROUTES: readonly [path: string, module: RouteModule][] = [
  ['/api/accounts/archived', accountsArchived],
  ['/api/attachments', attachments],
  ['/api/attachments/[id]', attachment],
  ['/api/backups', backups],
  ['/api/backups/[name]', backup],
  ['/api/db-info', dbInfo],
  ['/api/export', exportDb],
  ['/api/export/metadata', exportMetadata],
  ['/api/export/report', exportReport],
  ['/api/export/transactions', exportTransactions],
  ['/api/health', health],
  ['/api/import', importDb],
  ['/api/ledger-notice', ledgerNotice],
  ['/api/mutate', mutate],
  ['/api/outside-copy', outsideCopy],
  ['/api/rates', rates],
  ['/api/restore-backup', restoreBackup],
  ['/api/state', state],
  ['/api/upgrade-anyway', upgradeAnyway],
];

export interface Matched {
  module: RouteModule;
  params: Record<string, string>;
  /** What OPTIONS answers: the methods the route has, and HEAD when it has GET. */
  allow: string[];
}

/** The route `path` names, or null. Segments are matched as they came, still
 *  percent-encoded, as Next matched them; a segment in brackets takes one, decoded. */
export function matchPath(path: string, routes: readonly [string, RouteModule][] = ROUTES): Matched | null {
  const parts = path.split('/').slice(1);
  for (const [route, module] of routes) {
    const wanted = route.split('/').slice(1);
    if (wanted.length !== parts.length) continue;
    const params: Record<string, string> = {};
    const matches = wanted.every((w, i) => {
      if (!/^\[\w+\]$/.test(w)) return w === parts[i];
      if (!parts[i]) return false;
      try {
        params[w.slice(1, -1)] = decodeURIComponent(parts[i]);
      } catch {
        return false; // not a name anything has
      }
      return true;
    });
    if (!matches) continue;
    const methods = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'DELETE', 'PATCH'].filter(
      (m) => m === 'OPTIONS' || typeof module[m === 'HEAD' ? 'GET' : m] === 'function',
    );
    return { module, params, allow: methods.sort() };
  }
  return null;
}

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers });

/** The path as Next cleaned it before routing: one slash between segments, no trailing
 *  one. Null when it is already clean. */
export function uncleanPath(pathname: string): string | null {
  const clean = pathname.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1');
  return clean === pathname ? null : clean;
}

/** Whether a request answers with the API's version header: every /api answer but a
 *  redirect. */
const versioned = (pathname: string, basePath: string): Record<string, string> =>
  isApiRequest(pathname, basePath) ? { [API_VERSION_HEADER]: String(API_VERSION) } : {};

/** What a request to the backend is answered with. `basePath`, `allowedHosts` and
 *  `routes` are for tests: the program uses the configured base path,
 *  FINCH_ALLOWED_HOSTS and ROUTES. */
export async function handleRequest(
  req: Request,
  deps: { basePath?: string; allowedHosts?: readonly string[]; routes?: readonly [string, RouteModule][] } = {},
): Promise<Response> {
  const basePath = deps.basePath ?? CONFIGURED_BASE_PATH;
  const allowedHosts = deps.allowedHosts ?? allowedHostsFromEnv(process.env.FINCH_ALLOWED_HOSTS);
  const { pathname, search } = new URL(req.url);
  const headers = versioned(pathname, basePath);
  const method = req.method.toUpperCase();

  // In front of every route: the Host, and the header of a write, with its version
  // (backend/api-guard.ts).
  const rejected = checkApiRequest({ method, pathname, headers: req.headers, basePath, allowedHosts });
  if (rejected) return json({ error: rejected.error }, rejected.status, headers);

  const clean = uncleanPath(pathname);
  if (clean !== null) {
    // As bytes: a string would add a Content-Type, and a redirect has none.
    return new Response(new TextEncoder().encode(clean + search), {
      status: 308,
      headers: { location: clean + search, refresh: `0;url=${clean + search}` },
    });
  }

  // The base path is optional here: Tailscale Serve strips it.
  const base = basePath.replace(/\/+$/, '');
  const path = base && (pathname === base || pathname.startsWith(`${base}/`)) ? pathname.slice(base.length) || '/' : pathname;
  const found = matchPath(path, deps.routes);
  if (!found) return json({ error: { message: 'Not found' } }, 404, headers);

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, allow: found.allow.join(', ') } });
  const handler = found.module[method === 'HEAD' ? 'GET' : method];
  if (typeof handler !== 'function') return new Response(null, { status: 405, headers });
  try {
    const answer = await (handler as Handler)(req, { params: Promise.resolve(found.params as never) });
    for (const [name, value] of Object.entries(headers)) if (!answer.headers.has(name)) answer.headers.set(name, value);
    if (method !== 'HEAD') return answer;
    // HEAD is GET's headers without the body.
    await answer.body?.cancel();
    return new Response(null, { status: answer.status, headers: answer.headers });
  } catch (err) {
    logFault(`${method} ${path} failed`, err);
    return json({ error: { message: 'Server error' } }, 500, headers);
  }
}
