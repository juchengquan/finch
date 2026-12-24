// Request checks for /api/*, run by server/router.ts before any route handler.
//
// The app has no login: it's meant to be reached only by its owner (on this
// machine, or through Tailscale Serve). Two checks keep other web pages from
// using the owner's browser to reach it:
//
// 1. Cross-site request forgery. Any page the owner visits can send a POST to
//    localhost — `fetch(url, {method:'POST', mode:'no-cors', body})` with a
//    text/plain body needs no CORS preflight, and the routes parse it as JSON
//    anyway. So a state-changing request must carry API_REQUEST_HEADER: a
//    cross-origin page can't add a custom header without a preflight, and the
//    server never approves one.
//
// 2. DNS rebinding. A page on attacker.example can re-point its own name at
//    127.0.0.1 and then make same-origin requests (custom header included) to
//    this server — including GET /api/export, which returns the whole ledger.
//    Such a request still carries `Host: attacker.example`, so /api only
//    answers to hosts that can't be rebound by an outsider: IP literals,
//    localhost, single-label machine names, *.local, *.ts.net, and anything
//    listed in FINCH_ALLOWED_HOSTS. What passes a request on may put a Host of its own in
//    place of the browser's, as Next.js does for `bun dev`, and names the browser's in
//    X-Forwarded-Host: then that one is judged as well.
//
// A third is about finch's own pages: a write from a page that was built for another
// version of the API is refused here, before anything of it is read (shared/api/version.ts).

import { API_VERSION, API_VERSION_ERROR, API_VERSION_HEADER, API_VERSION_STATUS } from '@/shared/api/version';
import type { WireError } from '@/shared/i18n-error';
import { API_REQUEST_HEADER } from '@/shared/request-header';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface ApiRejection {
  status: 403 | typeof API_VERSION_STATUS;
  error: WireError;
}

/** `extra` entries match exactly, or as a suffix when they start with a dot
 *  (".example.com" allows "finch.example.com"). */
export function isAllowedHost(hostHeader: string | null, extra: readonly string[] = []): boolean {
  if (!hostHeader) return true; // browsers always send Host; a missing one isn't a browser
  const host = hostname(hostHeader);
  if (!host) return false;
  if (isIpLiteral(host)) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (!host.includes('.')) return true; // single-label machine name
  if (host.endsWith('.local') || host.endsWith('.ts.net')) return true;
  return extra.some((e) => {
    const entry = e.trim().toLowerCase();
    if (!entry) return false;
    return entry.startsWith('.') ? host.endsWith(entry) : host === entry;
  });
}

/** Every form of `pathname` the router might match: raw, percent-decoded
 *  (iteratively, for double-encoding), with/without the base path, trailing
 *  slash trimmed, and duplicate/back slashes normalised. The router matches the path as
 *  it came, but what stands in front may have decoded it or not, so the guard tests
 *  all of them. */
function pathForms(pathname: string, basePath: string): string[] {
  const out = new Set<string>();
  const base = basePath.replace(/\/+$/, '');
  const addForm = (p: string) => {
    if (!p) return;
    const slash = p.replace(/\\/g, '/');
    const collapsed = slash.replace(/\/{2,}/g, '/');
    const trimmed = collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
    for (const form of [p, slash, collapsed, trimmed]) {
      out.add(form);
      if (base && form.startsWith(`${base}/`)) out.add(form.slice(base.length));
      else if (base && form === base) out.add('/');
    }
  };
  let current = pathname;
  for (let i = 0; i < 4; i++) {
    addForm(current);
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      break; // malformed escape: no further form to check
    }
    if (decoded === current) break;
    current = decoded;
  }
  return [...out];
}

/** Whether a request may reach the API. `pathname` is the path with or without the base
 *  path. */
export function isApiRequest(pathname: string, basePath: string): boolean {
  return pathForms(pathname, basePath).some((path) => path === '/api' || path.startsWith('/api/'));
}

/** Returns why the request is refused, or null to let it through. `pathname`
 *  is the path with or without the base path. */
export function checkApiRequest(req: {
  method: string;
  pathname: string;
  headers: { get(name: string): string | null };
  basePath: string;
  allowedHosts?: readonly string[];
}): ApiRejection | null {
  if (!isApiRequest(req.pathname, req.basePath)) return null;

  const forwarded = (req.headers.get('x-forwarded-host') ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  if (![req.headers.get('host'), ...forwarded].every((host) => isAllowedHost(host, req.allowedHosts))) {
    return { status: 403, error: { message: 'Host not allowed. Add it to FINCH_ALLOWED_HOSTS to reach the API through it.' } };
  }
  if (SAFE_METHODS.has(req.method.toUpperCase())) return null;
  if (req.headers.get(API_REQUEST_HEADER) !== '1') {
    return { status: 403, error: { message: `Missing ${API_REQUEST_HEADER} header.` } };
  }
  const version = req.headers.get(API_VERSION_HEADER);
  if (version !== null && version !== String(API_VERSION)) {
    const message = `finch was updated: this request is for version ${version || '(empty)'} of its API, and the server has version ${API_VERSION}. Reload the page.`;
    return { status: API_VERSION_STATUS, error: { code: API_VERSION_ERROR, params: {}, message } };
  }
  return null;
}

/** FINCH_ALLOWED_HOSTS: comma-separated host names (see isAllowedHost). */
export function allowedHostsFromEnv(value: string | undefined): string[] {
  return (value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

function hostname(hostHeader: string): string | null {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end > 0 ? h.slice(1, end) : null; // [::1]:3000 → ::1
  }
  const colon = h.lastIndexOf(':');
  const name = colon >= 0 && h.indexOf(':') === colon ? h.slice(0, colon) : h;
  return name.replace(/\.$/, '') || null; // a trailing dot names the same host
}

function isIpLiteral(host: string): boolean {
  if (host.includes(':')) return true; // IPv6 (brackets already stripped)
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}
