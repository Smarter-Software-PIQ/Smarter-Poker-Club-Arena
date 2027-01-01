/**
 * DETERMINISTIC MULTI-TOURNAMENT STORM SOAK REGRESSION TEST (Wave 5B).
 *
 * Exercises 1 real `EventDatabaseBulkhead` at exact production sizing
 * (`DB_POOL_SIZE = 40`: `maxAllEvents = 24`, `maxAllEventsNonHigh = 16`,
 * `maxPerEvent = 16`, `maxRebuyPerEvent = 3`, `maxAllEventsRebuy = 9`) under
 * 7 concurrent `TournamentManagerEliminations` (`mtt-1..mtt-7`), 3 with parked
 * gap-balance source tables, a 90% horse rebuy storm (4–8 s serialized rebuy
 * convoy), continuous `midhand` + `normal` flood, and periodic `high`-priority
 * between-hands calls every 200 ms.
 *
 * Strictly asserts at every 50 ms tick:
 *  - `parkedByPriority.high === 0` (0 ms queue wait for every high-priority call)
 *  - `nonHighInFlight <= 16`
 *  - active `serialized_rebuy <= 9` (and per-event `<= 3`)
 *  - every parked tournament's `tryTournamentRebuys` yields in `<= 350 ms`
 *  - single deduplicated `process_tournament_rebuy` RPC per `(userId, bustHandNumber)`
 *    with settlement wakeup (`requestEliminationSweep`)
 *  - zero leaked bulkhead slots on drain
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT,
  ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT,
  DB_POOL_SIZE,
  EVENT_DB_MAX_IN_FLIGHT,
  EVENT_DB_REBUY_MAX_IN_FLIGHT,
  EventDatabaseBulkhead,
  classifyEventDbConcurrencyLane,
  classifyEventDbPriority,
  getEventDbPriorityOverride,
  type EventDbPermit,
} from '../services/supabase/eventDatabaseBulkhead.js';

const SOAK_START_MS = Date.UTC(2026, 11, 16, 4, 0, 0);

const wire = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
}));

vi.mock('../services/supabase/client.js', () => ({
  supabase: { rpc: wire.rpc, from: wire.from },
  maintenanceSupabase: { rpc: wire.rpc, from: wire.from },
}));
vi.mock('../maintenance/freezeState.js', () => ({
  isMaintenanceFrozen: () => false,
  isTerminalSettlementFrozen: () => false,
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  reportWarning: vi.fn(),
}));

const { TournamentManagerEliminations } = await import('./TournamentManagerEliminations.js');
const { horseChoosesTournamentRebuy } = await import('./horseTournamentRebuyChoice.js');

const MTT_IDS = Array.from({ length: 7 }, (_, i) => `aaaaaaaa-0000-4000-8000-00000000000${i + 1}`);
const PARKED_MTTS = new Set(MTT_IDS.slice(0, 3));
const BUST_HAND = 42;

/** Deterministically pick `count` horse UUIDs that will choose to rebuy (~90% storm). */
function pickStormHorses(
  tournamentId: string,
  willingCount: number,
  decliningCount: number
): {
  all: string[];
  willing: string[];
  declining: string[];
} {
  const willing: string[] = [];
  const declining: string[] = [];
  for (let n = 1; willing.length < willingCount || declining.length < decliningCount; n++) {
    const id = `cccccccc-${tournamentId.slice(-4)}-4000-8000-${String(n).padStart(12, '0')}`;
    if (horseChoosesTournamentRebuy(tournamentId, id, BUST_HAND)) {
      if (willing.length < willingCount) willing.push(id);
    } else if (declining.length < decliningCount) {
      declining.push(id);
    }
  }
  return { all: [...willing, ...declining], willing, declining };
}

