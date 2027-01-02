/**
 * Supabase service-role client — env config + the one shared `supabase` instance.
 *
 * Split out of the 1,474-line `src/services/supabase.ts` module on 2026-08-08
 * (deploy tooling caps a single file at ~50 KB). This is a pure move: function
 * bodies are byte-identical to the original — the only edits are module
 * boundaries and the import of the shared client from `./client.js`.
 * `src/services/supabase.ts` remains as a barrel re-exporting every submodule,
 * so no import anywhere else in the codebase changed.
 *
 * Every other `src/services/supabase/*` submodule imports the client from
 * here, and nothing imports back from the barrel — that is what keeps the
 * module graph acyclic.
 */

import { inLoopSection } from '../../observability/loopSections.js';
import { resolveMaintenanceClientTimeoutMs } from '../maintenanceClientTimeout.js';
import { resolveClientTimeoutMs } from '../cashAccountingBatchBudget.js';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { reportError } from '../errorReporter.js';
import { stampOwnedDataActorHeaders } from './dataActorContext.js';
import {
  bindToProcessRoot,
  currentTournamentDataAuthority,
  currentTournamentIdOrNull,
  isCashCriticalDbScope,
} from './dataActorContext.js';
import { tournamentLaneCoordinator } from './tournamentLaneCoordinator.js';
import { bindRealtimeCallbacksToRegistration } from './realtimeCallbackContext.js';
import { observeFenceInResponse } from './tournamentManagerFence.js';
import { measureLightningFoldFetch } from '../../lightning/LightningFoldTiming.js';
import { recordDbAttemptFailure, recordDbResponseStatus } from './dbReplyMetrics.js';
import {
  askAgainWhenTheReplyIsLate,
  askAgainAtMs,
  isATablesOwnLoop,
  isRetryableSocketResetError,
  isSafeForSocketResetRetry,
  mayAskAgain,
  savedAnswer,
} from './lateReplyAskAgain.js';
import { askTheMoneyLane, moneyLaneTakes } from './moneyLane.js';
import { recordDbRpcAttempt } from '../../observability/engineInstruments.js';
import {
  DB_POOL_SIZE,
  classifyEventDbConcurrencyLane,
  eventDbAdmissionPriority,
  classifyEventDbFailure,
  classifyEventDbOutcome,
  eventDatabaseBulkhead,
  getEventDbPriorityOverride,
  type EventDbOutcome,
  type EventDbPermit,
} from './eventDatabaseBulkhead.js';
import { eventLoopStallClock } from './eventLoopStall.js';
import {
  backgroundDatabaseBulkhead,
  classifyServiceDbSource,
  currentBackgroundDbLaneSource,
  isInBackgroundDbLane,
  serviceReadBulkhead,
  type BackgroundDbPermit,
  type ServiceDbPermit,
} from './backgroundDatabaseBulkhead.js';
import {
  cashAndServiceDbMetrics,
  type CashAndServiceDbAttempt,
} from './cashAndServiceDbMetrics.js';

// ═══════════════════════════════════════════════════════════════════════════════
// CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════════

import { resolveSupabaseSecretKey } from '../../config/supabaseSecretKey.js';
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
const SUPABASE_PUBLISHABLE_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable__41LpJpzrfrb3hSUpEaYCA_tF53bBJx';
// This app's own named secret key (SUPABASE_SECRET_KEY) is preferred over the
// shared legacy service key (config/supabaseSecretKey.ts, 2026-12-11).
const SUPABASE_SERVICE_ROLE_KEY = resolveSupabaseSecretKey(process.env).key;

if (!SUPABASE_SERVICE_ROLE_KEY) {
  reportError(
    new Error('[Supabase] FATAL: SUPABASE_SERVICE_ROLE_KEY is not set!'),
    'Supabase.FATAL'
  );
  // Under the test runner the service-role key is intentionally absent (handlers
  // are exercised with mocked Supabase); exiting the process aborts the whole
  // suite. Only hard-exit in a real runtime.
  if (!process.env.VITEST) {
    process.exit(1);
  }
}

// createClient throws if the key is falsy; supply a harmless placeholder under
// the test runner so module import doesn't blow up before mocks are applied.
const EFFECTIVE_SERVICE_ROLE_KEY =
  SUPABASE_SERVICE_ROLE_KEY || (process.env.VITEST ? 'test-placeholder-key' : '');

// ═══════════════════════════════════════════════════════════════════════════════
// SERVICE ROLE CLIENT — Full DB access, bypasses RLS
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * 2026-08-15 FREEZE FIX. There was no fetch timeout anywhere in the server —
 * no AbortController, no Promise.race, nothing. The dealing loop awaits several
 * Supabase calls per hand (loadSeatedPlayers, refreshBlinds, postHandTasks,
 * recoverBustedSeatedHorses), so ONE hung socket stalled that table forever with
 * no error, no retry and nothing to observe. Ten tables dropping out inside a
 * 48-second window on 2026-08-15 is the signature of a degrading shared
 * transport, not ten independent logic bugs.
 *
 * A hard deadline turns a hung request into a rejection the loop's existing
 * catch can back off and retry on.
 */
const DB_TIMEOUT_MS = resolveClientTimeoutMs();
/* Maintenance boundary writers may legitimately wait behind a guarded entry
 * transaction for up to 30 seconds. They use a dedicated client whose HTTP
 * deadline is longer than the database function's 45-second hard ceiling;
 * widening the ordinary game-data client would let a hung hand stall longer. */
const MAINTENANCE_DB_TIMEOUT_MS = resolveMaintenanceClientTimeoutMs();
/* The horse fleet's SEEDING calls get their own, much shorter deadline.
 *
 * The 15-second default above is right for a hand in progress, where giving up
 * on a write is worse than waiting. Seeding is the opposite: a horse that
 * cannot take a seat in a few seconds simply takes one on the next cycle, and
 * nothing is lost by saying so early.
 *
 * Measured 2026-09-11. An uncontended atomic_table_buyin, timed in a
 * self-aborting probe against production, is 132 ms. Its recorded mean across
 * 9,767 calls in 44 hours is 1,336 ms with a 27.3-second maximum, so the
 * middle is fast and the tail is very long. The seeding loop is sequential by
 * construction - each seat updates the exposure and per-host body counts the
 * NEXT decision reads - so one call in that tail stalls every table behind it.
 * A single cycle on 2026-09-11 spent 33 of its 109 seconds on five buy-ins
 * that timed out 5.8 to 11.7 seconds apart, one after another.
 *
 * 5 seconds is 38x the uncontended cost. A call slower than that is abandoned,
 * the chair is freed, and the loop moves on - which is the path the code
 * already takes for a refused buy-in. Nothing is at risk that was not already:
 * the 15-second deadline abandoned the same way, less often, and a seat that
 * committed after the client gave up is read back as taken on the next cycle.
 */
