/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  PRESENCE TRANSITIONS, TOLD TO THE DATABASE (Lightning Phase 9, 2026-10-08)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The per-pass `p_disconnected` feed already decides who the matcher deals;
 * this file is the OTHER half of the disconnect contract: the database keeps
 * each pool session's `disconnected_at`, and its reaper
 * (`fn_lightning_reap_expired_disconnects`, wired into the DB tick) exits a
 * session whose player has been gone longer than the Cluster's
 * `disconnect_timeout_ms`. The database cannot see a socket, so this reporter
 * tells it - ON TRANSITIONS ONLY, never per pass:
 *
 *   - a Lightning player's LAST socket in their room dropped -> disconnected;
 *   - their FIRST socket returned                            -> reconnected.
 *
 * Transitions within one Cluster are batched inside a short debounce
 * (LIGHTNING_PRESENCE_REPORT_DEBOUNCE_MS), the LAST state per player winning,
 * so a flapping socket costs one RPC, not one per flap. One call:
 * `fn_lightning_presence_report(p_cluster_id, p_disconnected uuid[],
 * p_reconnected uuid[], p_now)` - service_role, which the engine's client is.
 *
 * NOT YET DEPLOYED IS NOT A FAULT. The engine ships ahead of the migration,
 * so a "function not found" answer marks the RPC unavailable, the batch is
 * dropped quietly, and nothing is sent again until the retry time. The
 * matcher's fail-closed presence feed never depended on this call.
 *
 * A FAILED BATCH IS NOT ONE FATE (Phase 9 remediation). The two kinds of
 * entry lose very different things when a batch is dropped:
 *
 *   - a DISCONNECT that is lost costs only the precision of
 *     `disconnected_at`; the next transition states the same fact, so these
 *     stay drop-on-failure by design;
 *   - a RECONNECT that is lost leaves the session marked 'disconnected' in
 *     the database while the player sits CONNECTED at the felt: the matcher
 *     skips them every pass, and after `disconnect_timeout_ms` the reaper
 *     exits a player who never left. So reconnect entries alone are
 *     re-enqueued for a BOUNDED retry: up to
 *     LIGHTNING_PRESENCE_RECONNECT_RETRY_MAX attempts, each backed off at
 *     least the debounce window (doubling, with a little jitter), abandoned
 *     when the RPC goes unavailable, and always superseded by a newer
 *     transition for the same player (last state per player still wins).
 */
import { supabase } from '../services/supabase/client.js';
import { isMissingFunctionError } from './rpcErrors.js';
import { isUuid, type LightningRpcClient } from './LightningRpc.js';
import { RateLimitedLog } from './RateLimitedLog.js';
import { LIGHTNING_FAILURE_LOG_INTERVAL_MS } from './LightningConfig.js';
import type { LightningWorkerLogger } from './LightningClusterWorker.js';

/** Disconnect transitions wait this long per player before the DB RPC.
 *  Wave 2+3: 10 s per-player grace absorbs mobile Wi-Fi <-> 5G handoffs cleanly
 *  without stamping disconnected_at or churning RPCs on brief cellular drops. */
export const LIGHTNING_PRESENCE_REPORT_DEBOUNCE_MS = 10_000;

/** Reconnect transitions (and bounded reconnect retry backoff base) flush fast
 *  so returning players clear disconnected_at well ahead of disconnect_timeout_ms
 *  (3 retries = 2s + 2s + 4s + 8s = 16s, never 80s). */
export const LIGHTNING_PRESENCE_RECONNECT_DEBOUNCE_MS = 2_000;

/** After "function not found" (deploy window), nothing is sent for this long. */
export const LIGHTNING_PRESENCE_REPORT_RETRY_MS = 10 * 60_000;

/** How many times a failed batch's RECONNECT entries are sent again. */
export const LIGHTNING_PRESENCE_RECONNECT_RETRY_MAX = 3;

/** The retry backoff's random spread, so retries never line up exactly. */
export const LIGHTNING_PRESENCE_RECONNECT_RETRY_JITTER_MS = 250;

/** Summary of players actually transitioned by one `fn_lightning_presence_report` call. */
export interface LightningPresenceReportOutcome {
  clusterId: string;
  disconnectedPlayerIds: string[];
  reconnectedPlayerIds: string[];
}

