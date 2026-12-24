import path from "node:path";
import type { NextConfig } from "next";
import { CONFIGURED_BASE_PATH } from "../shared/base-path";
import { uploadCapMb } from "../shared/upload-cap";

const isDev = process.env.NODE_ENV === 'development';

// shared/ is beside this folder, and the packages are installed at the repository
// root: Next compiles, and traces for the build, from there.
const repositoryRoot = path.join(__dirname, '..');

const nextConfig: NextConfig = {
  allowedDevOrigins: ['192.168.50.*', '*.local', 'blackmount8s-mac-mini.tailfc8710.ts.net'],
  basePath: isDev ? '' : CONFIGURED_BASE_PATH,
  turbopack: { root: repositoryRoot },
  outputFileTracingRoot: repositoryRoot,
  outputFileTracingExcludes: { '/*': ['./next.config.ts'] },
  // For `bun run check:build`, which reads from the maps what the browser's code is made of.
  productionBrowserSourceMaps: process.env.FINCH_CHECK_BUILD === '1',
};

// In development /api is passed on to the backend that `bun dev` starts beside this
// (scripts/dev.ts), which names its port. In production Tailscale Serve does it
// (README.md), and Next.js never sees /api.
const backendPort = isDev ? process.env.FINCH_PORT : undefined;
if (backendPort) {
  nextConfig.rewrites = async () => [{ source: '/api/:path*', destination: `http://127.0.0.1:${backendPort}/api/:path*` }];
  nextConfig.experimental = {
    // Next holds a request's body for proxy.ts, 10 MB of it unless told otherwise, and
    // would pass on only that much of a larger upload.
    proxyClientMaxBodySize: `${uploadCapMb()}mb`,
    // And gives up on an answer after 30 s of silence. A save or a report may take longer,
    // and finch itself sets no limit for those (lib/reach.ts).
    proxyTimeout: 60 * 60 * 1000,
  };
}

export default nextConfig;