const SEEDING_DB_TIMEOUT_MS = Number(process.env.SEEDING_SUPABASE_TIMEOUT_MS ?? 5_000);

/**
 * PERSISTENT HTTP/TLS KEEP-ALIVE POOL FOR SUPABASE (incident 1e532243 Phase 6).
 *
 * Node's default global undici dispatcher closes idle sockets after 4,000 ms.
 * Across 70+ concurrent engine connections to PostgREST, sockets go idle for
 * >4 s between hands/bursts, leaving ~210 sockets in TIME_WAIT and forcing
 * ~3.65 fresh TLS 1.3 handshakes/sec on the main thread (+22 ms RTT + OpenSSL
 * CPU per re-opened socket). Keeping warm sockets alive for 30 s (max 60 s)
 * across up to 128 connections eliminates TLS churn without adding any external
 * dependency.
 */
export const SUPABASE_KEEP_ALIVE_TIMEOUT_MS = 45_000;
export const SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS = 55_000;
export const SUPABASE_MAX_CONNECTIONS = 128;

type UndiciDispatcherCtor = new (opts: {
  keepAliveTimeout: number;
  keepAliveMaxTimeout: number;
  connections: number;
}) => unknown;

const UNDICI_GLOBAL_DISPATCHER_SYMBOL = Symbol.for('undici.globalDispatcher.1');

/**
 * A HEAD REQUEST KEEPS ITS SOCKET (2026-12-17).
 *
 * undici closes the connection after every HEAD request it sends
 * (client-h1.js sets kReset for HEAD, undici issue 258: "interop with
 * misbehaving servers that may send a body in the response"). Every
 * supabase-js count read, `.select(col, { count: 'exact', head: true })`, is
 * a HEAD, and the engine sends about 3,170 of them an hour (edge logs,
 * 2026-12-17 18:00-19:00 UTC: tournament_players 2,132, hand_history 483,
 * rake_records 200, wallet_transactions 129, ...). Each one threw its warm
 * socket away, so the next call on the pool paid a fresh TCP and TLS
 * handshake: about one a second all day, the churn incident 1e532243 Phase 6
 * set this pool up to end. It also made the boot warm-up's HEAD probes warm
 * nothing.
 *
 * Supabase answers through Cloudflare, which never sends a body on a HEAD
 * answer (RFC 9110 section 9.3.2), and undici already tells its parser that
 * an answer to HEAD has no body whatever its Content-Length says, so the
 * socket is safe to reuse. A request's own `reset` is applied after the HEAD
 * rule, so this pool sets `reset: false` on a HEAD that asks for nothing
 * else. Only this pool, only Supabase's origin, only HEAD; nothing about the
 * request or its answer changes. Pinned on the real undici pool by
 * theEngineStartsWarmAndNeverWaitsOnAColdDatabase.law.test.ts.
 */
interface UndiciDispatchOptions {
  method?: string;
  reset?: boolean | null;
}
type UndiciDispatcherBase = new (...args: never[]) => {
  dispatch(opts: UndiciDispatchOptions, handler: unknown): boolean;
};

export function keepSocketsAcrossHead(Base: UndiciDispatcherCtor): UndiciDispatcherCtor {
  const DispatcherBase = Base as unknown as UndiciDispatcherBase;
  class KeepSocketsAcrossHead extends DispatcherBase {
    override dispatch(opts: UndiciDispatchOptions, handler: unknown): boolean {
      if (opts && opts.method === 'HEAD' && opts.reset == null) {
        return super.dispatch({ ...opts, reset: false }, handler);
      }
      return super.dispatch(opts, handler);
    }
  }
  return KeepSocketsAcrossHead as unknown as UndiciDispatcherCtor;
}

export function createSupabaseKeepAliveDispatcher(
  globalObj: Record<PropertyKey, unknown> = globalThis as unknown as Record<PropertyKey, unknown>
): unknown | undefined {
  try {
    const existing = globalObj[UNDICI_GLOBAL_DISPATCHER_SYMBOL] as
      | { constructor?: unknown }
      | undefined;
    const ctor = existing?.constructor;
    if (typeof ctor !== 'function') return undefined;
    const KeepAcrossHead = keepSocketsAcrossHead(ctor as UndiciDispatcherCtor);
    return new KeepAcrossHead({
      keepAliveTimeout: SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
      keepAliveMaxTimeout: SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
      connections: SUPABASE_MAX_CONNECTIONS,
    });
  } catch {
    return undefined;
  }
}

let sharedSupabaseDispatcher: unknown | undefined;
let supabaseDispatcherAttempted = false;

export interface SupabaseKeepAlivePoolStats {
  connected: number;
  free: number;
  pending: number;
  queued: number;
  running: number;
  size: number;
}

export interface SupabaseKeepAliveStats {
  active: boolean;
  keepAliveTimeoutMs: number;
  keepAliveMaxTimeoutMs: number;
  maxConnections: number;
  origins: Record<string, SupabaseKeepAlivePoolStats>;
  totals: SupabaseKeepAlivePoolStats;
}

function readPoolStatsLike(value: unknown): SupabaseKeepAlivePoolStats | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const num = (k: string): number | null =>
    typeof v[k] === 'number' && Number.isFinite(v[k]) && (v[k] as number) >= 0
      ? (v[k] as number)
      : null;
  const connected = num('connected');
  const free = num('free');
  const pending = num('pending');
  const queued = num('queued');
  const running = num('running');
  const size = num('size');
  if (
    connected === null &&
    free === null &&
    pending === null &&
    queued === null &&
    running === null &&
    size === null
  ) {
    return null;
  }
  return {
    connected: connected ?? 0,
    free: free ?? 0,
    pending: pending ?? 0,
    queued: queued ?? 0,
    running: running ?? 0,
    size: size ?? 0,
  };
}

function readUndiciClientsMap(dispatcher: object): Map<unknown, unknown> | null {
  try {
    const clientsSymbol = Object.getOwnPropertySymbols(dispatcher).find(
      (sym) => sym.description === 'clients'
    );
    if (!clientsSymbol) return null;
    const value = (dispatcher as Record<PropertyKey, unknown>)[clientsSymbol];
    return value instanceof Map ? value : null;
  } catch {
    return null;
  }
}

/**
 * Safely read live HTTP/TLS keep-alive pool statistics from the shared undici
 * dispatcher for `/health` observability.
 *
 * Supports both undici v7+ (`dispatcher.stats`, Node 24+) and undici v6.x
 * (Node 22 production, where `Agent.prototype.stats` is undefined and per-origin
 * `Pool` instances live in the `Map<string, Pool>` stored under `Symbol(clients)`
 * with per-pool `pool.stats`). Always returns `{ active: true, ... }` once the
 * dispatcher is active even when no origin pools have been opened yet.
 */
