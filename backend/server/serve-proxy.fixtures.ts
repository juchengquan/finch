// Stands in for Tailscale Serve in tests: one address in front of both programs, by path. It
// does what Serve's own code does with a request (tailscale/ipn/ipnlocal/serve.go:
// getServeHandler, serveWebHandler, reverseProxy.ServeHTTP, addProxyForwardedHeaders):
//
// - the longest mount that is the path, or a folder of it, takes the request;
// - the mount is cut off the path, and what is left goes behind the target's own path;
// - Host stays the browser's, and X-Forwarded-Host, -Proto and -For are set over what came;
// - a target that isn't there is a 502 with no body.

import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** What `path` is asked of, and where; null when no mount has it. */
export function routed(mounts: Record<string, string>, path: string): { target: URL; path: string } | null {
  const [pathname] = path.split('?', 1);
  const query = path.slice(pathname.length);
  // Matched as cleaned: one slash between segments, none at the end.
  let at = pathname.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1');
  while (!(at in mounts)) {
    if (at === '/') return null;
    at = at.slice(0, at.lastIndexOf('/')) || '/';
  }
  const target = new URL(mounts[at]);
  const mount = at === '/' ? '' : at;
  // But cut off as it came.
  if (!pathname.startsWith(mount)) return null;
  const rest = pathname.slice(mount.length);
  const own = target.pathname.replace(/\/$/, '');
  return { target, path: (rest === '' ? own || '/' : own + (rest.startsWith('/') ? rest : `/${rest}`)) + query };
}

export interface ServeProxy {
  port: number;
  stop(): Promise<void>;
}

/** Listens on this machine, and passes on by `mounts`: path to `http://127.0.0.1:port[/path]`. */
export async function serveProxy(mounts: Record<string, string>, port = 0): Promise<ServeProxy> {
  const server = http.createServer((req, res) => {
    const to = routed(mounts, req.url ?? '/');
    if (!to) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404 page not found\n');
      return;
    }
    const headers = {
      ...req.headers,
      'x-forwarded-host': req.headers.host ?? '',
      'x-forwarded-proto': 'https',
      'x-forwarded-for': '100.64.0.1',
    };
    const out = http.request({ host: to.target.hostname, port: to.target.port, method: req.method, path: to.path, headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
      answer.pipe(res);
      answer.on('error', () => res.destroy());
    });
    out.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    res.on('close', () => out.destroy());
    req.pipe(out);
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  return {
    port: (server.address() as AddressInfo).port,
    stop: () => new Promise((done) => {
      server.close(() => done());
      server.closeAllConnections();
    }),
  };
}
