import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { CONFIGURED_BASE_PATH } from '@/shared/base-path';
import { API_VERSION, API_VERSION_HEADER } from '@/shared/api/version';
import { allowedHostsFromEnv, checkApiRequest, isApiRequest } from '@/backend/api-guard';

const isDev = process.env.NODE_ENV === 'development';
const allowedHosts = allowedHostsFromEnv(process.env.FINCH_ALLOWED_HOSTS);

// Runs on every request, dev and production. Three jobs:
//  1. Refuse /api requests from other web pages (CSRF, DNS rebinding) — see
//     backend/api-guard.ts. Runs in dev too: `next dev` is just as reachable. Writes of a
//     page from another version of the API are refused with them.
//  2. Name the API's version in every answer of /api: the routes', and those no route
//     gives (a refusal here, a 404).
//  3. Production only: Tailscale Serve strips the /finch mount path before
//     forwarding, so put the base path back for routing.
//
// It must keep running on /api (job 3 rewrites the API calls too), so the
// request-body buffer it implies is sized in next.config.ts
// (proxyClientMaxBodySize) to fit the largest upload the routes accept.
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const basePath = isDev ? '' : CONFIGURED_BASE_PATH;
  const headers = isApiRequest(pathname, basePath) ? { [API_VERSION_HEADER]: String(API_VERSION) } : undefined;

  const rejected = checkApiRequest({
    method: request.method,
    pathname,
    headers: request.headers,
    basePath,
    allowedHosts,
  });
  if (rejected) return NextResponse.json({ error: rejected.error }, { status: rejected.status, headers });

  if (isDev) return NextResponse.next({ headers });
  if (pathname.startsWith(CONFIGURED_BASE_PATH)) return NextResponse.next({ headers });

  const dest = CONFIGURED_BASE_PATH + (pathname === '/' ? '' : pathname);
  return NextResponse.rewrite(new URL(dest + request.nextUrl.search, request.url), { headers });
}