beforeEach(() => {
  vi.useFakeTimers({ now: SOAK_START_MS });
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('MultiTournamentStormSoak (Wave 5B production-sized EventDatabaseBulkhead soak)', () => {
  it('preserves 0ms high-priority headroom, <=16 nonHigh, <=9 rebuy, <=350ms parked yield, deduped RPCs, and zero slot leaks across 7 MTTs', async () => {
    expect(DB_POOL_SIZE).toBe(40);
    expect(ALL_EVENTS_DB_MAX_IN_FLIGHT).toBe(24);
    expect(ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT).toBe(16);
    expect(EVENT_DB_MAX_IN_FLIGHT).toBe(16);
    expect(EVENT_DB_REBUY_MAX_IN_FLIGHT).toBe(3);
    expect(ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT).toBe(9);

    const bulkhead = new EventDatabaseBulkhead({
      maxAllEvents: ALL_EVENTS_DB_MAX_IN_FLIGHT,
      maxAllEventsNonHigh: ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT,
      maxPerEvent: EVENT_DB_MAX_IN_FLIGHT,
      maxRebuyPerEvent: EVENT_DB_REBUY_MAX_IN_FLIGHT,
      maxAllEventsRebuy: ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT,
      // This soak's simulated calls have no round trip: every millisecond a
      // call is out, it holds a connection. That is an engine next to its
      // database, where the pool-fraction bounds are the plain in-flight
      // counts (transit headroom 1). The transit-aware counting has its own
      // law: aCallInTransitHoldsNoPoolConnection.law.test.ts.
      transitHeadroom: 1,
      now: () => Date.now(),
      random: () => 0.5,
      log: () => {},
    });

    // Track active serialized_rebuy counts (global + per-event) and high-priority wait times.
    let activeRebuysGlobal = 0;
    let peakRebuysGlobal = 0;
    let peakNonHighGlobal = 0;
    let peakParkedRebuy = 0;
    let peakParkedNonHigh = 0;
    const activeRebuysByEvent = new Map<string, number>();
    const peakRebuysByEvent = new Map<string, number>();
    let highCallsCompleted = 0;
    let maxHighQueueWaitMs = 0;
    let midhandCallsCompleted = 0;
    let normalCallsCompleted = 0;

    // Deduplication proof: count process_tournament_rebuy RPCs per (tournamentId, userId, hand).
    const rebuyRpcCalls = new Map<string, number>();
    let rebuyDurationSeq = 0;

    // Helper: route any simulated DB call through the REAL production-sized bulkhead.
    async function throughBulkhead<T>(
      eventKey: string,
      url: string,
      durationMs: number,
      run: () => T,
      explicitPriority?: 'high' | 'midhand' | 'normal'
    ): Promise<T> {
      const priority =
        explicitPriority ?? getEventDbPriorityOverride() ?? classifyEventDbPriority(url);
      const lane = classifyEventDbConcurrencyLane(url);
      const enqueuedAt = Date.now();
      const acquired = bulkhead.acquire(eventKey, undefined, priority, lane);
      const permit: EventDbPermit = acquired instanceof Promise ? await acquired : acquired;
      const waitMs = Date.now() - enqueuedAt;
      if (priority === 'high') {
        maxHighQueueWaitMs = Math.max(maxHighQueueWaitMs, waitMs);
      }
      if (lane === 'serialized_rebuy') {
        activeRebuysGlobal++;
        peakRebuysGlobal = Math.max(peakRebuysGlobal, activeRebuysGlobal);
        const nextEv = (activeRebuysByEvent.get(eventKey) ?? 0) + 1;
        activeRebuysByEvent.set(eventKey, nextEv);
        peakRebuysByEvent.set(eventKey, Math.max(peakRebuysByEvent.get(eventKey) ?? 0, nextEv));
      }
      try {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, durationMs);
        });
        return run();
      } finally {
        if (lane === 'serialized_rebuy') {
          activeRebuysGlobal--;
          activeRebuysByEvent.set(eventKey, (activeRebuysByEvent.get(eventKey) ?? 1) - 1);
        }
        // Slow successful rebuys return 'slow', healthy calls return 'ok'.
        bulkhead.release(permit, durationMs > 2_000 ? 'slow' : 'ok');
      }
    }

    // Build 7 concurrent TournamentManagerEliminations with 90% willing horses (9 willing + 1 declining = 10 each).
    const rosterByMtt = new Map<
      string,
      { all: string[]; willing: string[]; declining: string[] }
    >();
    const managers: Array<{
      id: string;
      parked: boolean;
      mgr: any;
      wakeCalls: number;
    }> = [];

    for (const mttId of MTT_IDS) {
      const horses = pickStormHorses(mttId, 9, 1);
      rosterByMtt.set(mttId, horses);
      const parked = PARKED_MTTS.has(mttId);
      const entry = {
        id: mttId,
        parked,
        wakeCalls: 0,
        mgr: null as any,
      };
      entry.mgr = Object.assign(Object.create(TournamentManagerEliminations.prototype), {
        tournamentId: mttId,
        lifecycleJobs: new Set<Promise<unknown>>(),
        tournamentCache: { is_rebuy: true, is_reentry: true, free_buy: false },
        currentLevel: 4,
        running: true,
        eliminationSweepDeadlineAt: Date.now() + 60_000,
        eliminationMutationBatchOpen: true,
        shouldYieldSweepForParkedBoundaryBalance: () => parked,
        eliminationMutationAllowed: () => true,
        requestEliminationSweep: vi.fn(() => {
          entry.wakeCalls++;
        }),
        requestUrgentEliminationSweepAfter: vi.fn(),
      });
      managers.push(entry);
    }

    // Wire supabase.from and supabase.rpc through the REAL bulkhead.
    wire.from.mockImplementation((table: string) => {
      if (table === 'profiles') {
        let asked: string[] = [];
        const q: Record<string, unknown> = {};
        q.select = vi.fn(() => q);
        q.in = vi.fn((_col: string, list: string[]) => {
          asked = list;
          return q;
        });
        q.eq = vi.fn(async () => {
          const eventId = MTT_IDS.find((id) => asked[0]?.includes(id.slice(-4))) ?? MTT_IDS[0]!;
          return throughBulkhead(eventId, 'https://db.invalid/rest/v1/profiles', 10, () => ({
            data: asked.map((id) => ({ id })),
            error: null,
          }));
        });
        return q;
      }
      throw new Error(`unexpected table ${table}`);
    });

    wire.rpc.mockImplementation(async (name: string, args: Record<string, unknown> = {}) => {
      const eventId = String(args.p_tournament_id ?? MTT_IDS[0]);
      if (name === 'fn_ca_tournament_rebuy_window') {
        return throughBulkhead(
          eventId,
          'https://db.invalid/rest/v1/rpc/fn_ca_tournament_rebuy_window',
          10,
          () => ({ data: { open: true }, error: null })
        );
      }
      if (name === 'fn_ca_rebuy_field_depth') {
        return throughBulkhead(
          eventId,
          'https://db.invalid/rest/v1/rpc/fn_ca_rebuy_field_depth',
          10,
          () => ({ data: { players_left: 500, entries: 1000, paid_places: 100 }, error: null })
        );
      }
      if (name === 'fn_decline_tournament_rebuy') {
        return throughBulkhead(
          eventId,
          'https://db.invalid/rest/v1/rpc/fn_decline_tournament_rebuy',
          20,
          () => ({ data: { ok: true, declined: true }, error: null })
        );
      }
      if (name === 'process_tournament_rebuy') {
        const userId = String(args.p_user_id);
        const dedupKey = `${eventId}:${userId}:${BUST_HAND}`;
        rebuyRpcCalls.set(dedupKey, (rebuyRpcCalls.get(dedupKey) ?? 0) + 1);
        // 4–8s serialized rebuy convoy (deterministic 4000, 5000, 6000, 7000, 8000 ms).
        const convoyMs = 4_000 + (rebuyDurationSeq++ % 5) * 1_000;
        return throughBulkhead(
          eventId,
          'https://db.invalid/rest/v1/rpc/process_tournament_rebuy',
          convoyMs,
          () => ({ data: { success: true }, error: null })
        );
      }
      throw new Error(`unexpected rpc ${name}`);
    });

    // Launch continuous background midhand + normal flood across all 7 MTTs
    // (7 midhand + 4 normal continuous workers rotating across all 7 MTTs at 15 ms RTT)
    // so all 16 non-high slots stay 100% saturated alongside the 9 active 4–8 s serialized rebuys.
    let stormActive = true;
    const floodJobs: Promise<void>[] = [];
    for (let i = 0; i < 11; i++) {
      const isMidhand = i < MTT_IDS.length;
      const url = isMidhand
        ? 'https://db.invalid/rest/v1/rpc/save_hand_state_snapshot'
        : 'https://db.invalid/rest/v1/table_seats?select=id';
      const priority = isMidhand ? ('midhand' as const) : ('normal' as const);
      floodJobs.push(
        (async () => {
          let seq = i;
          while (stormActive) {
            const eventId = MTT_IDS[seq++ % MTT_IDS.length]!;
            await throughBulkhead(
              eventId,
              url,
              15,
              () => {
                if (isMidhand) midhandCallsCompleted++;
                else normalCallsCompleted++;
              },
              priority
            );
          }
        })()
      );
    }

    // Track parked tournament tryTournamentRebuys yield durations.
    const parkedYieldDurationsMs: Array<{ mttId: string; startedAt: number; dur: number }> = [];
    const sweepPromises: Promise<unknown>[] = [];

    const runSweepForManager = (m: (typeof managers)[number], batchSlice: string[]) => {
      const handNumbers = new Map(batchSlice.map((u) => [u, BUST_HAND]));
      const nowMs = Date.now();
      const timings = new Map(
        batchSlice.map((u) => [
          u,
          { handNumber: BUST_HAND, bustAtMs: nowMs - 20_000, promptUntilMs: nowMs + 10_000 },
        ])
      );
      const startedAt = Date.now();
      const p = m.mgr.tryTournamentRebuys(batchSlice, handNumbers, timings).then((res: unknown) => {
        if (m.parked) {
          parkedYieldDurationsMs.push({
            mttId: m.id.slice(-4),
            startedAt: startedAt - SOAK_START_MS,
            dur: Date.now() - startedAt,
          });
        }
        return res;
      });
      sweepPromises.push(p);
      return p;
    };

    // Wave 1 (t = 0): hit all 7 managers with 1 declining + 4 willing busted horses (rebuy convoy).
    for (const m of managers) {
      const roster = rosterByMtt.get(m.id)!;
      runSweepForManager(m, [roster.declining[0]!, ...roster.willing.slice(0, 4)]);
    }

    const highJobs: Promise<void>[] = [];
    // A seat move is no longer a general between-hands call: it takes the event's
    // change lane in Postgres, so it waits for that lane in the engine
    // (eventDatabaseBulkhead.test.ts, "an event's change lane"). Ending a hand is.
    const HIGH_RPCS = [
      'fn_f06_begin_hand',
      'fn_f06_finish_hand',
      'insert_hole_cards',
      'fn_f06_allocate_hand_number',
    ];

    // Step simulated time in exact 50 ms ticks for 10 seconds of active storm.
    const STORM_TICKS = 200; // 200 * 50ms = 10,000 ms
    let highSeq = 0;
    for (let tick = 1; tick <= STORM_TICKS; tick++) {
      await vi.advanceTimersByTimeAsync(50);

      // Every 200 ms: fire high-priority between-hands calls across the 7 tournaments.
      if (tick % 4 === 0) {
        const eventId = MTT_IDS[highSeq % MTT_IDS.length]!;
        const rpcName = HIGH_RPCS[highSeq % HIGH_RPCS.length]!;
        highSeq++;
        highJobs.push(
          throughBulkhead(eventId, `https://db.invalid/rest/v1/rpc/${rpcName}`, 40, () => {
            highCallsCompleted++;
          })
        );
      }

      // At t = 500 ms and t = 1,000 ms: re-run tryTournamentRebuys with the SAME
      // pending busted horses to verify deduplication (1 RPC per (userId, bustHandNumber))
      // AND <= 350 ms parked yield on repeat sweeps while purchases are still in flight.
      if (tick === 10 || tick === 20) {
        for (const m of managers) {
          const roster = rosterByMtt.get(m.id)!;
          runSweepForManager(m, roster.willing.slice(0, 4));
        }
      }

      // Strictly assert ALL bulkhead invariants at EVERY 50 ms tick!
      const snap = bulkhead.snapshot();
      peakNonHighGlobal = Math.max(peakNonHighGlobal, snap.nonHighInFlight);
      peakParkedRebuy = Math.max(peakParkedRebuy, snap.parkedByPriority.rebuy);
      peakParkedNonHigh = Math.max(
        peakParkedNonHigh,
        snap.parkedByPriority.midhand + snap.parkedByPriority.normal
      );
      expect(snap.parkedByPriority.high, `tick ${tick}: high priority must never park`).toBe(0);
      expect(snap.nonHighInFlight, `tick ${tick}: nonHighInFlight exceeded 16`).toBeLessThanOrEqual(
        ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT
      );
      expect(
        activeRebuysGlobal,
        `tick ${tick}: active serialized_rebuy exceeded 9`
      ).toBeLessThanOrEqual(ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT);
      for (const [ev, count] of activeRebuysByEvent) {
        expect(count, `tick ${tick} (${ev}): per-event rebuy exceeded 3`).toBeLessThanOrEqual(
          EVENT_DB_REBUY_MAX_IN_FLIGHT
        );
      }
      expect(snap.totalInFlight).toBeLessThanOrEqual(ALL_EVENTS_DB_MAX_IN_FLIGHT);
    }

    // Stop launching new flood work and drain all in-flight rebuys/sweeps/high calls.
    stormActive = false;
    for (let drainTick = 0; drainTick < 600; drainTick++) {
      await vi.advanceTimersByTimeAsync(50);
      const snap = bulkhead.snapshot();
      expect(snap.parkedByPriority.high).toBe(0);
      expect(snap.nonHighInFlight).toBeLessThanOrEqual(ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT);
      expect(activeRebuysGlobal).toBeLessThanOrEqual(ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT);
      if (
        snap.totalInFlight === 0 &&
        snap.parkedByPriority.midhand === 0 &&
        snap.parkedByPriority.normal === 0 &&
        snap.parkedByPriority.rebuy === 0 &&
        managers.every((m) => m.mgr.lifecycleJobs.size === 0)
      ) {
        break;
      }
    }

    await Promise.all([...floodJobs, ...highJobs, ...sweepPromises]);
    for (const m of managers) {
      await Promise.all([...m.mgr.lifecycleJobs]);
    }

    // 1. Storm actually saturated the bulkhead & exercised every lane.
    expect(peakNonHighGlobal).toBe(ALL_EVENTS_DB_NON_HIGH_MAX_IN_FLIGHT);
    expect(peakRebuysGlobal).toBe(ALL_EVENTS_DB_REBUY_MAX_IN_FLIGHT);
    expect(peakParkedRebuy).toBeGreaterThan(0);
    expect(peakParkedNonHigh).toBeGreaterThan(0);
    expect(highCallsCompleted).toBeGreaterThanOrEqual(45);
    expect(midhandCallsCompleted).toBeGreaterThan(0);
    expect(normalCallsCompleted).toBeGreaterThan(0);

    // 2. Zero queue wait on EVERY high-priority between-hands call throughout the entire storm.
    expect(maxHighQueueWaitMs).toBe(0);

    // 3. Every parked tournament's tryTournamentRebuys yielded in <= 350 ms (HORSE_REBUY_SWEEP_WAIT_PARKED_MS).
    expect(parkedYieldDurationsMs.length).toBeGreaterThanOrEqual(9);
    for (const entry of parkedYieldDurationsMs) {
      expect(
        entry.dur,
        `parked ${entry.mttId} @t=${entry.startedAt}ms yielded in ${entry.dur}ms (all: ${JSON.stringify(parkedYieldDurationsMs)})`
      ).toBeLessThanOrEqual(TournamentManagerEliminations.HORSE_REBUY_SWEEP_WAIT_PARKED_MS);
    }

    // 4. Single deduplicated process_tournament_rebuy RPC per (userId, bustHandNumber) across repeat sweeps.
    expect(rebuyRpcCalls.size).toBe(7 * 4);
    for (const [key, count] of rebuyRpcCalls) {
      expect(count, `duplicate rebuy RPC for ${key}`).toBe(1);
    }

    // 5. Settlement wakeup fired on every parked manager whose slow rebuys yielded.
    for (const m of managers.filter((x) => x.parked)) {
      expect(m.wakeCalls, `parked manager ${m.id} missed settlement wakeup`).toBeGreaterThan(0);
    }

    // 6. Zero leaked bulkhead slots after drain.
    const finalSnap = bulkhead.snapshot();
    expect(finalSnap.totalInFlight).toBe(0);
    expect(finalSnap.nonHighInFlight).toBe(0);
    expect(finalSnap.parkedByPriority).toEqual({ high: 0, midhand: 0, normal: 0, rebuy: 0 });
    expect(activeRebuysGlobal).toBe(0);
    for (const count of activeRebuysByEvent.values()) {
      expect(count).toBe(0);
    }
  });
});