export function getSupabaseKeepAliveStats(
  dispatcherOverride?: unknown
): SupabaseKeepAliveStats | null {
  const dispatcher = (
    dispatcherOverride !== undefined ? dispatcherOverride : sharedSupabaseDispatcher
  ) as { stats?: unknown } | undefined;
  if (!dispatcher || typeof dispatcher !== 'object') return null;
  const origins: Record<string, SupabaseKeepAlivePoolStats> = {};
  const totals: SupabaseKeepAlivePoolStats = {
    connected: 0,
    free: 0,
    pending: 0,
    queued: 0,
    running: 0,
    size: 0,
  };
  const addOrigin = (origin: string, parsed: SupabaseKeepAlivePoolStats): void => {
    origins[origin] = parsed;
    totals.connected += parsed.connected;
    totals.free += parsed.free;
    totals.pending += parsed.pending;
    totals.queued += parsed.queued;
    totals.running += parsed.running;
    totals.size += parsed.size;
  };
  let raw: unknown;
  try {
    raw = dispatcher.stats;
  } catch {
    raw = undefined;
  }
  if (raw && typeof raw === 'object') {
    const direct = readPoolStatsLike(raw);
    if (direct) {
      addOrigin('default', direct);
    } else {
      for (const [origin, entry] of Object.entries(raw as Record<string, unknown>)) {
        const parsed = readPoolStatsLike(entry);
        if (parsed) addOrigin(origin, parsed);
      }
    }
    return {
      active: true,
      keepAliveTimeoutMs: SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
      keepAliveMaxTimeoutMs: SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
      maxConnections: SUPABASE_MAX_CONNECTIONS,
      origins,
      totals,
    };
  }
  const clientsMap = readUndiciClientsMap(dispatcher);
  if (!clientsMap) return null;
  for (const [originKey, pool] of clientsMap.entries()) {
    if (!pool || typeof pool !== 'object') continue;
    let poolRaw: unknown;
    try {
      poolRaw = (pool as { stats?: unknown }).stats;
    } catch {
      continue;
    }
    const parsed = readPoolStatsLike(poolRaw);
    if (!parsed) continue;
    const origin = typeof originKey === 'string' ? originKey : String(originKey);
    addOrigin(origin, parsed);
  }
  return {
    active: true,
    keepAliveTimeoutMs: SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
    keepAliveMaxTimeoutMs: SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
    maxConnections: SUPABASE_MAX_CONNECTIONS,
    origins,
    totals,
  };
}

function hasUndiciGlobalDispatcher(
  globalObj: Record<PropertyKey, unknown> = globalThis as unknown as Record<PropertyKey, unknown>
): boolean {
  return globalObj[UNDICI_GLOBAL_DISPATCHER_SYMBOL] !== undefined;
}

function resolveSupabaseKeepAliveDispatcher(): unknown | undefined {
  if (process.env.VITEST) return undefined;
  if (sharedSupabaseDispatcher !== undefined) return sharedSupabaseDispatcher;
  if (supabaseDispatcherAttempted) return undefined;
  // Node initializes `undici.globalDispatcher.1` lazily on the first `fetch()`.
  // Never latch `supabaseDispatcherAttempted` before undici has initialized, so
  // the post-fetch hook or the next call can construct the shared Agent once
  // the global dispatcher exists.
  if (!hasUndiciGlobalDispatcher()) return undefined;
  supabaseDispatcherAttempted = true;
  const created = createSupabaseKeepAliveDispatcher();
  if (created !== undefined) {
    sharedSupabaseDispatcher = created;
    return sharedSupabaseDispatcher;
  }
  return undefined;
}

export const SUPABASE_KEEP_ALIVE_WARM_TIMEOUT_MS = 2_000;
/** The warm-up probe: a GET (never HEAD, which undici closes after) that never reaches Postgres. */
export const SUPABASE_KEEP_ALIVE_WARM_PATH = '/auth/v1/health';

export interface WarmSupabaseKeepAlivePoolOptions {
  /** Override base URL for unit testing; defaults to process SUPABASE_URL. */
  url?: string;
  /** Override fetch implementation for unit testing. */
  fetchFn?: typeof fetch;
  /** Override timeout budget (ms); defaults to 2,000 ms. */
  timeoutMs?: number;
  /** Override dispatcher resolution for unit testing. */
  resolveDispatcher?: () => unknown | undefined;
  /** Allow exercising the warm-up sequence inside Vitest. */
  skipVitestGuard?: boolean;
}

/**
 * Boot-time HTTP/TLS keep-alive pool pre-warm (Wave 7B, 2026-12-16).
 *
 * Fires 1 lightweight `GET /auth/v1/health` probe to trigger Node's lazy undici
 * global dispatcher initialization, initializes `sharedSupabaseDispatcher` via
 * `resolveSupabaseKeepAliveDispatcher()`, then opens `Math.max(1, connections - 1)`
 * concurrent warm TLS keep-alive sockets on that dispatcher under a strict
 * 2,000 ms deadline. Strictly best-effort: never throws and never blocks boot.
 *
 * A WARM SOCKET MUST SURVIVE ITS PROBE (2026-12-17). The probe was `HEAD
 * /rest/v1/` until this date, and undici closes every connection after a HEAD
 * request (client-h1.js sets kReset for HEAD, undici issue 258), so each of
 * the four warm sockets was torn down the moment it answered and the first
 * calls after every boot opened their own: the warm-up warmed nothing. The
 * probe is now a GET, so its socket goes back to the pool, and its body is
 * read to the end, because a body left unread or cancelled can cost the
 * socket too. It is GoTrue's health check on the same origin (one pool per
 * origin, so every Supabase call shares these sockets): a few bytes that never
 * reach Postgres or its pre-request hook. GET /rest/v1/ is not an option: it
 * builds the whole OpenAPI document (about 2.3 s at the edge on 2026-12-17).
 * Pinned by theEngineStartsWarmAndNeverWaitsOnAColdDatabase.law.test.ts on
 * the real undici pool.
 */
