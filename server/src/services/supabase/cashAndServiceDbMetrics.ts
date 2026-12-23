/**
 * NON-BULKHEAD CASH & SERVICE POSTGREST OBSERVABILITY (Phase 2 Item 11, 2026-12-21).
 *
 * PostgREST's `DB_POOL_SIZE = 40` is partitioned across three runtime planes:
 *   1. `EventDatabaseBulkhead` (24 of 40 pool slots): tournament-authority traffic.
 *   2. `BackgroundDatabaseBulkhead` (4 of 40 pool slots): non-tournament periodic sweeps.
 *   3. `CashAndServiceDbTracker` (remaining 12–16 pool slots): live cash table dealing,
 *      hand settlement, `leave_pending`, human reads, and un-laned service traffic.
 *
 * Unlike the event and background bulkheads, live cash and human traffic NEVER
 * parks here — this tracker is 100% passive and synchronous (`onStart` / `onEnd`),
 * closing the final observability blind spot so `/health` (`cashAndServiceDb`) and
 * `/metrics` (`poker_cash_service_db_*`) account for all 40/40 `db_pool` slots and
 * supply a live `transitFloorMs` estimate for transit-aware pre-deal overlap hedging
 * on cash tables.
 */
import { TransitFloorEstimator } from './eventDatabaseBulkhead.js';

export const POSTGREST_DB_POOL_SIZE = 40;
export const CASH_AND_SERVICE_RESERVED_POOL_SHARE = 12; // 40 - 24 (event) - 4 (background)
export const CASH_AND_SERVICE_UNALLOCATED_HEADROOM = 16; // 40 - 24 (event)

export interface CashAndServiceDbAttempt {
  readonly startedAt: number;
  ended: boolean;
}

export interface CashAndServiceDbSnapshot {
  dbPoolSize: number;
  reservedPoolShare: number;
  unallocatedPoolHeadroom: number;
  inFlight: number;
  inTransit: number;
  poolHeldEstimate: number;
  peakInFlight: number;
  peakPoolHeldEstimate: number;
  transitFloorMs: number | null;
  admittedTotal: number;
  failuresTotal: number;
}

