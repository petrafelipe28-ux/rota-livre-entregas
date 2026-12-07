import { NextResponse, type NextRequest } from 'next/server';
import { mapTileSource } from './lib/map-config';
import { selectsGuarulhos } from './lib/guarulhos-pilot';

export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const demo = request.nextUrl.pathname === '/demo' || request.nextUrl.pathname.startsWith('/demo/');
  const pilot = request.nextUrl.pathname === '/demo' && selectsGuarulhos(request.nextUrl.searchParams.get('mapa'));
  const dev = process.env.NODE_ENV === 'development';
  const connections = dev || !demo || pilot ? ["'self'"] : ["'none'"];
  const images = ["'self'", 'data:', 'blob:'];
  if (!demo) {
    const supabase = secureOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL, dev);
    if (supabase) connections.push(supabase);
    const tiles = mapTileSource(process.env.NEXT_PUBLIC_MAP_TILES_URL);
    if (tiles) images.push(tiles.origin);
  }
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    dev ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    `connect-src ${connections.join(' ')}`,
    ...(pilot ? ["worker-src 'self' blob:"] : []),
    `img-src ${images.join(' ')}`,
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ');
  const headers = new Headers(request.headers);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

function secureOrigin(value: string | undefined, dev: boolean) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.username || url.password) return undefined;
    if (url.protocol === 'https:') return url.origin;
    if (dev && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      return url.origin;
  } catch {
    return undefined;
  }
}

export const config = {
  matcher: ['/', '/recuperar-senha', '/redefinir-senha', '/demo/:path*'],
};