export async function warmSupabaseKeepAlivePool(
  connections = 4,
  opts?: WarmSupabaseKeepAlivePoolOptions
): Promise<void> {
  if (!opts?.skipVitestGuard && process.env.VITEST) return;
  const rawUrl = opts?.url !== undefined ? opts.url : process.env.SUPABASE_URL || SUPABASE_URL;
  if (!rawUrl || typeof rawUrl !== 'string') return;
  let targetUrl: string;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
    targetUrl = new URL(SUPABASE_KEEP_ALIVE_WARM_PATH, parsed).toString();
  } catch {
    return;
  }

  const fetchFn = opts?.fetchFn ?? fetch;
  const count = Math.max(1, Math.min(SUPABASE_MAX_CONNECTIONS, Math.floor(connections) || 4));
  const timeoutMs =
    typeof opts?.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : SUPABASE_KEEP_ALIVE_WARM_TIMEOUT_MS;
  const headers: Record<string, string> = EFFECTIVE_SERVICE_ROLE_KEY
    ? { apikey: EFFECTIVE_SERVICE_ROLE_KEY }
    : {};

  try {
    const signal = AbortSignal.timeout(timeoutMs);
    const probe = async (dispatcher?: unknown): Promise<void> => {
      try {
        const res = await fetchFn(targetUrl, {
          method: 'GET',
          headers,
          signal,
          ...(dispatcher !== undefined ? { dispatcher } : {}),
        } as RequestInit);
        // Read to the end so the socket goes back to the pool (see above).
        await res?.arrayBuffer?.();
      } catch {
        /* best-effort warm-up: ignore transport/timeout errors */
      }
    };

    // Probe 1 initializes Node's lazy `undici.globalDispatcher.1`.
    await probe();
    if (signal.aborted) return;

    const dispatcher = opts?.resolveDispatcher
      ? opts.resolveDispatcher()
      : resolveSupabaseKeepAliveDispatcher();
    const parallelProbes = Math.max(1, count - 1);
    await Promise.allSettled(Array.from({ length: parallelProbes }, () => probe(dispatcher)));
  } catch {
    /* strictly best-effort: never throw or block boot */
  }
}

function preserveResponseMetadata(buffered: Response, original: Response): Response {
  const clone = buffered.clone.bind(buffered);
  Object.defineProperties(buffered, {
    url: { value: original.url },
    redirected: { value: original.redirected },
    type: { value: original.type },
    clone: { value: () => preserveResponseMetadata(clone(), original) },
  });
  return buffered;
}

/** What one answered attempt says about its event's lane. Only an error
 * answer is parsed, and its body is already buffered. Never throws. */
async function eventOutcomeOf(
  answered: Response,
  elapsedMs: number,
  lane?: EventDbPermit['lane'],
  loopStalledMs?: number
): Promise<EventDbOutcome> {
  let code: unknown;
  let message: unknown;
  if (answered.status >= 400) {
    try {
      const body = (await answered.clone().json()) as {
        code?: unknown;
        message?: unknown;
      } | null;
      code = body?.code;
      message = body?.message;
    } catch {
      code = undefined;
      message = undefined;
    }
  }
  return classifyEventDbOutcome(answered.status, code, elapsedMs, {
    errorMessage: message,
    lane,
    loopStalledMs,
  });
}

/**
 * How long the database (the gateway or the money lane) held an attempt that
 * ended by throwing, or null when the attempt never left this process: it
 * ended while waiting for the tournament lane or for a bulkhead slot. Time in
 * the engine's own queues is never the database's.
 */
export function databaseHeldMsOfFailedAttempt(
  now: number,
  attempt: {
    gatewayDispatched: boolean;
    /** When the request left for the gateway (valid only once dispatched). */
    sentAt: number;
    /** When the money lane was handed the request; 0 when it never was. */
    moneyLaneAskedAt: number;
    /** When the money lane gave the request back; 0 while it still holds it. */
    moneyLaneReturnedAt: number;
  }
): number | null {
  if (attempt.gatewayDispatched) return Math.max(0, now - attempt.sentAt);
  // Still with the money lane when it ended: that time is the database's.
  if (attempt.moneyLaneAskedAt > 0 && attempt.moneyLaneReturnedAt === 0)
    return Math.max(0, now - attempt.moneyLaneAskedAt);
  return null;
}

