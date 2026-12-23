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
 *
 * THE FOUR ARE POOL CONNECTIONS, NOT ROUND TRIPS (2026-12-16). Like the event
 * bulkhead, this one compared a pool figure with the engine's in-flight count,
 * and a call is in flight for its whole 100+ ms round trip while it holds a
 * connection for about 10 ms. Four on the wire is well under one connection
 * held. In its first four hours on d2f09a6f it parked 13,065 of 82,413 sweep
 * calls and 88 of them ran out their deadline parked: cluster controller
 * passes failed, horse table buy-ins were refused and the tournament brain
 * context could not refresh, with the pool nearly idle. So a call still inside
 * the measured transit floor is not counted against the four (the same
 * TransitFloorEstimator rule as eventDatabaseBulkhead.ts, fed by this
 * bulkhead's own answered calls); with no measurement every call counts as
 * before, and the wire never carries more than EVENT_DB_TRANSIT_HEADROOM times
 * the bound.
 *
 * ONE SLOW SOURCE DOES NOT TAKE EVERY SLOT (2026-12-17). The queue was one
 * FIFO, so a source that sends several long calls at once (the rakeback
 * recompute ran 169 s on Dec 17 07:05 Chicago; the boot burst after every
 * cutover starts every sweep together) could hold all four slots while
 * another source's short call waited out its whole deadline parked: four
 * such time-outs between 07:05 and 07:16 Chicago, nothing saying which
 * source held the slots. Now, while another source is waiting, a source
 * already holding BACKGROUND_DB_SOURCE_SHARE slots is passed over and the
 * oldest waiter of another source goes first; when every waiting source is
 * over its share the queue is plain FIFO again, so nothing can starve. A
 * parked call that runs out its deadline is logged with the sources holding
 * the slots and how long each has held one, so the next one names its cause.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import { EVENT_DB_TRANSIT_HEADROOM, TransitFloorEstimator } from './eventDatabaseBulkhead.js';

export const BACKGROUND_DB_MAX_IN_FLIGHT = 4;
export const BACKGROUND_DB_MAX_PARKED = 256;
/** Slots one source may hold while another source is waiting: half the bound. */
export const BACKGROUND_DB_SOURCE_SHARE = Math.max(1, Math.floor(BACKGROUND_DB_MAX_IN_FLIGHT / 2));

export interface BackgroundDbPermit {
  readonly source: string | null;
  released: boolean;
  /** When the call was let through (bulkhead clock). Set by the bulkhead. */
  admittedAt?: number;
}

interface BackgroundWaiter {
  readonly permit: BackgroundDbPermit;
  readonly source: string;
  readonly continuation: boolean;
  readonly resolve: (permit: BackgroundDbPermit) => void;
  readonly reject: (reason: unknown) => void;
  readonly signal: AbortSignal | undefined;
  readonly enqueuedAt: number;
  onAbort: (() => void) | undefined;
}

export interface BackgroundDbBulkheadSnapshot {
  open: boolean;
  inFlight: number;
  maxInFlight: number;
  /** Hard ceiling on the wire (maxInFlight x transit headroom). */
  maxOnTheWire: number;
  /** In-flight calls still inside the transit floor: not counted against maxInFlight. */
  inTransit: number;
  /** Measured transit floor in ms; null when there is no measurement and every call counts. */
  transitFloorMs: number | null;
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
  /** Slots one source may hold while another source waits; default half the bound. */
  sourceShare?: number;
  log?: (line: string) => void;
  maxParked?: number;
  /** Hard ceiling multiple; 1 restores the plain in-flight bound. */
  transitHeadroom?: number;
  now?: () => number;
}

const PASS_THROUGH: BackgroundDbPermit = Object.freeze({ source: null, released: true });

const backgroundDbLane = new AsyncLocalStorage<string>();
const backgroundDbContinuation = new AsyncLocalStorage<boolean>();

/** Run a background sweep boundary inside the non-tournament background DB lane. */
export function runInBackgroundDbLane<T>(source: string, fn: () => T): T {
  const normalized = source && source.trim().length > 0 ? source.trim() : 'background';
  return backgroundDbLane.run(normalized, fn);
}

/**
 * Mark follow-up enrichment calls of an already-answered primary background read
 * so they complete and populate cache ahead of unstarted primary reads instead of
 * starving at the tail of the park queue under a shared load deadline (2026-12-21).
 */
export function runWithBackgroundDbContinuation<T>(fn: () => T): T {
  return backgroundDbContinuation.run(true, fn);
}

/** True when the current async chain is completing an already-started background read. */
export function isBackgroundDbContinuation(): boolean {
  return backgroundDbContinuation.getStore() === true;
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
  private readonly maxOnTheWire: number;
  private readonly sourceShare: number;
  private readonly log: (line: string) => void;
  private lastTimeoutLogAt = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;
  private readonly transit = new TransitFloorEstimator();
  /** Admitted permits, oldest first, that may still be inside the transit floor. */
  private recentAdmissions: BackgroundDbPermit[] = [];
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
    this.maxOnTheWire = Math.floor(
      this.maxInFlight * Math.max(1, options.transitHeadroom ?? EVENT_DB_TRANSIT_HEADROOM)
    );
    this.now = options.now ?? (() => performance.now());
    this.sourceShare = Math.max(
      1,
      Math.min(this.maxInFlight, options.sourceShare ?? Math.floor(this.maxInFlight / 2))
    );
    this.log = options.log ?? ((line) => console.warn(line));
  }

  /**
   * Name who held the slots when a parked call ran out its deadline. At most
   * one line every ten seconds; reporting must never disturb a request.
   */
  private noteParkTimeout(source: string, waitedMs: number): void {
    try {
      const at = this.now();
      if (at - this.lastTimeoutLogAt < 10_000) return;
      this.lastTimeoutLogAt = at;
      const held = [...this.inFlightBySource].map(([k, v]) => `${k}=${v}`).join(',');
      this.log(
        `[BackgroundDbBulkhead] ${source} ran out its deadline parked after ${Math.round(waitedMs)}ms: inFlight=${this.inFlight}/${this.maxInFlight} held=${held || 'none'} parked=${this.queue.length}`
      );
    } catch {
      /* reporting is best-effort */
    }
  }

  /** Whether `source` may take a slot now without passing over another source's waiter. */
  private withinShare(source: string): boolean {
    if ((this.inFlightBySource.get(source) ?? 0) < this.sourceShare) return true;
    return !this.queue.some((w) => w.source !== source);
  }

  /** The measured transit floor, or null when every call must count. */
  private transitFloor(at: number): number | null {
    if (this.maxOnTheWire <= this.maxInFlight) return null;
    const floor = this.transit.floorMs(at);
    return floor !== null && floor > 0 ? floor : null;
  }

  /** In-flight calls still inside the transit floor; they hold no connection yet. */
  private inTransit(at: number): number {
    const floor = this.transitFloor(at);
    const recent = this.recentAdmissions;
    // With nothing to measure against, keep the list bounded by age alone.
    const horizon = floor ?? 1_000;
    let keepFrom = 0;
    while (
      keepFrom < recent.length &&
      (recent[keepFrom].released || at - (recent[keepFrom].admittedAt ?? at) >= horizon)
    ) {
      keepFrom++;
    }
    if (keepFrom > 0) recent.splice(0, keepFrom);
    if (floor === null) return 0;
    let young = 0;
    for (const permit of recent) {
      if (!permit.released && at - (permit.admittedAt ?? at) < floor) young++;
    }
    return young;
  }

  /**
   * Under a measured transit floor, one source may occupy up to
   * `maxOnTheWire - sourceShare` wire slots (10 of 12 at default bounds),
   * permanently leaving at least `sourceShare` (2) wire slots open for other
   * sweeps (`TournamentBrainContext`, `HorseFleetManager`, `HorseSessionRotator`).
   * With no transit measurement (`transitFloor === null`), a sole active source
   * may still use every held slot (`maxInFlight`), as before.
   */
  private sourceWithinWireCeiling(source: string): boolean {
    if (this.transitFloor(this.now()) === null) return true;
    const maxSourceOnWire = Math.max(this.maxInFlight, this.maxOnTheWire - this.sourceShare);
    return (this.inFlightBySource.get(source) ?? 0) < maxSourceOnWire;
  }

  /** Room under the bound: calls past the floor against it, every call against the ceiling. */
  private hasRoom(): boolean {
    if (this.inFlight >= this.maxOnTheWire) return false;
    if (this.inFlight < this.maxInFlight) return true;
    return this.inFlight - this.inTransit(this.now()) < this.maxInFlight;
  }

  private stampAdmission(permit: BackgroundDbPermit): void {
    permit.admittedAt = this.now();
    if (this.maxOnTheWire > this.maxInFlight) this.recentAdmissions.push(permit);
  }

  /**
   * Acquire a background DB slot.
   *
   * Synchronous fast-path when `inFlight < maxInFlight` and no waiters are
   * queued: returns the permit synchronously with zero Promise/timer overhead.
   * Otherwise parks FIFO until a slot frees, `signal` aborts (rejecting with
   * `signal.reason`), or `openForShutdown()` releases all waiters.
   */
  acquire(
    source: string,
    signal?: AbortSignal,
    continuation = isBackgroundDbContinuation()
  ): BackgroundDbPermit | Promise<BackgroundDbPermit> {
    if (this.open) return PASS_THROUGH;
    signal?.throwIfAborted();
    const label = source && source.trim().length > 0 ? source.trim() : 'background';
    const permit: BackgroundDbPermit = { source: label, released: false };
    const hasBlockingWaiter = continuation
      ? this.queue.some((w) => w.continuation && this.sourceWithinWireCeiling(w.source))
      : this.queue.some((w) => this.sourceWithinWireCeiling(w.source));
    if (!hasBlockingWaiter && this.hasRoom() && this.sourceWithinWireCeiling(label)) {
      this.stampAdmission(permit);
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
        continuation,
        resolve,
        reject,
        signal,
        enqueuedAt: this.now(),
        onAbort: undefined,
      };
      if (signal) {
        waiter.onAbort = () => {
          const at = this.queue.indexOf(waiter);
          if (at < 0) return;
          this.queue.splice(at, 1);
          permit.released = true;
          this.parkTimeoutsTotal++;
          this.noteParkTimeout(label, this.now() - waiter.enqueuedAt);
          reject(signal.reason);
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.queue.push(waiter);
    });
  }

  /**
   * Return a permit and wake the next FIFO waiter if one is parked. Idempotent.
   * `answered` says the database answered this call (any HTTP status under
   * 500): only an answered call measures the round trip.
   */
  release(permit: BackgroundDbPermit, answered = false): void {
    if (permit.released || permit.source === null) return;
    permit.released = true;
    if (answered && permit.admittedAt !== undefined && !this.open) {
      const answeredAt = this.now();
      this.transit.record(answeredAt - permit.admittedAt, answeredAt);
    }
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
      maxOnTheWire: this.maxOnTheWire,
      inTransit: this.inTransit(this.now()),
      transitFloorMs: (() => {
        const floor = this.transitFloor(this.now());
        return floor === null ? null : Math.round(floor * 10) / 10;
      })(),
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
    while (!this.open && this.queue.length > 0 && this.hasRoom()) {
      // Continuation calls finishing an already-answered primary read go ahead of
      // unstarted primary reads so shared-deadline loads finish and populate cache;
      // within each tier, the oldest waiter whose source is within its share goes
      // first, falling back to FIFO among sources under their per-source wire ceiling.
      let at = this.queue.findIndex(
        (w) =>
          w.continuation && this.withinShare(w.source) && this.sourceWithinWireCeiling(w.source)
      );
      if (at < 0) {
        at = this.queue.findIndex((w) => w.continuation && this.sourceWithinWireCeiling(w.source));
      }
      if (at < 0) {
        at = this.queue.findIndex(
          (w) => this.withinShare(w.source) && this.sourceWithinWireCeiling(w.source)
        );
      }
      if (at < 0) at = this.queue.findIndex((w) => this.sourceWithinWireCeiling(w.source));
      if (at < 0) return;
      const [waiter] = this.queue.splice(at, 1);
      if (waiter.onAbort) waiter.signal?.removeEventListener('abort', waiter.onAbort);
      if (waiter.signal?.aborted) {
        waiter.permit.released = true;
        this.parkTimeoutsTotal++;
        this.noteParkTimeout(waiter.source, this.now() - waiter.enqueuedAt);
        waiter.reject(waiter.signal.reason);
        continue;
      }
      this.stampAdmission(waiter.permit);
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
