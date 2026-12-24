/**
 * SERVICE READ & UN-LANED SERVICE DATABASE BULKHEAD (Prime-Time Phase 7, Item #6).
 *
 * PostgREST's `DB_POOL_SIZE = 40` is partitioned across:
 *   1. `EventDatabaseBulkhead` (24 of 40 pool slots): tournament-authority traffic.
 *   2. `BackgroundDatabaseBulkhead` (4 of 40 pool slots): non-tournament periodic sweeps.
 *   3. `ServiceReadBulkhead` (8 of 40 pool slots): remaining un-laned bounded `service`
 *      PostgREST traffic (`24 + 4 + 8 = 36 <= 40`).
 *   4. `cashCriticalDbScope` (un-parked fast lane): live cash `ServerTableEngine`
 *      dealing/commits, Lightning hand backend, table/tournament leases, operator
 *      commands, human tournament entry checks, viewer access gates, and direct
 *      player seating actions experience 0 ms service-bulkhead queueing.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { EVENT_DB_TRANSIT_HEADROOM, TransitFloorEstimator } from './eventDatabaseBulkhead.js';

export const SERVICE_DB_MAX_IN_FLIGHT = 8;
export const SERVICE_DB_MAX_PARKED = 256;
export const SERVICE_DB_SOURCE_SHARE = Math.max(1, Math.floor(SERVICE_DB_MAX_IN_FLIGHT / 2));

export interface ServiceDbPermit {
  readonly source: string | null;
  released: boolean;
  admittedAt?: number;
}

interface ServiceWaiter {
  readonly permit: ServiceDbPermit;
  readonly source: string;
  readonly resolve: (permit: ServiceDbPermit) => void;
  readonly reject: (reason: unknown) => void;
  readonly signal: AbortSignal | undefined;
  readonly enqueuedAt: number;
  onAbort: (() => void) | undefined;
}

export interface ServiceDbBulkheadSnapshot {
  open: boolean;
  inFlight: number;
  maxInFlight: number;
  maxOnTheWire: number;
  inTransit: number;
  transitFloorMs: number | null;
  sourceShare: number;
  parked: number;
  maxParked: number;
  admittedTotal: number;
  parkedTotal: number;
  parkTimeoutsTotal: number;
  refusedFullTotal: number;
  inFlightBySource: Record<string, number>;
  parkedBySource: Record<string, number>;
}

export interface ServiceReadBulkheadOptions {
  maxInFlight?: number;
  sourceShare?: number;
  log?: (line: string) => void;
  maxParked?: number;
  transitHeadroom?: number;
  now?: () => number;
}

const PASS_THROUGH: ServiceDbPermit = Object.freeze({ source: null, released: true });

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

export class ServiceReadBulkhead {
  private readonly maxInFlight: number;
  private readonly maxParked: number;
  private readonly maxOnTheWire: number;
  private readonly sourceShare: number;
  private readonly log: (line: string) => void;
  private lastTimeoutLogAt = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;
  private readonly transit = new TransitFloorEstimator();
  private recentAdmissions: ServiceDbPermit[] = [];
  private readonly queue: ServiceWaiter[] = [];
  private readonly inFlightBySource = new Map<string, number>();
  private inFlight = 0;
  private open = false;
  private admittedTotal = 0;
  private parkedTotal = 0;
  private parkTimeoutsTotal = 0;
  private refusedFullTotal = 0;

  constructor(options: ServiceReadBulkheadOptions = {}) {
    this.maxInFlight = Math.max(1, options.maxInFlight ?? SERVICE_DB_MAX_IN_FLIGHT);
    this.maxParked = Math.max(1, options.maxParked ?? SERVICE_DB_MAX_PARKED);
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

  private noteParkTimeout(source: string, waitedMs: number): void {
    try {
      const at = this.now();
      if (at - this.lastTimeoutLogAt < 10_000) return;
      this.lastTimeoutLogAt = at;
      const held = [...this.inFlightBySource].map(([k, v]) => `${k}=${v}`).join(',');
      this.log(
        `[ServiceReadBulkhead] ${source} ran out its deadline parked after ${Math.round(waitedMs)}ms: inFlight=${this.inFlight}/${this.maxInFlight} held=${held || 'none'} parked=${this.queue.length}`
      );
    } catch {
      /* reporting is best-effort */
    }
  }

  private withinShare(source: string): boolean {
    if ((this.inFlightBySource.get(source) ?? 0) < this.sourceShare) return true;
    return !this.queue.some((w) => w.source !== source);
  }

  private transitFloor(at: number): number | null {
    if (this.maxOnTheWire <= this.maxInFlight) return null;
    const floor = this.transit.floorMs(at);
    return floor !== null && floor > 0 ? floor : null;
  }

  private inTransit(at: number): number {
    const floor = this.transitFloor(at);
    const recent = this.recentAdmissions;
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

  private sourceWithinWireCeiling(source: string): boolean {
    if (this.transitFloor(this.now()) === null) return true;
    const maxSourceOnWire = Math.max(this.maxInFlight, this.maxOnTheWire - this.sourceShare);
    return (this.inFlightBySource.get(source) ?? 0) < maxSourceOnWire;
  }

  private hasRoom(): boolean {
    if (this.inFlight >= this.maxOnTheWire) return false;
    if (this.inFlight < this.maxInFlight) return true;
    return this.inFlight - this.inTransit(this.now()) < this.maxInFlight;
  }

  private stampAdmission(permit: ServiceDbPermit): void {
    permit.admittedAt = this.now();
    if (this.maxOnTheWire > this.maxInFlight) this.recentAdmissions.push(permit);
  }

  acquire(source: string, signal?: AbortSignal): ServiceDbPermit | Promise<ServiceDbPermit> {
    if (this.open) return PASS_THROUGH;
    signal?.throwIfAborted();
    const label = source && source.trim().length > 0 ? source.trim() : 'service';
    const permit: ServiceDbPermit = { source: label, released: false };
    const hasBlockingWaiter = this.queue.some((w) => this.sourceWithinWireCeiling(w.source));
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
    return new Promise<ServiceDbPermit>((resolve, reject) => {
      const waiter: ServiceWaiter = {
        permit,
        source: label,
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

  release(permit: ServiceDbPermit, answered = false): void {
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

  openForShutdown(): void {
    if (this.open) return;
    this.open = true;
    for (const waiter of this.queue.splice(0)) {
      if (waiter.onAbort) waiter.signal?.removeEventListener('abort', waiter.onAbort);
      waiter.permit.released = true;
      waiter.resolve(PASS_THROUGH);
    }
  }

  snapshot(): ServiceDbBulkheadSnapshot {
    const parkedBySource: Record<string, number> = {};
    for (const w of this.queue) {
      parkedBySource[w.source] = (parkedBySource[w.source] ?? 0) + 1;
    }
    const inFlightBySource: Record<string, number> = {};
    for (const [k, v] of this.inFlightBySource) {
      if (v > 0) inFlightBySource[k] = v;
    }
    const floor = this.transitFloor(this.now());
    return {
      open: this.open,
      inFlight: this.inFlight,
      maxInFlight: this.maxInFlight,
      maxOnTheWire: this.maxOnTheWire,
      inTransit: this.inTransit(this.now()),
      transitFloorMs: floor === null ? null : Math.round(floor * 10) / 10,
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
    return [
      '# HELP poker_service_db_bulkhead_open 1 when the service database bulkhead is open for shutdown (bypassing concurrency bounds), 0 during normal operation',
      '# TYPE poker_service_db_bulkhead_open gauge',
      `poker_service_db_bulkhead_open ${this.open ? 1 : 0}`,
      '# HELP poker_service_db_bulkhead_in_flight Current in-flight bounded service database calls',
      '# TYPE poker_service_db_bulkhead_in_flight gauge',
      `poker_service_db_bulkhead_in_flight ${this.inFlight}`,
      '# HELP poker_service_db_bulkhead_max_in_flight Maximum concurrent bounded service database pool slots permitted',
      '# TYPE poker_service_db_bulkhead_max_in_flight gauge',
      `poker_service_db_bulkhead_max_in_flight ${this.maxInFlight}`,
      '# HELP poker_service_db_bulkhead_parked_current Current bounded service database calls parked waiting for a bulkhead slot',
      '# TYPE poker_service_db_bulkhead_parked_current gauge',
      `poker_service_db_bulkhead_parked_current ${this.queue.length}`,
      '# HELP poker_service_db_bulkhead_admitted_total Cumulative bounded service database calls admitted through the bulkhead',
      '# TYPE poker_service_db_bulkhead_admitted_total counter',
      `poker_service_db_bulkhead_admitted_total ${this.admittedTotal}`,
      '# HELP poker_service_db_bulkhead_parked_total Cumulative bounded service database calls parked by the bulkhead',
      '# TYPE poker_service_db_bulkhead_parked_total counter',
      `poker_service_db_bulkhead_parked_total ${this.parkedTotal}`,
      '# HELP poker_service_db_bulkhead_park_timeouts_total Cumulative parked bounded service database calls whose caller deadline expired before acquiring a slot',
      '# TYPE poker_service_db_bulkhead_park_timeouts_total counter',
      `poker_service_db_bulkhead_park_timeouts_total ${this.parkTimeoutsTotal}`,
      '# HELP poker_service_db_bulkhead_refused_full_total Cumulative bounded service database calls refused because the park queue was full',
      '# TYPE poker_service_db_bulkhead_refused_full_total counter',
      `poker_service_db_bulkhead_refused_full_total ${this.refusedFullTotal}`,
    ];
  }

  private pump(): void {
    while (!this.open && this.queue.length > 0 && this.hasRoom()) {
      let at = this.queue.findIndex(
        (w) => this.withinShare(w.source) && this.sourceWithinWireCeiling(w.source)
      );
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

export const serviceReadBulkhead = new ServiceReadBulkhead();

export function serviceDbBulkheadPrometheusLines(): string[] {
  return serviceReadBulkhead.toPrometheusLines();
}