function createBoundedServiceClient(
  timeoutMs: number,
  actorToken?: string,
  replacementSubject = false,
  /* One event's requests are bounded per event (eventDatabaseBulkhead.ts).
     The maintenance client opts out: the freeze's own writers and the
     terminal settlement doors must never park behind an event's hand traffic.
     A viewer-token or original-subject client carries no event at all. */
  eventBulkhead = true
): SupabaseClient {
  const bounded = eventBulkhead && !actorToken && !replacementSubject;
  const clientKey = replacementSubject ? SUPABASE_PUBLISHABLE_KEY : EFFECTIVE_SERVICE_ROLE_KEY;
  const client = createClient(SUPABASE_URL, clientKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      ...(replacementSubject ? { detectSessionInUrl: false } : {}),
    },
    global: {
      ...(actorToken ? { headers: { Authorization: `Bearer ${actorToken}` } } : {}),
      /**
       * Two layers here, both load-bearing:
       * 1. Per-attempt hard deadline (2026-08-15 freeze fix above) - a hung
       *    socket becomes a rejection the dealing loop can handle.
       * 2. Pre-execution-503 retry (2026-08-31 PGRST002 outage) - PostgREST
       *    returns 503 with code PGRST001/PGRST002/PGRST003 BEFORE the statement
       *    executes (no connection / schema cache loading / pool acquisition
       *    timed out). Replaying those is safe for any method, including the
       *    dealing RPCs - the statement never ran. Any other 503, non-JSON 503,
       *    or network throw is NOT retried here; the loop's existing catch and
       *    backoff still own those. Retries are short (300ms/1.2s) so worst case
       *    stays inside one dealing tick budget.
       */
      fetch: async (input: any, init: any = {}) => {
        const attemptOnce = async () => {
          const callerSignal: AbortSignal | undefined =
            init.signal ??
            (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
          // Cancellation may precede this attempt, including during retry backoff.
          callerSignal?.throwIfAborted();
          // A Request object's body stream is consumed by fetch - clone per
          // attempt so a retry never replays a consumed stream. (supabase-js
          // passes a URL string + init in practice; this is belt-and-braces.)
          const attemptInput =
            typeof Request !== 'undefined' && input instanceof Request ? input.clone() : input;
          const ctl = new AbortController();
          let rejectBoundary!: (reason: unknown) => void;
          const boundary = new Promise<never>((_resolve, reject) => {
            rejectBoundary = reject;
          });
          /* A PARKED CALL'S DEADLINE IS NOT A FATAL (2026-11-19). The race
             below is the boundary's only reader, and an attempt parked behind
             its event's bound (eventDatabaseBulkhead) has not reached it yet.
             Its deadline then rejected a promise nobody watched, which
             index.ts drains the whole engine for. The parked caller still
             gets the same rejection through ctl.signal; this only marks the
             boundary handled. */
          boundary.catch(() => undefined);
          const refuse = (reason: unknown) => {
            rejectBoundary(reason);
            ctl.abort(reason);
          };
          const t = setTimeout(() => refuse(new Error('supabase_timeout')), timeoutMs);
          const onAbort = () => refuse(callerSignal!.reason);
          /* ONE EVENT'S REQUESTS ARE BOUNDED (2026-11-18). The slot is taken
             inside this attempt's own deadline and caller abort, so a parked
             request ends exactly as a slow one always has. Outside an event's
             authority there is no key and nothing here runs. */
          const eventKey = bounded ? currentTournamentIdOrNull() : null;
          const backgroundSource =
            bounded && eventKey === null && isInBackgroundDbLane()
              ? (currentBackgroundDbLaneSource() ?? 'background')
              : null;
          let laneRelease: (() => void) | null = null;
          let permit: EventDbPermit | null = null;
          let backgroundPermit: BackgroundDbPermit | null = null;
          let servicePermit: ServiceDbPermit | null = null;
          let cashServiceAttempt: CashAndServiceDbAttempt | null = null;
          let cashServiceFailed = false;
          let eventOutcome: EventDbOutcome = 'neutral';
          // The database answered this attempt (any status under 500): only such
          // an attempt measures the round trip for the background/service bulkheads.
          let backgroundAnswered = false;
          let sentAt = 0;
          // The event loop's stall reading when the request left (eventLoopStall.ts).
          let loopStallAtSend = 0;
          let gatewayDispatched = false;
          let gatewayPermitAcquired = false;
          let gatewayPermitPromise: Promise<void> | null = null;
          // The money lane was handed this request, and when it gave it back.
          let moneyLaneAskedAt = 0;
          let moneyLaneReturnedAt = 0;
          try {
            callerSignal?.addEventListener('abort', onAbort, { once: true });
            callerSignal?.throwIfAborted();
            const eventLanePriority =
              eventKey !== null
                ? tournamentLaneCoordinator.classifyTransportRpc(
                    eventKey,
                    attemptInput,
                    currentTournamentDataAuthority() !== null
                  )
                : null;
            if (eventKey !== null && eventLanePriority !== null) {
              const admittedLane = tournamentLaneCoordinator.acquireFromTransport(
                eventKey,
                eventLanePriority,
                ctl.signal
              );
              laneRelease = admittedLane instanceof Promise ? await admittedLane : admittedLane;
            }
            const acquireGatewayPermit = (): Promise<void> | void => {
              if (gatewayPermitAcquired) return;
              if (gatewayPermitPromise !== null) return gatewayPermitPromise;
              if (eventKey !== null) {
                const admitted = eventDatabaseBulkhead.acquire(
                  eventKey,
                  ctl.signal,
                  eventLanePriority === 0
                    ? 'high'
                    : eventDbAdmissionPriority(attemptInput, getEventDbPriorityOverride()),
                  classifyEventDbConcurrencyLane(attemptInput)
                );
                if (admitted instanceof Promise) {
                  gatewayPermitPromise = admitted.then((p) => {
                    permit = p;
                    gatewayPermitAcquired = true;
                  });
                  return gatewayPermitPromise;
                }
                permit = admitted;
                gatewayPermitAcquired = true;
                return;
              }
              if (backgroundSource !== null) {
                const admitted = backgroundDatabaseBulkhead.acquire(backgroundSource, ctl.signal);
                if (admitted instanceof Promise) {
                  gatewayPermitPromise = admitted.then((p) => {
                    backgroundPermit = p;
                    gatewayPermitAcquired = true;
                  });
                  return gatewayPermitPromise;
                }
                backgroundPermit = admitted;
                gatewayPermitAcquired = true;
                return;
              }
              if (bounded) {
                if (!isCashCriticalDbScope()) {
                  const admitted = serviceReadBulkhead.acquire(
                    classifyServiceDbSource(attemptInput),
                    ctl.signal
                  );
                  if (admitted instanceof Promise) {
                    gatewayPermitPromise = admitted.then((p) => {
                      servicePermit = p;
                      cashServiceAttempt = cashAndServiceDbMetrics.onStart();
                      gatewayPermitAcquired = true;
                    });
                    return gatewayPermitPromise;
                  }
                  servicePermit = admitted;
                }
                cashServiceAttempt = cashAndServiceDbMetrics.onStart();
                gatewayPermitAcquired = true;
              }
            };
            sentAt = performance.now();
            loopStallAtSend = eventLoopStallClock.stalledMs();
            const dispatchThroughTheGateway = (signal: AbortSignal) => {
              if (!gatewayDispatched) {
                gatewayDispatched = true;
                sentAt = performance.now();
                loopStallAtSend = eventLoopStallClock.stalledMs();
              }
              return measureLightningFoldFetch(async (timing) => {
                const requestHeaders =
                  typeof Request !== 'undefined' && attemptInput instanceof Request
                    ? attemptInput.headers
                    : undefined;
                const headers = new Headers(requestHeaders ?? init.headers);
                // Preserve caller headers, then stamp the immutable actor last.
                if (requestHeaders && init.headers) {
                  new Headers(init.headers).forEach((value, name) => headers.set(name, value));
                }
                // The DB guard rejects server actor markers paired with a viewer JWT.
                let authoritativeHeaders: Headers;
                if (actorToken) {
                  const url = new URL(
                    typeof Request !== 'undefined' && attemptInput instanceof Request
                      ? attemptInput.url
                      : String(attemptInput)
                  );
                  if (
                    url.origin !== new URL(SUPABASE_URL).origin ||
                    ![
                      '/rest/v1/rpc/ca_member_record_can_subscribe',
                      '/rest/v1/rpc/ca_club_roster_can_subscribe',
                    ].includes(url.pathname) ||
                    (init.method || 'GET').toUpperCase() !== 'POST'
                  )
                    throw new Error('private_record_acl_request_boundary');
                  authoritativeHeaders = headers;
                  for (const name of [
                    'x-smarter-data-actor',
                    'x-smarter-data-protocol',
                    'x-smarter-tournament-id',
                    'x-smarter-tournament-lease-generation',
                  ])
                    authoritativeHeaders.delete(name);
                  authoritativeHeaders.set('Authorization', `Bearer ${actorToken}`);
                } else if (replacementSubject) {
                  // This finite input device authenticates the original player,
                  // never a service/tournament actor. It may use only the normal
                  // join door and its own Auth session, with local cleanup only.
                  const url = new URL(
                    typeof Request !== 'undefined' && attemptInput instanceof Request
                      ? attemptInput.url
                      : String(attemptInput)
                  );
                  const method = (
                    init.method ??
                    (typeof Request !== 'undefined' && attemptInput instanceof Request
                      ? attemptInput.method
                      : 'GET')
                  ).toUpperCase();
                  if (
                    url.origin !== new URL(SUPABASE_URL).origin ||
                    ![
                      'POST /auth/v1/verify',
                      'GET /auth/v1/user',
                      'POST /auth/v1/logout',
                      'POST /rest/v1/rpc/fn_join_club_atomic',
                    ].includes(`${method} ${url.pathname}`) ||
                    (url.pathname === '/auth/v1/logout' &&
                      url.searchParams.get('scope') !== 'local')
                  )
                    throw new Error('original_subject_request_boundary');
                  authoritativeHeaders = headers;
                  for (const name of [
                    'x-smarter-data-actor',
                    'x-smarter-data-protocol',
                    'x-smarter-tournament-id',
                    'x-smarter-tournament-lease-generation',
                  ])
                    authoritativeHeaders.delete(name);
                } else {
                  authoritativeHeaders = stampOwnedDataActorHeaders(headers);
                }
                if (!actorToken && !replacementSubject) {
                  const rawMethod = (
                    init.method ??
                    (typeof Request !== 'undefined' && attemptInput instanceof Request
                      ? attemptInput.method
                      : 'GET')
                  ).toUpperCase();
                  if (rawMethod === 'POST' || rawMethod === 'PATCH' || rawMethod === 'DELETE') {
                    try {
                      const reqUrl = new URL(
                        typeof Request !== 'undefined' && attemptInput instanceof Request
                          ? attemptInput.url
                          : String(attemptInput)
                      );
                      if (
                        reqUrl.pathname.startsWith('/rest/v1/') &&
                        !reqUrl.pathname.startsWith('/rest/v1/rpc/') &&
                        !reqUrl.searchParams.has('select')
                      ) {
                        const existingPrefer = authoritativeHeaders.get('Prefer');
                        if (!existingPrefer) {
                          authoritativeHeaders.set('Prefer', 'return=minimal');
                        } else if (!/(?:^|[,\s])return=/i.test(existingPrefer)) {
                          authoritativeHeaders.set('Prefer', `${existingPrefer},return=minimal`);
                        }
                      }
                    } catch {
                      /* non-URL test fixture input leaves headers unchanged */
                    }
                  }
                }
                const dispatcher = resolveSupabaseKeepAliveDispatcher();
                const req = inLoopSection('database_request', () =>
                  fetch(attemptInput, {
                    ...init,
                    headers: authoritativeHeaders,
                    signal,
                    ...(dispatcher !== undefined ? { dispatcher } : {}),
                  })
                );
                if (
                  !process.env.VITEST &&
                  sharedSupabaseDispatcher === undefined &&
                  !supabaseDispatcherAttempted &&
                  hasUndiciGlobalDispatcher()
                ) {
                  // Node initializes `undici.globalDispatcher.1` synchronously inside the
                  // first `fetch()` call, before returning its Promise. Construct the shared
                  // keep-alive Agent synchronously BEFORE `await req` so the entire boot burst
                  // shares the keep-alive pool instead of racing on the 4s default dispatcher.
                  const postInit = createSupabaseKeepAliveDispatcher();
                  supabaseDispatcherAttempted = true;
                  if (postInit !== undefined) sharedSupabaseDispatcher = postInit;
                }
                const response = await req;
                timing.headers(response);
                if (signal.aborted) {
                  // Late completion cannot become success or start a replay.
                  void response.body?.cancel(signal.reason).catch(() => {});
                  signal.throwIfAborted();
                }
                // Consume the actual body under the deadline. Returning its
                // buffered bytes keeps later SDK decoding off the network stream.
                const bytes = response.body === null ? null : await response.arrayBuffer();
                timing.bodyComplete();
                signal.throwIfAborted();
                if (bytes === null) return response;
                return preserveResponseMetadata(
                  new Response(bytes, {
                    status: response.status,
                    statusText: response.statusText,
                    headers: response.headers,
                  }),
                  response
                );
              });
            };
            const sendThroughTheGateway = (
              signal: AbortSignal,
              onDispatched?: () => void
            ): Promise<Response> => {
              const pendingPermit = acquireGatewayPermit();
              if (pendingPermit) {
                return pendingPermit.then(() => {
                  signal.throwIfAborted();
                  onDispatched?.();
                  return dispatchThroughTheGateway(signal);
                });
              }
              signal.throwIfAborted();
              onDispatched?.();
              return dispatchThroughTheGateway(signal);
            };
            const isGatewayPoolCongestedForEarlyCopy = (copyIndex: number): boolean => {
              if (gatewayPermitPromise !== null && !gatewayDispatched) return true;
              if (copyIndex > 0 || !gatewayDispatched) return false;
              const ev = eventDatabaseBulkhead.snapshot();
              const bg = backgroundDatabaseBulkhead.snapshot();
              const svc = serviceReadBulkhead.snapshot();
              const cashSvc = cashAndServiceDbMetrics.snapshot();
              const evGeneralParked =
                ev.parkedByPriority.high + ev.parkedByPriority.midhand + ev.parkedByPriority.normal;
              if (evGeneralParked > 0 || bg.parked > 0 || svc.parked > 0) return true;
              const totalGatewayInFlight = ev.totalInFlight + bg.inFlight + cashSvc.inFlight;
              return totalGatewayInFlight >= DB_POOL_SIZE;
            };
            /* MONEY HAS ITS OWN WAY IN (2026-12-26, moneyLane.ts). A hand save or
               a purchase that names its receipt goes first over the engine's
               own warm connections. The gateway is asked when the lane sent
               nothing or cannot say what happened, and for every later copy. */
            const saved = bounded ? savedAnswer(attemptInput, init.body) : undefined;
            let laneAsked = saved === undefined;
            const send = (signal: AbortSignal, onDispatched?: () => void): Promise<Response> => {
              if (laneAsked || !moneyLaneTakes(attemptInput))
                return sendThroughTheGateway(signal, onDispatched);
              laneAsked = true;
              moneyLaneAskedAt = performance.now();
              return askTheMoneyLane(attemptInput, init.body).then((answered) => {
                moneyLaneReturnedAt = performance.now();
                signal.throwIfAborted();
                return answered ?? sendThroughTheGateway(signal, onDispatched);
              });
            };
            /* A LATE REPLY IS ASKED FOR AGAIN (2026-12-25, lateReplyAskAgain.ts).
               One reply the gateway lost used to hold a table for this whole
               deadline. The copy runs inside this attempt: same deadline, same
               abort, same permit. */
            const operation: Promise<{
              response: Response;
              elapsedMs?: number;
              loopStalledMs?: number;
            }> =
              bounded &&
              mayAskAgain(
                attemptInput,
                init.method,
                eventKey !== null ||
                  isCashCriticalDbScope() ||
                  (backgroundSource === null && isATablesOwnLoop()),
                init.body
              )
                ? askAgainWhenTheReplyIsLate(
                    send,
                    ctl.signal,
                    saved,
                    askAgainAtMs(attemptInput, init.body),
                    isGatewayPoolCongestedForEarlyCopy
                  )
                : send(ctl.signal).then((response) => ({ response }));
            // Abort is cooperative; reject independently if transport stalls.
            // The race observes late failures without replaying ambiguous writes.
            try {
              const {
                response: answered,
                elapsedMs,
                loopStalledMs,
              } = await Promise.race([operation, boundary]);
              // The bulkheads learn how long the database took, not how long a
              // lost reply was waited for.
              const attemptDurationMs = elapsedMs ?? performance.now() - sentAt;
              recordDbRpcAttempt(attemptInput, attemptDurationMs);
              const activeEventPermit = permit as EventDbPermit | null;
              if (activeEventPermit)
                // A reply the stalled event loop could not read is not a slow
                // database (eventLoopStall.ts).
                eventOutcome = await eventOutcomeOf(
                  answered,
                  attemptDurationMs,
                  activeEventPermit.lane,
                  loopStalledMs ?? eventLoopStallClock.stalledSince(loopStallAtSend)
                );
              backgroundAnswered = answered.status < 500;
              return answered;
            } catch (error) {
              /* A REQUEST THAT NEVER LEFT HAS NO DATABASE TIME (2026-12-30,
                 Nightly 35K). An attempt that ended while it waited for a
                 bulkhead slot was never sent: the database lost no reply and
                 took no time. Until now it was counted as a lost reply
                 (DatabaseRepliesLost), its queue time was observed into
                 poker_db_rpc_duration_ms as a database call, and, when it
                 ended between getting its slot and being sent, that queue
                 time was reported to the bulkhead as congestion. */
              const databaseHeldMs = databaseHeldMsOfFailedAttempt(performance.now(), {
                gatewayDispatched,
                sentAt,
                moneyLaneAskedAt,
                moneyLaneReturnedAt,
              });
              if (databaseHeldMs !== null) {
                recordDbRpcAttempt(attemptInput, databaseHeldMs);
                // A reply that never arrived is counted for DatabaseRepliesLost
                // (dbReplyMetrics.ts) and rethrown unchanged.
                recordDbAttemptFailure(error);
                if (permit)
                  eventOutcome = classifyEventDbFailure(
                    error,
                    databaseHeldMs,
                    eventLoopStallClock.stalledSince(loopStallAtSend)
                  );
              }
              cashServiceFailed = true;
              throw error;
            }
          } finally {
            clearTimeout(t);
            callerSignal?.removeEventListener('abort', onAbort);
            if (permit) eventDatabaseBulkhead.release(permit, eventOutcome);
            if (laneRelease) laneRelease();
            if (backgroundPermit)
              backgroundDatabaseBulkhead.release(backgroundPermit, backgroundAnswered);
            if (servicePermit) serviceReadBulkhead.release(servicePermit, backgroundAnswered);
            if (cashServiceAttempt) {
              cashAndServiceDbMetrics.onEnd(
                cashServiceAttempt,
                backgroundAnswered,
                cashServiceFailed,
                sentAt > 0 ? performance.now() - sentAt : undefined
              );
            }
          }
        };

        const RETRYABLE = new Set(['PGRST001', 'PGRST002', 'PGRST003']);
        const MAX_RETRIES = 2;
        const retryJitterMs = (retryAttempt: number): number =>
          retryAttempt === 0
            ? 150 + Math.floor(Math.random() * 350)
            : 600 + Math.floor(Math.random() * 1200);
        const retryCallerSignal =
          init.signal ??
          (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
        const sleepWithSignal = (waitMs: number): Promise<void> => {
          retryCallerSignal?.throwIfAborted();
          return new Promise<void>((resolve, reject) => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const onAbortRetry = () => {
              if (timer !== undefined) clearTimeout(timer);
              reject(retryCallerSignal!.reason);
            };
            timer = setTimeout(() => {
              retryCallerSignal?.removeEventListener('abort', onAbortRetry);
              resolve();
            }, waitMs);
            retryCallerSignal?.addEventListener('abort', onAbortRetry, { once: true });
          });
        };
        let attempt = 0;
        let socketResetRetried = false;
        for (;;) {
          let resp: Response;
          try {
            resp = await attemptOnce();
          } catch (err) {
            if (
              !socketResetRetried &&
              isRetryableSocketResetError(err, retryCallerSignal) &&
              isSafeForSocketResetRetry(input, init.method, init.body)
            ) {
              socketResetRetried = true;
              continue;
            }
            throw err;
          }
          // A fenced manager generation stands down at the boundary that saw
          // the fence (tournamentManagerFence.ts). The response itself is
          // still returned so the caller's own error handling runs once.
          if (resp.status === 403 && !replacementSubject) await observeFenceInResponse(resp);
          recordDbResponseStatus(resp.status);
          if (resp.status !== 503 || attempt >= MAX_RETRIES) return resp;
          let code: unknown;
          try {
            code = ((await resp.clone().json()) as { code?: unknown } | null)?.code;
          } catch {
            return resp;
          }
          if (typeof code !== 'string' || !RETRYABLE.has(code)) return resp;
          await sleepWithSignal(retryJitterMs(attempt));
          attempt++;
        }
      },
    },
  });
  return bindRealtimeCallbacksToRegistration(client);
}

