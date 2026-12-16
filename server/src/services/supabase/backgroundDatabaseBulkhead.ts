/**
 * BACKGROUND SWEEP DATABASE BULKHEAD (Wave 5B, 2026-12-16).
 *
 * `EventDatabaseBulkhead` bounds tournament-authority PostgREST traffic to 60%
 * of the PostgREST `db_pool` (24 of 40), leaving 16 slots outside tournament
 * reach for live cash dealing/settlement, `leave_pending`, human reads, and
 * service work. Without a separate cap on non-tournament background sweeps
 * (`HorseLifecycleManager`, `HorseDiamondSpinsDriver`, `HorseFleetManager`,
 * `HorseSessionRotator`, `TournamentBrainContext`, `StatsHealthMonitor`,
 * `HorseDailyAudit`, `HorseDataLedgerSync`, `BrainTelemetryFlush`), overlapping
 * periodic sweeps could burst across those 16 non-tournament slots and add tail
 * latency to live cash hand commits and human actions.
 *
 * This bulkhead bounds non-tournament background sweep HTTP calls to
 * `BACKGROUND_DB_MAX_IN_FLIGHT = 4` concurrent requests, leaving at least 12 of
 * the 16 non-tournament pool slots permanently open for live cash tables,
 * `leave_pending`, and human traffic.
 *
 * Engagement rule (enforced in `client.ts`):
 *   ONLY when `bounded && eventKey === null && isInBackgroundDbLane()`.
 *   `maintenanceSupabase` (`eventBulkhead = false`), tournament-authority calls,
 *   live cash dealing/settlement, `leave_pending`, and human requests NEVER
 *   enter this bulkhead.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export const BACKGROUND_DB_MAX_IN_FLIGHT = 4;
export const BACKGROUND_DB_MAX_PARKED = 256;

export interface BackgroundDbPermit {
  readonly source: string | null;
  released: boolean;
}

interface BackgroundWaiter {
  readonly permit: BackgroundDbPermit;
  readonly source: string;
  readonly resolve: (permit: BackgroundDbPermit) => void;
  readonly reject: (reason: unknown) => void;
  readonly signal: AbortSignal | undefined;
  onAbort: (() => void) | undefined;
}

export interface BackgroundDbBulkheadSnapshot {
  open: boolean;
  inFlight: number;
  maxInFlight: number;
  parked: number;
  maxParked: number;
  admittedTotal: number;
  parkedTotal: number;
  parkTimeoutsTotal: number;
  refusedFullTotal: number;
  inFlightBySource: Record<string, number>;
  parkedBySource: Record<string, number>;
}

export interface BackgroundDbBulkheadOptions {
  maxInFlight?: number;
  maxParked?: number;
}

const PASS_THROUGH: BackgroundDbPermit = Object.freeze({ source: null, released: true });

const backgroundDbLane = new AsyncLocalStorage<string>();

/** Run a background sweep boundary inside the non-tournament background DB lane. */
export function runInBackgroundDbLane<T>(source: string, fn: () => T): T {
  const normalized = source && source.trim().length > 0 ? source.trim() : 'background';
  return backgroundDbLane.run(normalized, fn);
}

/**
 * Run `fn` outside the background sweep DB lane (Node 22 safe: uses `.run(undefined, fn)`
 * rather than `.exit()`, matching `dataActorContext.ts`). Hand-critical table actions
 * (leaveTable, foldLeaverNow, addChips, sitOut) invoked from background sweeps MUST use
 * this boundary so live turns, hand completions, and settlements never inherit the 4-slot
 * background bulkhead.
 */
export function runOutsideBackgroundDbLane<T>(fn: () => T): T {
  return backgroundDbLane.run(undefined as unknown as string, fn);
}

/** True when the current async chain executes inside a background sweep lane. */
export function isInBackgroundDbLane(): boolean {
  return backgroundDbLane.getStore() !== undefined;
}