/** The registry's view of this reporter: the two transitions, plus optional outcome hook. */
export interface LightningPresenceReport {
  disconnected(clusterId: string, playerId: string): void;
  reconnected(clusterId: string, playerId: string): void;
  setOnReported?(listener: ((outcome: LightningPresenceReportOutcome) => void) | null): void;
}

export interface LightningPresenceReporterDeps {
  rpc?: LightningRpcClient;
  logger?: LightningWorkerLogger;
  now?: () => number;
  debounceMs?: number;
  /** Injected for tests; Math.random otherwise. */
  random?: () => number;
  /** Reconnect debounce & retry backoff base (defaults to min(debounceMs, 2000)). */
  reconnectDebounceMs?: number;
  /** Notified when `fn_lightning_presence_report` confirms stamped/cleared players. */
  onReported?: (outcome: LightningPresenceReportOutcome) => void;
}

function extractReportedPlayerIds(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    if (item && typeof item === 'object') {
      const pid = (item as { player_id?: unknown }).player_id;
      if (isUuid(pid)) out.push(pid);
    }
  }
  return out;
}

const defaultRpc: LightningRpcClient = (fn, args) =>
  supabase.rpc(fn, args) as unknown as PromiseLike<{ data: unknown; error: unknown }>;

const defaultLogger: LightningWorkerLogger = {
  log: (m) => console.log(m),
  warn: (m) => console.warn(m),
  error: (m, err) => console.error(m, err ?? ''),
};

export class LightningPresenceReporter implements LightningPresenceReport {
  /** Per Cluster: player id -> the LAST transition seen inside the debounce. */
  /** Per Cluster -> per player pending transition with its own dueAtMs deadline. */
  private readonly pending = new Map<
    string,
    Map<string, { kind: 'disconnected' | 'reconnected'; dueAtMs: number }>
  >();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly timerDueAt = new Map<string, number>();
  private readonly failureLog = new RateLimitedLog(LIGHTNING_FAILURE_LOG_INTERVAL_MS, 8);
  /**
   * `clusterId:playerId` -> how many times a failed batch's reconnect for
   * them has been re-sent. Cleared by a fresh transition (a newer fact), a
   * successful send, or the RPC going unavailable.
   */
  private readonly reconnectRetries = new Map<string, number>();
  /** Epoch ms before which the RPC is treated as not deployed; 0 = usable. */
  private unavailableUntilMs = 0;
  private stopped = false;
  private readonly rpc: LightningRpcClient;
  private readonly logger: LightningWorkerLogger;
  private readonly now: () => number;
  private readonly debounceMs: number;
  private readonly reconnectDebounceMs: number;
  private readonly random: () => number;
  /** In-flight flushes, so a shutdown (or a test) can wait for them. */
  private readonly inFlight = new Set<Promise<void>>();
  private onReported: ((outcome: LightningPresenceReportOutcome) => void) | null;

  constructor(deps: LightningPresenceReporterDeps = {}) {
    this.rpc = deps.rpc ?? defaultRpc;
    this.logger = deps.logger ?? defaultLogger;
    this.now = deps.now ?? Date.now;
    this.debounceMs = deps.debounceMs ?? LIGHTNING_PRESENCE_REPORT_DEBOUNCE_MS;
    this.reconnectDebounceMs =
      deps.reconnectDebounceMs ??
      Math.min(this.debounceMs, LIGHTNING_PRESENCE_RECONNECT_DEBOUNCE_MS);
    this.random = deps.random ?? Math.random;
    this.onReported = deps.onReported ?? null;
  }

  setOnReported(listener: ((outcome: LightningPresenceReportOutcome) => void) | null): void {
    this.onReported = listener;
  }

  disconnected(clusterId: string, playerId: string): void {
    this.note(clusterId, playerId, 'disconnected');
  }

  reconnected(clusterId: string, playerId: string): void {
    this.note(clusterId, playerId, 'reconnected');
  }

  /** Transitions waiting to be sent (diagnostics and tests). */
  pendingCount(): number {
    let n = 0;
    for (const m of this.pending.values()) n += m.size;
    return n;
  }

