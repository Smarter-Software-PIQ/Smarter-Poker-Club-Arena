/* BACKGROUND SWEEP & BOUNDED SERVICE DATABASE BULKHEADS. */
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
  sourceShare?: number;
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
  tag?: string;
  metricPrefix?: string;
  metricLabel?: string;
  defaultSource?: string;
  useContinuation?: boolean;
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
  private readonly tag: string;
  private readonly metricPrefix: string;
  private readonly metricLabel: string;
  private readonly defaultSource: string;
  private readonly useContinuation: boolean;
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
    this.tag = options.tag ?? 'BackgroundDbBulkhead';
    this.metricPrefix = options.metricPrefix ?? 'poker_background_db_bulkhead';
    this.metricLabel = options.metricLabel ?? 'background sweep';
    this.defaultSource = options.defaultSource ?? 'background';
    this.useContinuation = options.useContinuation !== false;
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
        `[${this.tag}] ${source} ran out its deadline parked after ${Math.round(waitedMs)}ms: inFlight=${this.inFlight}/${this.maxInFlight} held=${held || 'none'} parked=${this.queue.length}`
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
    continuation?: boolean
  ): BackgroundDbPermit | Promise<BackgroundDbPermit> {
    if (this.open) return PASS_THROUGH;
    signal?.throwIfAborted();
    const cont = this.useContinuation ? (continuation ?? isBackgroundDbContinuation()) : false;
    const label = source && source.trim().length > 0 ? source.trim() : this.defaultSource;
    const permit: BackgroundDbPermit = { source: label, released: false };
    const hasBlockingWaiter = cont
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
        continuation: cont,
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
      sourceShare: this.sourceShare,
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
    // Default prefix emits poker_background_db_bulkhead_in_flight et al.
    const p = this.metricPrefix;
    const l = this.metricLabel;
    return [
      `# HELP ${p}_open 1 when the ${l} database bulkhead is open for shutdown (bypassing concurrency bounds), 0 during normal operation`,
      `# TYPE ${p}_open gauge`,
      `${p}_open ${this.open ? 1 : 0}`,
      `# HELP ${p}_in_flight Current in-flight ${l} database calls`,
      `# TYPE ${p}_in_flight gauge`,
      `${p}_in_flight ${this.inFlight}`,
      `# HELP ${p}_max_in_flight Maximum concurrent ${l} database calls permitted`,
      `# TYPE ${p}_max_in_flight gauge`,
      `${p}_max_in_flight ${this.maxInFlight}`,
      `# HELP ${p}_parked_current Current ${l} database calls parked waiting for a bulkhead slot`,
      `# TYPE ${p}_parked_current gauge`,
      `${p}_parked_current ${this.queue.length}`,
      `# HELP ${p}_admitted_total Cumulative ${l} database calls admitted through the bulkhead`,
      `# TYPE ${p}_admitted_total counter`,
      `${p}_admitted_total ${this.admittedTotal}`,
      `# HELP ${p}_parked_total Cumulative ${l} database calls parked by the bulkhead`,
      `# TYPE ${p}_parked_total counter`,
      `${p}_parked_total ${this.parkedTotal}`,
      `# HELP ${p}_park_timeouts_total Cumulative parked ${l} database calls whose caller deadline expired before acquiring a slot`,
      `# TYPE ${p}_park_timeouts_total counter`,
      `${p}_park_timeouts_total ${this.parkTimeoutsTotal}`,
      `# HELP ${p}_refused_full_total Cumulative ${l} database calls refused because the park queue was full`,
      `# TYPE ${p}_refused_full_total counter`,
      `${p}_refused_full_total ${this.refusedFullTotal}`,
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

export const SERVICE_DB_MAX_IN_FLIGHT = 8;
export const SERVICE_DB_MAX_PARKED = 256;
export const SERVICE_DB_SOURCE_SHARE = Math.max(1, Math.floor(SERVICE_DB_MAX_IN_FLIGHT / 2));

export type ServiceDbPermit = BackgroundDbPermit;
export type ServiceDbBulkheadSnapshot = BackgroundDbBulkheadSnapshot;
export type ServiceReadBulkheadOptions = Omit<
  BackgroundDbBulkheadOptions,
  'tag' | 'metricPrefix' | 'metricLabel' | 'defaultSource' | 'useContinuation'
>;

const serviceDbSourceScope = new AsyncLocalStorage<string>();

export function runWithServiceDbSource<T>(source: string, fn: () => T): T {
  const normalized = source && source.trim().length > 0 ? source.trim() : 'service';
  return serviceDbSourceScope.run(normalized, fn);
}

export function classifyServiceDbSource(input: unknown): string {
  const explicit = serviceDbSourceScope.getStore();
  if (explicit && explicit.length > 0) return explicit;
  try {
    const rawUrl =
      typeof Request !== 'undefined' && input instanceof Request ? input.url : String(input ?? '');
    const pathname = rawUrl.startsWith('/') ? rawUrl : new URL(rawUrl).pathname;
    if (pathname.startsWith('/rest/v1/rpc/')) {
      const fn = pathname.slice('/rest/v1/rpc/'.length).split(/[/?#]/)[0];
      if (fn) return `rpc:${fn}`;
    }
    if (pathname.startsWith('/rest/v1/')) {
      const table = pathname.slice('/rest/v1/'.length).split(/[/?#]/)[0];
      if (table) return `table:${table}`;
    }
  } catch {
    /* non-URL test input */
  }
  return 'service';
}

export class ServiceReadBulkhead extends BackgroundDatabaseBulkhead {
  constructor(options: ServiceReadBulkheadOptions = {}) {
    super({
      maxInFlight: SERVICE_DB_MAX_IN_FLIGHT,
      maxParked: SERVICE_DB_MAX_PARKED,
      ...options,
      tag: 'ServiceReadBulkhead',
      metricPrefix: 'poker_service_db_bulkhead',
      metricLabel: 'bounded service',
      defaultSource: 'service',
      useContinuation: false,
    });
  }
}

export const serviceReadBulkhead = new ServiceReadBulkhead();

export function serviceDbBulkheadPrometheusLines(): string[] {
  return serviceReadBulkhead.toPrometheusLines();
}
