import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { CONFIGURED_BASE_PATH } from '@/shared/base-path';

const isDev = process.env.NODE_ENV === 'development';

// Production only: Tailscale Serve strips the /finch mount path before forwarding, so put
// the base path back for routing. The API isn't this server's: its checks of who asks are
// the backend's (backend/api-guard.ts).
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isDev || pathname.startsWith(CONFIGURED_BASE_PATH)) return NextResponse.next();

  const dest = CONFIGURED_BASE_PATH + (pathname === '/' ? '' : pathname);
  return NextResponse.rewrite(new URL(dest + request.nextUrl.search, request.url));
}
