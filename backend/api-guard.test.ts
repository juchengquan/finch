import { describe, expect, test } from 'bun:test';
import { allowedHostsFromEnv, checkApiRequest, isAllowedHost } from './api-guard';
import { API_VERSION } from '@/shared/api/version';
import { API_REQUEST_HEADER } from '@/shared/request-header';

function req(over: {
  method?: string;
  pathname?: string;
  headers?: Record<string, string>;
  basePath?: string;
  allowedHosts?: string[];
}) {
  const headers = new Headers({ host: 'localhost:3000', ...over.headers });
  return checkApiRequest({
    method: over.method ?? 'POST',
    pathname: over.pathname ?? '/api/mutate',
    headers,
    basePath: over.basePath ?? '',
    allowedHosts: over.allowedHosts,
  });
}

describe('checkApiRequest — cross-site requests', () => {
  test('a POST without the header is refused (what a cross-site form or no-cors fetch sends)', () => {
    expect(req({})?.status).toBe(403);
  });

  test('a POST with the header goes through', () => {
    expect(req({ headers: { [API_REQUEST_HEADER]: '1' } })).toBeNull();
  });

  test('DELETE / PUT / PATCH need the header too', () => {
    for (const method of ['DELETE', 'PUT', 'PATCH', 'post']) {
      expect(req({ method })?.status).toBe(403);
    }
  });

  test('GET and HEAD need no header (the browser loads attachments with <img src>)', () => {
    expect(req({ method: 'GET', pathname: '/api/state' })).toBeNull();
    expect(req({ method: 'HEAD', pathname: '/api/attachments/x' })).toBeNull();
  });

  test('the check finds /api under the base path, and only there', () => {
    expect(req({ pathname: '/finch/api/mutate', basePath: '/finch' })?.status).toBe(403);
    expect(req({ pathname: '/api/mutate', basePath: '/finch' })?.status).toBe(403); // prefix stripped by Tailscale
    expect(req({ pathname: '/finch/accounts', basePath: '/finch' })).toBeNull();
    expect(req({ pathname: '/apix/mutate' })).toBeNull();
  });
});

describe('checkApiRequest — the version of the API', () => {
  const write = (version?: string, over = {}) =>
    req({ headers: { [API_REQUEST_HEADER]: '1', ...(version !== undefined && { 'x-finch-api': version }) }, ...over });

  test('a write that names this version, or none, goes through', () => {
    expect(write(String(API_VERSION))).toBeNull();
    expect(write()).toBeNull();
  });

  test('a write that names another is refused, with a status and a code that stay', () => {
    for (const other of [String(API_VERSION + 1), String(API_VERSION - 1), '', 'new']) {
      expect(write(other)).toMatchObject({ status: 409, error: { code: 'error.apiVersion', params: {} } });
    }
    for (const method of ['PUT', 'DELETE', 'post']) expect(write('99', { method })?.status).toBe(409);
    // One that is gone by now, too: an older page can't tell that from a fault.
    expect(write('99', { pathname: '/finch/api/no-longer-there', basePath: '/finch' })?.status).toBe(409);
  });

  test('reads go on', () => {
    expect(write('99', { method: 'GET', pathname: '/api/state' })).toBeNull();
    expect(write('99', { method: 'HEAD', pathname: '/api/attachments/x' })).toBeNull();
  });

  test('naming the version is no way around the other checks', () => {
    expect(req({ headers: { 'x-finch-api': String(API_VERSION) } })?.status).toBe(403);
  });
});

