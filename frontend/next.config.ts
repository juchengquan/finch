import path from "node:path";
import type { NextConfig } from "next";
import { CONFIGURED_BASE_PATH } from "../shared/base-path";
import { uploadCapMb } from "../shared/upload-cap";

const isDev = process.env.NODE_ENV === 'development';

// backend/ and shared/ are beside this folder, and the packages are installed at
// the repository root: Next compiles, and traces for the build, from there.
const repositoryRoot = path.join(__dirname, '..');

const nextConfig: NextConfig = {
  allowedDevOrigins: ['192.168.50.*', '*.local', 'blackmount8s-mac-mini.tailfc8710.ts.net'],
  basePath: isDev ? '' : CONFIGURED_BASE_PATH,
  turbopack: { root: repositoryRoot },
  outputFileTracingRoot: repositoryRoot,
  outputFileTracingExcludes: { '/*': ['./next.config.ts'] },
  // The report route reads its font from disk at runtime (backend/report/font.ts),
  // so the file has to travel with the build.
  outputFileTracingIncludes: { '/api/export/report': ['../backend/report/fonts/*'] },
  experimental: {
    proxyClientMaxBodySize: `${uploadCapMb()}mb`,
  },
};

export default nextConfig;