export class CashAndServiceDbTracker {
  private readonly now: () => number;
  private transitFloor = new TransitFloorEstimator();
  private readonly active = new Set<CashAndServiceDbAttempt>();
  private peakInFlight = 0;
  private peakPoolHeldEstimate = 0;
  private admittedTotal = 0;
  private failuresTotal = 0;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? (() => performance.now());
  }

  onStart(): CashAndServiceDbAttempt {
    const attempt: CashAndServiceDbAttempt = {
      startedAt: this.now(),
      ended: false,
    };
    this.active.add(attempt);
    this.admittedTotal++;
    const currentInFlight = this.active.size;
    if (currentInFlight > this.peakInFlight) {
      this.peakInFlight = currentInFlight;
    }
    if (this.transitFloor.floorMs(attempt.startedAt) !== null) {
      const held = Math.max(0, currentInFlight - this.countInTransit(attempt.startedAt));
      if (held > this.peakPoolHeldEstimate) {
        this.peakPoolHeldEstimate = held;
      }
    }
    return attempt;
  }

  onEnd(
    attempt: CashAndServiceDbAttempt,
    answeredUnder500: boolean,
    failed = false,
    durationMsOverride?: number
  ): void {
    if (!attempt || attempt.ended) return;
    attempt.ended = true;
    this.active.delete(attempt);
    if (failed) {
      this.failuresTotal++;
    }
    if (answeredUnder500) {
      const endedAt = this.now();
      const durationMs =
        typeof durationMsOverride === 'number' && Number.isFinite(durationMsOverride)
          ? Math.max(0, durationMsOverride)
          : Math.max(0, endedAt - attempt.startedAt);
      this.transitFloor.record(durationMs, endedAt);
      if (this.transitFloor.floorMs(endedAt) !== null) {
        const held = Math.max(0, this.active.size - this.countInTransit(endedAt));
        if (held > this.peakPoolHeldEstimate) {
          this.peakPoolHeldEstimate = held;
        }
      }
    }
  }

  private countInTransit(atMs: number): number {
    const floor = this.transitFloor.floorMs(atMs);
    if (floor === null || floor <= 0) return 0;
    let count = 0;
    for (const attempt of this.active) {
      if (atMs - attempt.startedAt < floor) count++;
    }
    return count;
  }

  snapshot(): CashAndServiceDbSnapshot {
    const now = this.now();
    const inFlight = this.active.size;
    const transitFloorMs = this.transitFloor.floorMs(now);
    const inTransit = this.countInTransit(now);
    const poolHeldEstimate = Math.max(0, inFlight - inTransit);
    if (transitFloorMs !== null && poolHeldEstimate > this.peakPoolHeldEstimate) {
      this.peakPoolHeldEstimate = poolHeldEstimate;
    }
    return {
      dbPoolSize: POSTGREST_DB_POOL_SIZE,
      reservedPoolShare: CASH_AND_SERVICE_RESERVED_POOL_SHARE,
      unallocatedPoolHeadroom: CASH_AND_SERVICE_UNALLOCATED_HEADROOM,
      inFlight,
      inTransit,
      poolHeldEstimate,
      peakInFlight: this.peakInFlight,
      peakPoolHeldEstimate: this.peakPoolHeldEstimate,
      transitFloorMs: transitFloorMs === null ? null : Math.round(transitFloorMs * 10) / 10,
      admittedTotal: this.admittedTotal,
      failuresTotal: this.failuresTotal,
    };
  }

  toPrometheusLines(): string[] {
    const s = this.snapshot();
    return [
      '# HELP poker_cash_service_db_in_flight Non-bulkhead cash and service PostgREST requests currently on the wire',
      '# TYPE poker_cash_service_db_in_flight gauge',
      `poker_cash_service_db_in_flight ${s.inFlight}`,
      '# HELP poker_cash_service_db_in_transit Non-bulkhead cash and service requests still inside the measured transit floor',
      '# TYPE poker_cash_service_db_in_transit gauge',
      `poker_cash_service_db_in_transit ${s.inTransit}`,
      '# HELP poker_cash_service_db_pool_held_estimate Estimated PostgREST db_pool connections currently held by cash and service requests',
      '# TYPE poker_cash_service_db_pool_held_estimate gauge',
      `poker_cash_service_db_pool_held_estimate ${s.poolHeldEstimate}`,
      '# HELP poker_cash_service_db_pool_held_estimate_peak Peak estimated PostgREST db_pool connections held concurrently by cash and service requests since boot',
      '# TYPE poker_cash_service_db_pool_held_estimate_peak gauge',
      `poker_cash_service_db_pool_held_estimate_peak ${s.peakPoolHeldEstimate}`,
      '# HELP poker_cash_service_db_in_flight_peak Peak concurrent non-bulkhead cash and service PostgREST requests observed since boot',
      '# TYPE poker_cash_service_db_in_flight_peak gauge',
      `poker_cash_service_db_in_flight_peak ${s.peakInFlight}`,
      '# HELP poker_cash_service_db_transit_floor_ms Measured transit floor in milliseconds for cash and service PostgREST traffic (0 when unmeasured)',
      '# TYPE poker_cash_service_db_transit_floor_ms gauge',
      `poker_cash_service_db_transit_floor_ms ${s.transitFloorMs ?? 0}`,
      '# HELP poker_cash_service_db_admitted_total Total non-bulkhead cash and service PostgREST attempts started (zero parking)',
      '# TYPE poker_cash_service_db_admitted_total counter',
      `poker_cash_service_db_admitted_total ${s.admittedTotal}`,
      '# HELP poker_cash_service_db_failures_total Total non-bulkhead cash and service PostgREST attempts that threw transport or timeout errors',
      '# TYPE poker_cash_service_db_failures_total counter',
      `poker_cash_service_db_failures_total ${s.failuresTotal}`,
    ];
  }

  resetForTest(): void {
    this.active.clear();
    this.peakInFlight = 0;
    this.peakPoolHeldEstimate = 0;
    this.admittedTotal = 0;
    this.failuresTotal = 0;
    this.transitFloor = new TransitFloorEstimator();
  }
}

export const cashAndServiceDbMetrics = new CashAndServiceDbTracker();

export function cashAndServiceDbPrometheusLines(): string[] {
  return cashAndServiceDbMetrics.toPrometheusLines();
}