describe('checkApiRequest — path variants the router may match', () => {
  // Next matches the decoded path in production, so the guard must check every
  // form the router could reach /api through.
  test('a percent-encoded /api path is still guarded', () => {
    expect(req({ pathname: '/%61pi/mutate' })?.status).toBe(403);
    expect(req({ pathname: '/api%2Fmutate' })?.status).toBe(403);
    expect(req({ pathname: '/%2561pi/mutate' })?.status).toBe(403); // double-encoded
    expect(req({ method: 'GET', pathname: '/%61pi/export', headers: { host: 'attacker.example' } })?.status).toBe(403);
  });

  test('encoded or trailing-slash forms under the base path are guarded', () => {
    expect(req({ pathname: '/finch/%61pi/mutate', basePath: '/finch' })?.status).toBe(403);
    expect(req({ pathname: '/%66inch/api/mutate', basePath: '/finch' })?.status).toBe(403);
    expect(req({ pathname: '/api/mutate/', basePath: '' })?.status).toBe(403);
    expect(req({ pathname: '/finch/api/mutate/', basePath: '/finch' })?.status).toBe(403);
    expect(req({ pathname: '//api/mutate' })?.status).toBe(403);
  });

  test('a malformed escape does not crash the guard', () => {
    expect(req({ method: 'GET', pathname: '/%E0%A4%A' })).toBeNull();
  });

  test('paths that merely contain /api later are not refused', () => {
    expect(req({ method: 'GET', pathname: '/foo/%61pi/state' })).toBeNull();
    expect(req({ method: 'GET', pathname: '/apix/mutate' })).toBeNull();
  });
});

describe('checkApiRequest — DNS rebinding', () => {
  test('a request whose Host is someone else\'s domain is refused, even a GET', () => {
    const r = req({ method: 'GET', pathname: '/api/export', headers: { host: 'attacker.example:3000' } });
    expect(r?.status).toBe(403);
    expect(r?.error.message).toMatch(/FINCH_ALLOWED_HOSTS/);
  });

  test('FINCH_ALLOWED_HOSTS lets a named host through', () => {
    const allowedHosts = allowedHostsFromEnv(' finch.example.com , .home.arpa ');
    expect(req({ method: 'GET', pathname: '/api/state', headers: { host: 'finch.example.com' }, allowedHosts })).toBeNull();
  });
});

describe('checkApiRequest — behind something that passes requests on', () => {
  const forwarded = (host: string, by: string, allowedHosts?: string[]) =>
    req({ method: 'GET', pathname: '/api/state', headers: { host, 'x-forwarded-host': by }, allowedHosts })?.status;

  test('the name the browser asked for is judged, not only the one it was passed on under', () => {
    // As `next dev` passes it on: a Host of its own, and the browser's beside it.
    expect(forwarded('127.0.0.1:3001', 'attacker.example')).toBe(403);
    expect(forwarded('127.0.0.1:3001', 'localhost:3000')).toBeUndefined();
    expect(forwarded('127.0.0.1:3001', 'finch.example', ['finch.example'])).toBeUndefined();
    // One after another: each of them.
    expect(forwarded('127.0.0.1:3001', 'localhost:3000, attacker.example')).toBe(403);
    expect(forwarded('127.0.0.1:3001', '')).toBeUndefined();
  });

  test('a page cannot name a good one itself to hide its own', () => {
    expect(forwarded('attacker.example', 'localhost:3000')).toBe(403);
  });

  test('Tailscale Serve names the same host in both', () => {
    expect(forwarded('mac.tail1234.ts.net:8443', 'mac.tail1234.ts.net:8443')).toBeUndefined();
  });
});

describe('isAllowedHost', () => {
  test.each([
    'localhost:3000',
    'localhost',
    'app.localhost',
    '127.0.0.1:3001',
    '192.168.50.20:3000',
    '[::1]:3000',
    'blackmount8s-mac-mini',
    'mac-mini.local',
    'host.tailfc8710.ts.net',
    'LOCALHOST:3000',
    'host.tailfc8710.ts.net.',
  ])('allows %s', (host) => {
    expect(isAllowedHost(host)).toBe(true);
  });

  test.each(['attacker.example', 'evil.com:3000', 'ts.net.evil.com', 'local.evil.com', '127.0.0.1.nip.io'])(
    'refuses %s',
    (host) => {
      expect(isAllowedHost(host)).toBe(false);
    },
  );

  test('extra entries match exactly, or as a suffix with a leading dot', () => {
    expect(isAllowedHost('finch.example.com', ['finch.example.com'])).toBe(true);
    expect(isAllowedHost('other.example.com', ['finch.example.com'])).toBe(false);
    expect(isAllowedHost('nas.home.arpa:8080', ['.home.arpa'])).toBe(true);
    expect(isAllowedHost('home.arpa.evil.com', ['.home.arpa'])).toBe(false);
  });

  test('a missing Host header is not a browser, so it is not refused', () => {
    expect(isAllowedHost(null)).toBe(true);
  });
});
