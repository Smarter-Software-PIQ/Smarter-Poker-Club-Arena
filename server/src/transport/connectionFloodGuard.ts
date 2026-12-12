import { isIP } from 'node:net';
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
/**
 * Sockets (upgrading or open, all engine socket paths together) one address may hold.
 * Sized for venue/CGNAT density (e.g. 50 4-tabling players holding table + channel
 * sockets behind one NAT IPv4) while staying well below abuse flood levels.
 */
export const SOCKETS_PER_ADDRESS = 250;
/** Upgrade attempts one signed-in account may make per minute. */
export const ATTEMPTS_PER_ACCOUNT_PER_MINUTE = 60;
/**
 * Post-boot cutover grace window (ms): during the first 90s after process boot,
 * attempt caps are multiplied by `BOOT_GRACE_ATTEMPT_MULTIPLIER` so legitimate
 * players reconnecting across an announced cutover behind one venue/CGNAT IP do
 * not trip 4429/429 while tournament tables finish resuming.
 */
export const BOOT_GRACE_WINDOW_MS = 90_000;
/** Attempt-limit multiplier applied during `BOOT_GRACE_WINDOW_MS`. */
export const BOOT_GRACE_ATTEMPT_MULTIPLIER = 3;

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

export interface ConnectionFloodGuardOptions {
  /**
   * Epoch ms until which attempt caps use `bootGraceMultiplier`.
   * Defaults to `now() + BOOT_GRACE_WINDOW_MS`; pass `0` to disable boot grace.
   */
  bootGraceUntil?: number;
  /** Attempt-limit multiplier while inside the boot grace window (default 3). */
  bootGraceMultiplier?: number;
}

const IPV4_WITH_PORT_RE = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/;

function stripAddressDecorations(raw: string): string {
  let s = raw.trim().toLowerCase();
  if (s.startsWith('[')) {
    const closeIdx = s.indexOf(']');
    if (closeIdx > 1) {
      const rest = s.slice(closeIdx + 1);
      if (rest === '' || /^:\d+$/.test(rest)) {
        s = s.slice(1, closeIdx);
      }
    }
  } else {
    const v4Port = IPV4_WITH_PORT_RE.exec(s);
    if (v4Port) s = v4Port[1]!;
  }
  const zoneIdx = s.indexOf('%');
  if (zoneIdx !== -1) s = s.slice(0, zoneIdx);
  return s;
}

function parseIpv6Groups(raw: string): number[] | null {
  let normalized = raw;
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4Part = normalized.slice(lastColon + 1);
    if (isIP(v4Part) !== 4) return null;
    const octets = v4Part.split('.').map(Number);
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  let parts: string[];
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves[1] ? halves[1].split(':') : [];
    const missing = 8 - left.length - right.length;
    if (missing < 0) return null;
    parts = [...left, ...Array<string>(missing).fill('0'), ...right];
  } else {
    parts = normalized.split(':');
    if (parts.length !== 8) return null;
  }
  const groups: number[] = [];
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

/** RFC 5952 canonical lowercase compressed IPv6 string from 8 16-bit groups. */
function formatIpv6Groups(groups: readonly number[]): string {
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart === -1) {
        curStart = i;
        curLen = 1;
      } else {
        curLen++;
      }
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    return groups.map((g) => g.toString(16)).join(':');
  }
  const left = groups
    .slice(0, bestStart)
    .map((g) => g.toString(16))
    .join(':');
  const right = groups
    .slice(bestStart + bestLen)
    .map((g) => g.toString(16))
    .join(':');
  return `${left}::${right}`;
}

function unwrapIpv4Mapped(groups: readonly number[]): [number, number, number, number] | null {
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return [
      (groups[6]! >> 8) & 0xff,
      groups[6]! & 0xff,
      (groups[7]! >> 8) & 0xff,
      groups[7]! & 0xff,
    ];
  }
  return null;
}

/**
 * Structurally checks whether an address string resolves to IPv4 loopback
 * (`127.0.0.0/8`), IPv6 loopback (`::1`), or IPv4-mapped loopback in either
 * dotted (`::ffff:127.0.0.1`) or hex (`::ffff:7f00:1`) notation, including
 * bracketed `[::1]:port` and zone-qualified forms.
 */
export function isLoopbackAddress(ip: string | null | undefined): boolean {
  if (typeof ip !== 'string') return false;
  const cleaned = stripAddressDecorations(ip);
  if (!cleaned) return false;
  const family = isIP(cleaned);
  if (family === 4) {
    return Number(cleaned.split('.')[0]) === 127;
  }
  if (family === 6) {
    const groups = parseIpv6Groups(cleaned);
    if (!groups) return false;
    const mapped = unwrapIpv4Mapped(groups);
    if (mapped) return mapped[0] === 127;
    return (
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0 &&
      groups[6] === 0 &&
      groups[7] === 1
    );
  }
  return false;
}

