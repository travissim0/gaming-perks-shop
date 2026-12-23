import type { NextRequest } from 'next/server';

/**
 * Public origin of the current request, e.g. https://www.freeinf.org.
 *
 * `request.nextUrl.origin` is the address the Node server listens on when the site runs
 * behind nginx (http://localhost:3000), so OAuth return links built from it break. nginx
 * and Vercel both pass the real Host header and x-forwarded-proto.
 */
export function requestOrigin(request: NextRequest): string {
  const host = request.headers.get('host');
  if (!host) return request.nextUrl.origin;
  const proto =
    request.headers.get('x-forwarded-proto')?.split(',')[0].trim() ||
    request.nextUrl.protocol.replace(':', '');
  return `${proto}://${host}`;
}