/** Active background lane source label, or null when outside a background sweep. */
export function currentBackgroundDbLaneSource(): string | null {
  return backgroundDbLane.getStore() ?? null;
}

export class BackgroundDatabaseBulkhead {
  private readonly maxInFlight: number;
  private readonly maxParked: number;
  private readonly queue: BackgroundWaiter[] = [];
  private readonly inFlightBySource = new Map<string, number>();
  private inFlight = 0;
  private open = false;
  private admittedTotal = 0;
  private parkedTotal = 0;
  private parkTimeoutsTotal = 0;
  private refusedFullTotal = 0;

  constructor(options: BackgroundDbBulkheadOptions = {}) {
    this.maxInFlight = Math.max(1, options.maxInFlight ?? BACKGROUND_DB_MAX_IN_FLIGHT);
    this.maxParked = Math.max(1, options.maxParked ?? BACKGROUND_DB_MAX_PARKED);
  }

  /**
   * Acquire a background DB slot.
   *
   * Synchronous fast-path when `inFlight < maxInFlight` and no waiters are
   * queued: returns the permit synchronously with zero Promise/timer overhead.
   * Otherwise parks FIFO until a slot frees, `signal` aborts (rejecting with
   * `signal.reason`), or `openForShutdown()` releases all waiters.
   */
  acquire(source: string, signal?: AbortSignal): BackgroundDbPermit | Promise<BackgroundDbPermit> {
    if (this.open) return PASS_THROUGH;
    signal?.throwIfAborted();
    const label = source && source.trim().length > 0 ? source.trim() : 'background';
    const permit: BackgroundDbPermit = { source: label, released: false };
    if (this.queue.length === 0 && this.inFlight < this.maxInFlight) {
      this.inFlight++;
      this.admittedTotal++;
      this.inFlightBySource.set(label, (this.inFlightBySource.get(label) ?? 0) + 1);
      return permit;
    }
    if (this.queue.length >= this.maxParked) {
      this.refusedFullTotal++;
      throw new Error('supabase_timeout');
    }
    this.parkedTotal++;
    return new Promise<BackgroundDbPermit>((resolve, reject) => {
      const waiter: BackgroundWaiter = {
        permit,
        source: label,
        resolve,
        reject,
        signal,
        onAbort: undefined,
      };
      if (signal) {
        waiter.onAbort = () => {
          const at = this.queue.indexOf(waiter);
          if (at < 0) return;
          this.queue.splice(at, 1);
          permit.released = true;
          this.parkTimeoutsTotal++;
          reject(signal.reason);
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.queue.push(waiter);
    });
  }

  /** Return a permit and wake the next FIFO waiter if one is parked. Idempotent. */
  release(permit: BackgroundDbPermit): void {
    if (permit.released || permit.source === null) return;
    permit.released = true;
    this.inFlight = Math.max(0, this.inFlight - 1);
    const prev = this.inFlightBySource.get(permit.source) ?? 0;
    if (prev <= 1) this.inFlightBySource.delete(permit.source);
    else this.inFlightBySource.set(permit.source, prev - 1);
    if (this.open) return;
    this.pump();
  }

  /** Engine shutdown: release every parked waiter and stop bounding new calls. */
  openForShutdown(): void {
    if (this.open) return;
    this.open = true;
    for (const waiter of this.queue.splice(0)) {
      if (waiter.onAbort) waiter.signal?.removeEventListener('abort', waiter.onAbort);
      waiter.permit.released = true;
      waiter.resolve(PASS_THROUGH);
    }
  }

  snapshot(): BackgroundDbBulkheadSnapshot {
    const parkedBySource: Record<string, number> = {};
    for (const w of this.queue) {
      parkedBySource[w.source] = (parkedBySource[w.source] ?? 0) + 1;
    }
    const inFlightBySource: Record<string, number> = {};
    for (const [k, v] of this.inFlightBySource) {
      if (v > 0) inFlightBySource[k] = v;
    }
    return {
      open: this.open,
      inFlight: this.inFlight,
      maxInFlight: this.maxInFlight,
      parked: this.queue.length,
      maxParked: this.maxParked,
      admittedTotal: this.admittedTotal,
      parkedTotal: this.parkedTotal,
      parkTimeoutsTotal: this.parkTimeoutsTotal,
      refusedFullTotal: this.refusedFullTotal,
      inFlightBySource,
      parkedBySource,
    };
  }

  toPrometheusLines(): string[] {
    return [
      '# HELP poker_background_db_bulkhead_open 1 when the background sweep database bulkhead is open for shutdown (bypassing concurrency bounds), 0 during normal operation',
      '# TYPE poker_background_db_bulkhead_open gauge',
      `poker_background_db_bulkhead_open ${this.open ? 1 : 0}`,
      '# HELP poker_background_db_bulkhead_in_flight Current in-flight background sweep database calls',
      '# TYPE poker_background_db_bulkhead_in_flight gauge',
      `poker_background_db_bulkhead_in_flight ${this.inFlight}`,
      '# HELP poker_background_db_bulkhead_max_in_flight Maximum concurrent background sweep database calls permitted',
      '# TYPE poker_background_db_bulkhead_max_in_flight gauge',
      `poker_background_db_bulkhead_max_in_flight ${this.maxInFlight}`,
      '# HELP poker_background_db_bulkhead_parked_current Current background sweep database calls parked waiting for a bulkhead slot',
      '# TYPE poker_background_db_bulkhead_parked_current gauge',
      `poker_background_db_bulkhead_parked_current ${this.queue.length}`,
      '# HELP poker_background_db_bulkhead_admitted_total Cumulative background sweep database calls admitted through the bulkhead',
      '# TYPE poker_background_db_bulkhead_admitted_total counter',
      `poker_background_db_bulkhead_admitted_total ${this.admittedTotal}`,
      '# HELP poker_background_db_bulkhead_parked_total Cumulative background sweep database calls parked by the bulkhead',
      '# TYPE poker_background_db_bulkhead_parked_total counter',
      `poker_background_db_bulkhead_parked_total ${this.parkedTotal}`,
      '# HELP poker_background_db_bulkhead_park_timeouts_total Cumulative parked background sweep database calls whose caller deadline expired before acquiring a slot',
      '# TYPE poker_background_db_bulkhead_park_timeouts_total counter',
      `poker_background_db_bulkhead_park_timeouts_total ${this.parkTimeoutsTotal}`,
      '# HELP poker_background_db_bulkhead_refused_full_total Cumulative background sweep database calls refused because the park queue was full',
      '# TYPE poker_background_db_bulkhead_refused_full_total counter',
      `poker_background_db_bulkhead_refused_full_total ${this.refusedFullTotal}`,
    ];
  }

  private pump(): void {
    while (!this.open && this.inFlight < this.maxInFlight && this.queue.length > 0) {
      const waiter = this.queue.shift()!;
      if (waiter.onAbort) waiter.signal?.removeEventListener('abort', waiter.onAbort);
      if (waiter.signal?.aborted) {
        waiter.permit.released = true;
        this.parkTimeoutsTotal++;
        waiter.reject(waiter.signal.reason);
        continue;
      }
      this.inFlight++;
      this.admittedTotal++;
      this.inFlightBySource.set(waiter.source, (this.inFlightBySource.get(waiter.source) ?? 0) + 1);
      waiter.resolve(waiter.permit);
    }
  }
}

export const backgroundDatabaseBulkhead = new BackgroundDatabaseBulkhead();

/** Prometheus exposition lines for the process-wide background sweep database bulkhead. */
export function backgroundDbBulkheadPrometheusLines(): string[] {
  return backgroundDatabaseBulkhead.toPrometheusLines();
}
