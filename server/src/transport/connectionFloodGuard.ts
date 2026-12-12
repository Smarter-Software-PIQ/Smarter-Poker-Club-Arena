import type { WebSocket, WebSocketServer } from 'ws';
import type { IncomingMessage } from 'node:http';
import {
  handOffUpgrade,
  refuseUpgradeWithStatus,
  type UpgradeSocket,
} from './upgradeSocketGuard.js';

/* ═══ CONNECTION FLOOD GUARD (security swarm, 2026-12-11) ═══════════════════

   engine.smarter.poker is the engine's own Caddy with nothing in front of it.
   Before this guard the engine bounded a socket once it existed (a per-socket
   message rate, a frame size cap, MAX_SOCKETS_PER_USER) but nothing bounded
   how often a stranger could ASK for one. Every upgrade attempt that carried
   any string as a token cost a GoTrue round trip, and a valid one a table
   access read too: one address could turn its own bandwidth into our auth and
   database load, and hold as many raw sockets open as it liked.

   Three limits, all far above real use, all refusing the ARRIVING socket and
   never an existing one (an existing socket may be carrying a hand):

     - attempts per address per minute   (checked BEFORE the token is verified)
     - sockets held open per address     (checked BEFORE the token is verified)
     - attempts per account per minute   (checked right after the token)

   Real peaks, read on 2026-12-11 from the engine's own Prometheus (7 days) and
   Caddy's journal (48 h): at most 11 socket upgrades from one address in one
   minute, 35 across the whole engine in one minute, 8 humans seated at once,
   135 established TCP connections on the host. The values below are an order
   of magnitude above those and leave room for a venue full of players behind
   one NAT address.

   A refusal completes the handshake and closes 4429 ("slow down"), the code the
   client already answers by backing off - a pre-handshake status reaches the
   browser as 1006, which it retries at once (the 2026-09-03 lesson). Only an
   address far past the attempt limit is dropped with a bare 429 and no
   handshake, because answering a flood politely is itself the cost we are
   bounding.

   Every refusal is counted on /metrics, and a refusal wave is raised once as an
   operational alert (Production Alerts, never a phone) and resolved when it
   has been quiet for ten minutes. Addresses we could not learn (loopback,
   'unknown') are never limited by address, so a proxy misconfiguration can
   never lock the room out. */

/** Upgrade attempts one address may make per minute before it is told to slow down. */
export const ATTEMPTS_PER_ADDRESS_PER_MINUTE = 120;
/** Past this many attempts in the same minute the address is dropped without a handshake. */
export const HARD_DROP_ATTEMPTS_PER_ADDRESS_PER_MINUTE = ATTEMPTS_PER_ADDRESS_PER_MINUTE * 4;
/** Sockets (upgrading or open, all engine socket paths together) one address may hold. */
export const SOCKETS_PER_ADDRESS = 100;
/** Upgrade attempts one signed-in account may make per minute. */
export const ATTEMPTS_PER_ACCOUNT_PER_MINUTE = 60;

/** Refusals inside ALERT_WINDOW_MS that make a wave worth an operational alert. */
export const ALERT_REFUSALS_IN_WINDOW = 200;
/** Or this many distinct addresses/accounts refused inside the window. */
export const ALERT_DISTINCT_SOURCES_IN_WINDOW = 10;
export const ALERT_WINDOW_MS = 5 * 60_000;
/** The alert resolves once no refusal has happened for this long. */
export const ALERT_QUIET_MS = 10 * 60_000;

const WINDOW_MS = 60_000;
/** Bound on the per-source bookkeeping, so a spray of addresses cannot grow memory without limit. */
const MAX_TRACKED_SOURCES = 50_000;

export const CLOSE_FLOOD_LIMITED = 4429;

export type FloodLimit = 'address_attempts' | 'address_sockets' | 'account_attempts';
export type FloodPath = 'table' | 'multi' | 'channel';

export type FloodVerdict =
  | { admitted: true }
  | { admitted: false; limit: FloodLimit; hardDrop: boolean };

interface Window {
  start: number;
  count: number;
}

export interface FloodAlertSink {
  raise(input: {
    alertname: string;
    severity: 'warning';
    component: string;
    summary: string;
    description: string;
    labels: Record<string, string>;
  }): void;
  resolve(alertname: string, component: string, summary: string): void;
}

export const FLOOD_ALERT_NAME = 'ClubArenaEngineConnectionFlood';
const FLOOD_ALERT_COMPONENT = 'engine-websocket';

const LOOPBACK_OR_UNKNOWN = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'unknown', '']);

/**
 * Canonicalises an address so whitespace, IPv6 casing, and IPv4-mapped IPv6
 * (`::ffff:203.0.113.7` vs `203.0.113.7`) share one bucket, and returns null
 * for loopback or unknown placeholders.
 */