export const supabase: SupabaseClient = createBoundedServiceClient(DB_TIMEOUT_MS);

/** Only the serialized maintenance save/clear RPCs use this longer deadline. */
export const maintenanceSupabase: SupabaseClient = createBoundedServiceClient(
  MAINTENANCE_DB_TIMEOUT_MS,
  undefined,
  false,
  false
);

/* The horse fleet's seat-purchase client. See SEEDING_DB_TIMEOUT_MS. */
export const seedingSupabase: SupabaseClient = createBoundedServiceClient(SEEDING_DB_TIMEOUT_MS);

/** An isolated, ordinary player session for the original replacement join.
 * Constructor and bounded transport remain owned here, using the public key
 * without stamping service or tournament authority on player requests. */
export function createReplacementSubjectClient(url: string): SupabaseClient {
  if (url !== SUPABASE_URL) throw new Error('original_subject_configuration_mismatch');
  return createBoundedServiceClient(DB_TIMEOUT_MS, undefined, true);
}
/* Exported so callers can DERIVE their batch sizes from the budget that
   actually binds them, instead of writing a literal that cannot notice
   when its own per-item cost changes. See cashAccountingBatchBudget.ts. */
export { DB_TIMEOUT_MS };
export { SEEDING_DB_TIMEOUT_MS };