/**
 * Structurally canonicalises an IP address for flood bucketing:
 * - strips whitespace, brackets, port, and IPv6 zone IDs (`%eth0`);
 * - unwraps both dotted (`::ffff:203.0.113.7`) and hex (`::ffff:cb00:7107`)
 *   IPv4-mapped IPv6 addresses to canonical IPv4;
 * - returns null for loopback (checked POST-parse, including `::ffff:7f00:1`
 *   and `0:0:0:0:0:0:0:1`), unspecified (`::` / `0.0.0.0`), or `unknown`;
 * - canonicalises compressed/expanded IPv6 and buckets global/ULA IPv6 to `/64`
 *   so `/128` host-bit rotation shares one bucket.
 */
export function normalizeAddress(ip: string | null | undefined): string | null {
  if (typeof ip !== 'string') return null;
  const cleaned = stripAddressDecorations(ip);
  if (!cleaned || cleaned === 'unknown') return null;

  const family = isIP(cleaned);
  if (family === 4) {
    const octets = cleaned.split('.').map(Number);
    if (octets[0] === 127) return null;
    if (octets[0] === 0 && octets[1] === 0 && octets[2] === 0 && octets[3] === 0) return null;
    return `${octets[0]}.${octets[1]}.${octets[2]}.${octets[3]}`;
  }
  if (family === 6) {
    const groups = parseIpv6Groups(cleaned);
    if (!groups) return cleaned;
    const mapped = unwrapIpv4Mapped(groups);
    if (mapped) {
      if (mapped[0] === 127) return null;
      if (mapped[0] === 0 && mapped[1] === 0 && mapped[2] === 0 && mapped[3] === 0) return null;
      return `${mapped[0]}.${mapped[1]}.${mapped[2]}.${mapped[3]}`;
    }
    const allZero = groups.every((g) => g === 0);
    if (allZero) return null;
    const isV6Loopback =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0 &&
      groups[6] === 0 &&
      groups[7] === 1;
    if (isV6Loopback) return null;
    // Link-local (fe80::/10) keeps canonical host form (zone ID already stripped);
    // global unicast and ULA IPv6 are bucketed by their /64 prefix to prevent
    // /128 host-bit rotation from bypassing rate/socket limits.
    const isLinkLocal = (groups[0]! & 0xffc0) === 0xfe80;
    const isMulticast = (groups[0]! & 0xff00) === 0xff00;
    if (isLinkLocal || isMulticast) {
      return formatIpv6Groups(groups);
    }
    return `${formatIpv6Groups([groups[0]!, groups[1]!, groups[2]!, groups[3]!, 0, 0, 0, 0])}/64`;
  }
  return cleaned;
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
  private readonly bootGraceUntil: number;
  private readonly bootGraceMultiplier: number;

  constructor(
    private readonly now: () => number = Date.now,
    private alertSink: FloodAlertSink | null = null,
    options?: ConnectionFloodGuardOptions
  ) {
    this.bootGraceUntil =
      options?.bootGraceUntil !== undefined
        ? options.bootGraceUntil
        : this.now() + BOOT_GRACE_WINDOW_MS;
    const mult = options?.bootGraceMultiplier ?? BOOT_GRACE_ATTEMPT_MULTIPLIER;
    this.bootGraceMultiplier =
      Number.isFinite(mult) && mult >= 1 ? mult : BOOT_GRACE_ATTEMPT_MULTIPLIER;
  }

  setAlertSink(sink: FloodAlertSink | null): void {
    this.alertSink = sink;
  }

  /** True while the post-boot cutover reconnect grace multiplier is active. */
  isInBootGrace(): boolean {
    return this.now() < this.bootGraceUntil;
  }

  private attemptMultiplier(): number {
    return this.isInBootGrace() ? this.bootGraceMultiplier : 1;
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
    const mult = this.attemptMultiplier();
    if (attempts > ATTEMPTS_PER_ADDRESS_PER_MINUTE * mult) {
      const hardDrop = attempts > HARD_DROP_ATTEMPTS_PER_ADDRESS_PER_MINUTE * mult;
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
    if (attempts > ATTEMPTS_PER_ACCOUNT_PER_MINUTE * this.attemptMultiplier()) {
      this.recordRefusal('account_attempts', path, `user:${userId}`);
      return { admitted: false, limit: 'account_attempts', hardDrop: false };
    }
    return { admitted: true };
  }

  /**
   * Refund one account attempt charged in the current minute window when an
   * authorized viewer was rejected solely because a table is still booting /
   * resuming (HTTP 404 after `authorizeConnection` allowed the viewer).
   */
  refundAccountAttempt(userId: string): void {
    const w = this.accountAttempts.get(userId);
    if (!w) return;
    if (this.now() - w.start >= WINDOW_MS) {
      this.accountAttempts.delete(userId);
      return;
    }
    if (w.count > 1) {
      w.count--;
    } else {
      this.accountAttempts.delete(userId);
    }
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