  private note(clusterId: string, playerId: string, kind: 'disconnected' | 'reconnected'): void {
    if (this.stopped || !isUuid(clusterId) || !isUuid(playerId)) return;
    // The deploy window: the RPC is not there, so a batch would only be dropped.
    if (this.unavailableUntilMs > this.now()) return;
    // A fresh transition is a NEWER fact than any retry in progress: it
    // supersedes the queued reconnect and starts the player's count over.
    this.reconnectRetries.delete(`${clusterId}:${playerId}`);
    let batch = this.pending.get(clusterId);
    if (!batch) {
      batch = new Map();
      this.pending.set(clusterId, batch);
    }
    // The LAST state wins: a drop followed by a return inside the debounce is
    // reported as reconnected, which is the state the database should hold.
    // Each player gets their own deadline: disconnects wait the full 10s grace,
    // reconnects flush fast (2s) so disconnected_at clears immediately.
    const delayMs = kind === 'reconnected' ? this.reconnectDebounceMs : this.debounceMs;
    const dueAtMs = this.now() + delayMs;
    batch.set(playerId, { kind, dueAtMs });
    this.scheduleFlush(clusterId, dueAtMs);
  }

  private scheduleFlush(clusterId: string, dueAtMs: number): void {
    const existingDue = this.timerDueAt.get(clusterId);
    if (existingDue !== undefined && existingDue <= dueAtMs && this.timers.has(clusterId)) return;
    const prev = this.timers.get(clusterId);
    if (prev) clearTimeout(prev);
    const delayMs = Math.max(0, dueAtMs - this.now());
    const timer = setTimeout(() => {
      this.timers.delete(clusterId);
      this.timerDueAt.delete(clusterId);
      const run = this.flushDue(clusterId, false);
      this.inFlight.add(run);
      void run.finally(() => this.inFlight.delete(run));
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();
    this.timers.set(clusterId, timer);
    this.timerDueAt.set(clusterId, dueAtMs);
  }

  /**
   * Send one Cluster's batch now (all pending entries). Never throws; a failed
   * batch's disconnect entries are dropped, its reconnect entries bounded-retried.
   */
  async flush(clusterId: string): Promise<void> {
    await this.flushDue(clusterId, true);
  }

  private async flushDue(clusterId: string, forceAll: boolean): Promise<void> {
    const timer = this.timers.get(clusterId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(clusterId);
      this.timerDueAt.delete(clusterId);
    }
    const pendingBatch = this.pending.get(clusterId);
    if (!pendingBatch || pendingBatch.size === 0) {
      this.pending.delete(clusterId);
      return;
    }
    const nowMs = this.now();
    const batch = new Map<string, 'disconnected' | 'reconnected'>();
    let nextDueAtMs = Number.POSITIVE_INFINITY;
    for (const [playerId, entry] of pendingBatch) {
      if (forceAll || entry.dueAtMs <= nowMs) {
        batch.set(playerId, entry.kind);
        pendingBatch.delete(playerId);
      } else {
        nextDueAtMs = Math.min(nextDueAtMs, entry.dueAtMs);
      }
    }
    if (pendingBatch.size === 0) {
      this.pending.delete(clusterId);
    } else if (Number.isFinite(nextDueAtMs) && !this.stopped) {
      this.scheduleFlush(clusterId, nextDueAtMs);
    }
    if (batch.size === 0) return;
    const disconnected: string[] = [];
    const reconnected: string[] = [];
    for (const [playerId, kind] of batch) {
      (kind === 'disconnected' ? disconnected : reconnected).push(playerId);
    }
    disconnected.sort();
    reconnected.sort();
    try {
      const { data, error } = await this.rpc('fn_lightning_presence_report', {
        p_cluster_id: clusterId,
        p_disconnected: disconnected,
        p_reconnected: reconnected,
        p_now: new Date(this.now()).toISOString(),
      });
      if (!error) {
        for (const playerId of batch.keys()) {
          this.reconnectRetries.delete(`${clusterId}:${playerId}`);
        }
        const payload = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
        if (payload && payload.ok !== false && this.onReported) {
          const disconnectedPlayerIds = extractReportedPlayerIds(payload.disconnected);
          const reconnectedPlayerIds = extractReportedPlayerIds(payload.reconnected);
          if (disconnectedPlayerIds.length > 0 || reconnectedPlayerIds.length > 0) {
            try {
              this.onReported({
                clusterId,
                disconnectedPlayerIds,
                reconnectedPlayerIds,
              });
            } catch {
              /* listener must never disrupt presence flushing */
            }
          }
        }
        return;
      }
      if (isMissingFunctionError(error)) {
        this.noteUnavailable();
        return;
      }
      throw error;
    } catch (err) {
      if (isMissingFunctionError(err)) {
        this.noteUnavailable();
        return;
      }
      // Disconnect entries are dropped, not retried: the next transition
      // reports the same fact, and the matcher's own presence feed never
      // depended on this call. Reconnect entries alone are re-enqueued, or a
      // connected player would sit 'disconnected' until the reaper exits them.
      this.requeueReconnects(clusterId, reconnected);
      if (this.failureLog.shouldLog('report_failed')) {
        this.logger.error(
          `[LightningPresenceReporter:${clusterId}] fn_lightning_presence_report failed; ` +
            'disconnects dropped, reconnects queued for bounded retry',
          err
        );
      }
    }
  }

  /** A failed batch's reconnects go back in the queue, each a bounded number of times. */
  private requeueReconnects(clusterId: string, players: string[]): void {
    if (this.stopped || players.length === 0) return;
    if (this.unavailableUntilMs > this.now()) return;
    let worstAttempt = 0;
    for (const playerId of players) {
      const key = `${clusterId}:${playerId}`;
      const attempts = this.reconnectRetries.get(key) ?? 0;
      if (attempts >= LIGHTNING_PRESENCE_RECONNECT_RETRY_MAX) {
        // Bounded: this player's reconnect is abandoned, as a dropped
        // disconnect would be. The next real transition reports it afresh.
        this.reconnectRetries.delete(key);
        continue;
      }
      const batch = this.pending.get(clusterId);
      // A newer transition queued during the failed send is a newer fact and
      // wins; the retry must never overwrite it.
      if (batch?.has(playerId)) continue;
      this.reconnectRetries.set(key, attempts + 1);
      let target = batch;
      if (!target) {
        target = new Map();
        this.pending.set(clusterId, target);
      }
      target.set(playerId, { kind: 'reconnected', dueAtMs: 0 });
      worstAttempt = Math.max(worstAttempt, attempts + 1);
    }
    if (worstAttempt === 0) return;
    // Backed off from the fast reconnect base (2s -> 2s/4s/8s = 16s total),
    // never the 10s disconnect grace, so returning players clear disconnected_at
    // well before disconnect_timeout_ms (minimum 30s).
    const delay =
      this.reconnectDebounceMs * 2 ** (worstAttempt - 1) +
      Math.floor(this.random() * LIGHTNING_PRESENCE_RECONNECT_RETRY_JITTER_MS);
    const dueAtMs = this.now() + delay;
    const target = this.pending.get(clusterId);
    if (target) {
      for (const playerId of players) {
        const entry = target.get(playerId);
        if (entry && entry.kind === 'reconnected' && entry.dueAtMs === 0) {
          entry.dueAtMs = dueAtMs;
        }
      }
    }
    this.scheduleFlush(clusterId, dueAtMs);
  }

  private noteUnavailable(): void {
    this.unavailableUntilMs = this.now() + LIGHTNING_PRESENCE_REPORT_RETRY_MS;
    this.pending.clear();
    this.reconnectRetries.clear();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.timerDueAt.clear();
    if (this.failureLog.shouldLog('unavailable')) {
      this.logger.warn(
        '[LightningPresenceReporter] fn_lightning_presence_report is not deployed yet; ' +
          'transitions are not reported until it is (the per-pass presence feed still withholds)'
      );
    }
  }

  /** Flush everything pending and stop. Further transitions are ignored. */
  async stop(): Promise<void> {
    this.stopped = true;
    const clusters = [...new Set([...this.pending.keys(), ...this.timers.keys()])];
    await Promise.allSettled(clusters.map((c) => this.flush(c)));
    await Promise.allSettled([...this.inFlight]);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.timerDueAt.clear();
  }
}