function normalizeAddress(ip: string | null | undefined): string | null {
  if (typeof ip !== 'string') return null;
  let norm = ip.trim().toLowerCase();
  if (LOOPBACK_OR_UNKNOWN.has(norm)) return null;
  if (norm.startsWith('::ffff:')) {
    norm = norm.slice('::ffff:'.length);
    if (LOOPBACK_OR_UNKNOWN.has(norm)) return null;
  }
  return norm;
}

export class ConnectionFloodGuard {
  private readonly addressAttempts = new Map<string, Window>();
  private readonly accountAttempts = new Map<string, Window>();
  private readonly addressSockets = new Map<string, number>();
  private readonly refusedTotal = new Map<string, number>();
  /** Timestamps and sources of recent refusals, for the alert window. */
  private recent: Array<{ at: number; source: string }> = [];
  private alertFiring = false;
  private lastRefusalAt = 0;

  constructor(
    private readonly now: () => number = Date.now,
    private alertSink: FloodAlertSink | null = null
  ) {}

  setAlertSink(sink: FloodAlertSink | null): void {
    this.alertSink = sink;
  }

  /**
   * Called once per upgrade on a path this engine serves, before any token is
   * verified. When admitted, the socket is counted against its address until it
   * closes, whatever happens to it next.
   */
  admitAddress(
    ip: string | null | undefined,
    socket: UpgradeSocket,
    path: FloodPath
  ): FloodVerdict {
    const addr = normalizeAddress(ip);
    if (!addr) return { admitted: true };
    const attempts = this.bump(this.addressAttempts, addr);
    if (attempts > ATTEMPTS_PER_ADDRESS_PER_MINUTE) {
      const hardDrop = attempts > HARD_DROP_ATTEMPTS_PER_ADDRESS_PER_MINUTE;
      this.recordRefusal('address_attempts', path, `ip:${addr}`);
      return { admitted: false, limit: 'address_attempts', hardDrop };
    }
    const held = this.addressSockets.get(addr) ?? 0;
    if (held >= SOCKETS_PER_ADDRESS) {
      this.recordRefusal('address_sockets', path, `ip:${addr}`);
      return { admitted: false, limit: 'address_sockets', hardDrop: false };
    }
    // A socket that is already gone emits nothing more: never count it or attach a listener.
    if (socket.destroyed) return { admitted: true };
    this.addressSockets.set(addr, held + 1);
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      const n = (this.addressSockets.get(addr) ?? 1) - 1;
      if (n <= 0) this.addressSockets.delete(addr);
      else this.addressSockets.set(addr, n);
    };
    socket.once('close', release);
    return { admitted: true };
  }

  /** Called once per upgrade right after the token resolved to an account. */
  admitAccount(userId: string, path: FloodPath): FloodVerdict {
    const attempts = this.bump(this.accountAttempts, userId);
    if (attempts > ATTEMPTS_PER_ACCOUNT_PER_MINUTE) {
      this.recordRefusal('account_attempts', path, `user:${userId}`);
      return { admitted: false, limit: 'account_attempts', hardDrop: false };
    }
    return { admitted: true };
  }

  /** Sockets currently counted against one address (tests and diagnostics). */
  socketsHeldByAddress(ip: string): number {
    const addr = normalizeAddress(ip);
    return addr ? (this.addressSockets.get(addr) ?? 0) : 0;
  }

  /**
   * Re-evaluates the alert. Called on every refusal and by the periodic
   * sweep, so a wave that stops still resolves.
   */
  evaluateAlert(): void {
    const now = this.now();
    this.recent = this.recent.filter((r) => now - r.at <= ALERT_WINDOW_MS);
    const distinct = new Set(this.recent.map((r) => r.source)).size;
    const wave =
      this.recent.length >= ALERT_REFUSALS_IN_WINDOW ||
      distinct >= ALERT_DISTINCT_SOURCES_IN_WINDOW;
    if (wave && !this.alertFiring) {
      this.alertFiring = true;
      this.alertSink?.raise({
        alertname: FLOOD_ALERT_NAME,
        severity: 'warning',
        component: FLOOD_ALERT_COMPONENT,
        summary: `Engine refused ${this.recent.length} socket attempts from ${distinct} sources in 5 minutes`,
        description:
          'The connection flood guard is refusing WebSocket upgrades at scale (limits far above real use). ' +
          'Read poker_ws_flood_refused_total by limit and path. Existing sockets and seated players are never ' +
          'dropped by this guard. Runbook: docs/security/engine-flood-protection.md.',
        labels: {
          refusals_5m: String(this.recent.length),
          distinct_sources_5m: String(distinct),
        },
      });
    } else if (this.alertFiring && now - this.lastRefusalAt >= ALERT_QUIET_MS) {
      this.alertFiring = false;
      this.alertSink?.resolve(
        FLOOD_ALERT_NAME,
        FLOOD_ALERT_COMPONENT,
        'No socket refused by the flood guard for 10 minutes'
      );
    }
  }

  /** Drops expired windows. Called by the periodic sweep. */
  prune(): void {
    const now = this.now();
    for (const map of [this.addressAttempts, this.accountAttempts]) {
      for (const [key, w] of map) if (now - w.start >= WINDOW_MS) map.delete(key);
    }
  }

  alertIsFiring(): boolean {
    return this.alertFiring;
  }

  prometheusLines(): string[] {
    const lines = [
      '# HELP poker_ws_flood_refused_total WebSocket upgrades refused by the connection flood guard, by limit and socket path. Zero in normal play',
      '# TYPE poker_ws_flood_refused_total counter',
    ];
    for (const limit of ['address_attempts', 'address_sockets', 'account_attempts'] as const) {
      for (const path of ['table', 'multi', 'channel'] as const) {
        lines.push(
          `poker_ws_flood_refused_total{limit="${limit}",path="${path}"} ${this.refusedTotal.get(`${limit}|${path}`) ?? 0}`
        );
      }
    }
    lines.push(
      '# HELP poker_ws_flood_addresses_tracked Client addresses currently holding at least one engine socket',
      '# TYPE poker_ws_flood_addresses_tracked gauge',
      `poker_ws_flood_addresses_tracked ${this.addressSockets.size}`,
      '# HELP poker_ws_flood_alert_firing 1 while the connection flood alert is raised',
      '# TYPE poker_ws_flood_alert_firing gauge',
      `poker_ws_flood_alert_firing ${this.alertFiring ? 1 : 0}`
    );
    return lines;
  }

  private bump(map: Map<string, Window>, key: string): number {
    const now = this.now();
    let w = map.get(key);
    if (!w || now - w.start >= WINDOW_MS) {
      if (w) {
        // Delete before re-inserting so Map iteration order strictly reflects
        // window start time and evictOldest() never evicts a freshly-reset key.
        map.delete(key);
      } else if (map.size >= MAX_TRACKED_SOURCES) {
        this.evictOldest(map);
      }
      w = { start: now, count: 0 };
      map.set(key, w);
    }
    w.count++;
    return w.count;
  }

  private evictOldest(map: Map<string, Window>): void {
    // Map iteration is insertion order: the first key is the oldest window.
    const first = map.keys().next();
    if (!first.done) map.delete(first.value);
  }

  private recordRefusal(limit: FloodLimit, path: FloodPath, source: string): void {
    const key = `${limit}|${path}`;
    this.refusedTotal.set(key, (this.refusedTotal.get(key) ?? 0) + 1);
    const now = this.now();
    this.lastRefusalAt = now;
    // While an alert is already firing, lastRefusalAt keeps it alive and no
    // per-refusal scan over recent[] is needed (avoids O(N) GC churn under flood).
    if (this.alertFiring) return;
    this.recent.push({ at: now, source });
    // The alert window needs at most this many entries to decide.
    if (this.recent.length > ALERT_REFUSALS_IN_WINDOW * 4) {
      this.recent = this.recent.slice(-ALERT_REFUSALS_IN_WINDOW * 2);
    }
    this.evaluateAlert();
  }
}