// ═══════════════════════════════════════════════════════════════════════════════
// REALTIME BROADCASTING — Push hand state to all connected clients
// ═══════════════════════════════════════════════════════════════════════════════

// Channel cache to avoid creating new channels for every broadcast
// Phase 1.1 PR-5 (NO-GO-2): broadcastHandState + channelCache + cleanup*
// deleted. The Supabase Realtime `hand-state:{tableId}` channel is no longer
// the game-state transport — engine WebSocket at /ws/table/:tableId is the
// sole path, served by TableStateHub in server/src/transport/.

const PRIVATE_RECORD_TOPIC_PREFIX_RE = /^(member-record|club-roster):/;
const inFlightPrivateRecordAclByFetch = new WeakMap<object, Map<string, Promise<boolean>>>();

function getPrivateRecordInFlightMap(fetchFn: unknown): Map<string, Promise<boolean>> | null {
  if (typeof fetchFn !== 'function' && (typeof fetchFn !== 'object' || fetchFn === null)) {
    return null;
  }
  let map = inFlightPrivateRecordAclByFetch.get(fetchFn);
  if (!map) {
    map = new Map<string, Promise<boolean>>();
    inFlightPrivateRecordAclByFetch.set(fetchFn, map);
  }
  return map;
}

async function executePrivateRecordTopicAllowed(token: string, topic: string): Promise<boolean> {
  const fn = topic.startsWith('member-record:')
    ? 'ca_member_record_can_subscribe'
    : 'ca_club_roster_can_subscribe';
  const url = new URL(`/rest/v1/rpc/${fn}`, SUPABASE_URL).toString();
  const body = JSON.stringify({ topic });
  const RETRYABLE = new Set(['PGRST001', 'PGRST002', 'PGRST003']);
  const DELAYS_MS = [300, 1200];

  const attemptOnce = async (): Promise<Response> => {
    const ctl = new AbortController();
    let rejectBoundary!: (reason: unknown) => void;
    const boundary = new Promise<never>((_, reject) => {
      rejectBoundary = reject;
    });
    let settled = false;
    const refuse = (reason: unknown): void => {
      if (settled) return;
      settled = true;
      ctl.abort(reason);
      rejectBoundary(reason);
    };
    const t = setTimeout(() => refuse(new Error('supabase_timeout')), DB_TIMEOUT_MS);
    const sentAt = performance.now();
    try {
      const headers = new Headers({
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      });
      const dispatcher = resolveSupabaseKeepAliveDispatcher();
      const operation = (async () => {
        const req = fetch(url, {
          method: 'POST',
          headers,
          body,
          signal: ctl.signal,
          ...(dispatcher ? { dispatcher } : {}),
        } as RequestInit);
        if (
          !process.env.VITEST &&
          sharedSupabaseDispatcher === undefined &&
          !supabaseDispatcherAttempted &&
          hasUndiciGlobalDispatcher()
        ) {
          const postInit = createSupabaseKeepAliveDispatcher();
          supabaseDispatcherAttempted = true;
          if (postInit !== undefined) sharedSupabaseDispatcher = postInit;
        }
        const response = await req;
        if (ctl.signal.aborted) {
          void response.body?.cancel(ctl.signal.reason).catch(() => {});
          ctl.signal.throwIfAborted();
        }
        const bytes = response.body === null ? null : await response.arrayBuffer();
        ctl.signal.throwIfAborted();
        if (bytes === null) return response;
        return preserveResponseMetadata(
          new Response(bytes, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          }),
          response
        );
      })();
      const answered = await Promise.race([operation, boundary]);
      settled = true;
      recordDbRpcAttempt(url, performance.now() - sentAt);
      return answered;
    } catch (error) {
      settled = true;
      recordDbRpcAttempt(url, performance.now() - sentAt);
      recordDbAttemptFailure(error);
      throw error;
    } finally {
      clearTimeout(t);
    }
  };

  let socketResetRetried = false;
  for (let attempt = 0; ; attempt++) {
    let resp: Response;
    try {
      resp = await attemptOnce();
    } catch (err) {
      if (!socketResetRetried && isRetryableSocketResetError(err)) {
        socketResetRetried = true;
        attempt--;
        continue;
      }
      throw err;
    }
    recordDbResponseStatus(resp.status);
    let parsed: unknown = null;
    let parsedOk = false;
    try {
      const text = await resp.text();
      if (text.length > 0) {
        parsed = JSON.parse(text);
        parsedOk = true;
      }
    } catch {
      parsedOk = false;
    }
    if (resp.status === 503 && attempt < DELAYS_MS.length) {
      const code =
        parsedOk && parsed && typeof parsed === 'object'
          ? (parsed as { code?: unknown }).code
          : undefined;
      if (typeof code === 'string' && RETRYABLE.has(code)) {
        const waitMs =
          attempt === 0
            ? 150 + Math.floor(Math.random() * 350)
            : 600 + Math.floor(Math.random() * 1200);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
    }
    if (resp.status < 200 || resp.status >= 300) {
      if (parsedOk && parsed && typeof parsed === 'object') {
        const errBody = parsed as {
          message?: unknown;
          code?: unknown;
          details?: unknown;
          hint?: unknown;
        };
        throw Object.assign(
          new Error(
            typeof errBody.message === 'string'
              ? errBody.message
              : `private_record_acl_http_${resp.status}`
          ),
          {
            status: resp.status,
            ...(typeof errBody.code === 'string' ? { code: errBody.code } : {}),
            ...(typeof errBody.details === 'string' ? { details: errBody.details } : {}),
            ...(typeof errBody.hint === 'string' ? { hint: errBody.hint } : {}),
          }
        );
      }
      throw Object.assign(new Error(`private_record_acl_http_${resp.status}`), {
        status: resp.status,
      });
    }
    return parsed === true;
  }
}

