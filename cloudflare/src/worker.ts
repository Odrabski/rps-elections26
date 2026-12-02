/**
 * Cloudflare entry point. Static files never reach this code (see wrangler.jsonc's
 * run_worker_first); only the WebSocket endpoint and the stats page do.
 */
import { GameServer } from './GameServer.js';

export { GameServer };

export interface Env {
  ASSETS: Fetcher;
  GAME: DurableObjectNamespace<GameServer>;
  VITE_CLARITY_ID?: string;
  STATS_USER?: string;
  STATS_PASSWORD?: string;
}

/** Every room lives in this one object, so players are always in the same place as each other. */
const gameServer = (env: Env) => env.GAME.get(env.GAME.idFromName('global'));

const encoder = new TextEncoder();

function authorized(header: string | null, env: Env): boolean {
  if (!env.STATS_PASSWORD || !header?.startsWith('Basic ')) return false;
  let decoded: string;
  try {
    decoded = new TextDecoder().decode(Uint8Array.from(atob(header.slice(6)), (c) => c.charCodeAt(0)));
  } catch {
    return false;
  }
  const got = encoder.encode(decoded);
  const expected = encoder.encode(`${env.STATS_USER ?? 'omri'}:${env.STATS_PASSWORD}`);
  // Constant time, and only once the lengths match: timingSafeEqual throws on a mismatch.
  return got.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(got, expected);
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === '/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected a WebSocket upgrade', { status: 426 });
      }
      return gameServer(env).fetch(request);
    }

    if (pathname === '/stats' && env.STATS_PASSWORD) {
      if (!authorized(request.headers.get('Authorization'), env)) {
        return new Response('נדרשת סיסמה', {
          status: 401,
          headers: {
            'WWW-Authenticate': 'Basic realm="stats", charset="UTF-8"',
            'content-type': 'text/plain; charset=utf-8',
          },
        });
      }
      const html = await gameServer(env).statsPage(env.VITE_CLARITY_ID);
      return new Response(html, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    // /stats with no password set: the route doesn't exist, so serve the app like any unknown path.
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