/** The one guard every engine socket path shares. */
export const connectionFloodGuard = new ConnectionFloodGuard();

let sweepTimer: ReturnType<typeof setInterval> | null = null;

/** Starts the periodic prune/alert sweep once; the timer never holds the process open. */
export function startConnectionFloodSweep(
  guard: ConnectionFloodGuard = connectionFloodGuard
): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    guard.prune();
    guard.evaluateAlert();
  }, WINDOW_MS);
  sweepTimer.unref?.();
}

export function stopConnectionFloodSweep(): void {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
}

/**
 * Write the refusal. Normally the handshake is completed and the socket closed
 * 4429 with a reason the client can read, so its reconnect ladder backs off; an
 * address far past the limit is dropped with a bare 429 instead.
 */
export function refuseFlood(
  wss: WebSocketServer,
  req: IncomingMessage,
  socket: UpgradeSocket,
  head: Buffer,
  verdict: Extract<FloodVerdict, { admitted: false }>,
  release?: () => void
): void {
  if (verdict.hardDrop) {
    // The pre-handshake error guard stays attached: the write below can meet
    // a reset peer, and the socket is destroyed right after it anyway.
    refuseUpgradeWithStatus(
      socket,
      'HTTP/1.1 429 Too Many Requests\r\nRetry-After: 60\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'
    );
    return;
  }
  handOffUpgrade(
    wss,
    req,
    socket,
    head,
    (ws: WebSocket) => {
      try {
        ws.close(CLOSE_FLOOD_LIMITED, `flood:${verdict.limit}`);
      } catch {
        ws.terminate();
      }
    },
    release
  );
}