/** Fixed read-only private-topic ACL, evaluated with the socket JWT/auth.uid().
 *  Executes a zero-client-allocation bounded PostgREST fetch at process root with the
 *  publishable key and shared keep-alive dispatcher, coalescing concurrent identical
 *  `(globalThis.fetch, token, topic)` checks with a strict 0ms TTL so sequential calls
 *  always re-evaluate live authorization. */
export async function privateRecordTopicAllowed(token: string, topic: string): Promise<boolean> {
  if (typeof token !== 'string' || token.trim().length === 0) {
    return false;
  }
  if (typeof topic !== 'string' || !PRIVATE_RECORD_TOPIC_PREFIX_RE.test(topic)) {
    return false;
  }
  const currentFetch = globalThis.fetch;
  const inFlightMap = getPrivateRecordInFlightMap(currentFetch);
  const coalesceKey = `${token}\u0000${topic}`;
  if (inFlightMap) {
    const existing = inFlightMap.get(coalesceKey);
    if (existing) return existing;
  }
  const runAtRoot = bindToProcessRoot(() => executePrivateRecordTopicAllowed(token, topic));
  const tracked = runAtRoot().finally(() => {
    if (inFlightMap?.get(coalesceKey) === tracked) {
      inFlightMap.delete(coalesceKey);
    }
  });
  inFlightMap?.set(coalesceKey, tracked);
  return tracked;
}
