/**
 * The whole game server in one Durable Object: the same RoomManager, Room and connection handler
 * the Node server runs, fed by Cloudflare WebSockets instead of `ws`.
 *
 * Why one object for everything rather than one per room: a socket has to be routed when it
 * connects, but it only says which room it wants in its first message. One object also keeps the
 * Free plan safe by construction: a single object can be awake at most 24 hours a day, which is
 * under the plan's daily Durable Object duration allowance, so the game can never run out of it.
 *
 * Sockets use the plain accept() API, not hibernation: rooms and their turn timers live in memory,
 * so the object must stay loaded while anyone is connected — which is what accept() does.
 */
import { DurableObject } from 'cloudflare:workers';
import { RoomManager } from '../../server/src/rooms/RoomManager.js';
import { handleConnection } from '../../server/src/ws/connection.js';
import { renderStatsPage } from '../../server/src/stats/page.js';
import {
  onCountersChanged,
  readCounters,
  restoreCounters,
  type Counters,
} from '../../server/src/stats/counters.js';
import type { Env } from './worker.js';

/** Same cap the Node server set on `ws`: nothing in this protocol comes close. */
const MAX_MESSAGE_BYTES = 64 * 1024;
/** Counters are saved at most this often while games are being played. */
const SAVE_DELAY_MS = 5_000;

export class GameServer extends DurableObject<Env> {
  private rooms = new RoomManager();
  private openSockets = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Counters outlive the object being unloaded between players (the Node server lost them on
    // every deploy).
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<Counters>('counters');
      if (saved) restoreCounters(saved);
    });
    onCountersChanged(() => this.scheduleSave());
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.ctx.storage.put('counters', readCounters()).catch((err) => {
        console.error('[stats] save failed:', err);
      });
    }, SAVE_DELAY_MS);
  }

  async fetch(_request: Request): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    this.openSockets++;

    const conn = handleConnection(server, this.rooms);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      this.openSockets--;
      conn.onClose();
    };

    server.addEventListener('message', (event) => {
      const data = event.data;
      if (typeof data !== 'string') return; // the protocol is JSON text only
      if (data.length > MAX_MESSAGE_BYTES) {
        server.close(1009, 'message too big');
        return close();
      }
      conn.onMessage(data);
    });
    server.addEventListener('close', (event) => {
      close();
      // Completes the closing handshake; a no-op if this side already closed.
      try {
        server.close(event.code === 1005 ? 1000 : event.code, 'closing');
      } catch {
        // already closed
      }
    });
    server.addEventListener('error', (event) => {
      console.error('[ws] socket error:', event);
      close();
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  /** Called over RPC by the Worker, after it has checked the password. */
  statsPage(clarityId: string | undefined): string {
    return renderStatsPage(this.rooms.liveSnapshot(this.openSockets), clarityId);
  }
}
