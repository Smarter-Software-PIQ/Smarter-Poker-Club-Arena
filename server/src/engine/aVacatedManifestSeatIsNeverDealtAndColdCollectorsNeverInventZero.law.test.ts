/**
 * LAW: A VACATED PRE-DEAL SEAT IS NEVER DEALT, AN EARLY-DECIDED SATELLITE
 *      FINISHES, SATELLITE SEAT PROMISES ARE GUARDED, AND COLD COLLECTORS
 *      NEVER INVENT ZEROES (2026-12-25).
 *
 * Registry: docs/laws.d/server-src-engine-aVacatedManifestSeatIsNeverDealtAndColdCollectorsNeverInventZero.md
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { clientRpc, clientFrom, serviceRpc, reportError, raiseFinancialAlert } = vi.hoisted(() => ({
  clientRpc: vi.fn(),
  clientFrom: vi.fn(),
  serviceRpc: vi.fn(),
  reportError: vi.fn(),
  raiseFinancialAlert: vi.fn(async () => undefined),
}));

vi.mock('../services/supabase/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/supabase/client.js')>();
  return {
    ...actual,
    supabase: {
      rpc: clientRpc,
      from: clientFrom,
    },
    maintenanceSupabase: {
      rpc: clientRpc,
      from: clientFrom,
    },
  };
});

vi.mock('../services/supabase.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/supabase.js')>();
  return {
    ...actual,
    supabase: {
      rpc: serviceRpc,
      from: clientFrom,
    },
    maintenanceSupabase: {
      rpc: serviceRpc,
      from: clientFrom,
    },
  };
});

vi.mock('../services/errorReporter.js', () => ({
  reportError,
  reportWarning: vi.fn(),
  describeError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

vi.mock('../services/financialAlerts.js', () => ({
  raiseFinancialAlert,
}));

import {
  captureCashHandProvenance,
  CashManifestSeatVacatedError,
} from '../services/supabase/cashHandProvenance.js';
import { isOccupancyEnded } from '../services/supabase/endedOccupancies.js';
import { isOccupancyCashedOut } from '../services/supabase/seats.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { TournamentManager } from '../tournament/TournamentManager.js';
import { resolveSatelliteSeatPromises } from '../services/HorseOverlayGuard.js';
import { TournamentMetrics } from '../services/TournamentMetrics.js';
import { HorseFleetMetrics } from '../services/HorseFleetMetrics.js';
import { SpinMetrics } from '../services/SpinMetrics.js';
import { ReplicationMetrics } from '../services/ReplicationMetrics.js';
import { HandOutboxMetrics } from '../services/supabase/handOutboxMetrics.js';
import {
  currentBackgroundDbLaneSource,
  isInBackgroundDbLane,
  runInBackgroundDbLane,
} from '../services/supabase/backgroundDatabaseBulkhead.js';

const FIXED_NOW_MS = Date.UTC(2026, 11, 25, 1, 36, 9);
let seq = 0;
const nextUuid = () => `99000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const engines: any[] = [];

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW_MS);
  vi.spyOn(Math, 'random').mockReturnValue(0.25);
  clientRpc.mockReset();
  clientFrom.mockReset();
  serviceRpc.mockReset();
  reportError.mockClear();
  raiseFinancialAlert.mockClear();
});

afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.running = false;
    (ServerTableEngine as any).releaseCurrentEngine(engine.tableId, engine);
    engine.preciseTimer.dispose();
    engine.engineTelemetry.dispose();
  }
  vi.restoreAllMocks();
});

function buildCashEngine(tableId: string, leaverIsHorse: boolean) {
  const engine = new ServerTableEngine(tableId) as any;
  engines.push(engine);
  expect(engine.claimProcessOwnership()).toBe(true);
  engine.running = true;
  engine.tableInfo = {
    id: tableId,
    club_id: 'club-1',
    game_variant: 'plo6',
    game_type: 'cash',
    tournament_id: null,
    max_players: 6,
    small_blind: 0.1,
    big_blind: 0.25,
    ante: 0,
    ante_enabled: false,
  };
  const seats = [1, 2, 3].map((seat) => ({
    seat_number: seat,
    user_id: nextUuid(),
    username: `Player${seat}`,
    stack: 100,
    is_horse: seat === 3 ? leaverIsHorse : seat === 2,
    seat_id: nextUuid(),
    occupancy_id: nextUuid(),
    seat_joined_at: '2026-12-25T01:30:00.000000+00:00',
  }));
  engine.seatedPlayers = seats.map((s) => ({ ...s }));
  engine.preparedHandNumberValue = {
    n: 63349800,
    at: FIXED_NOW_MS,
    epoch: engine.f06AllocationEpoch,
  };
  engine.allocateGlobalHandNumber = vi.fn().mockResolvedValue(63349801);
  engine.reserveF06Hand = vi.fn().mockResolvedValue(undefined);
  engine.resolveUnstartedF06Permit = vi.fn().mockResolvedValue(false);
  engine.cancelF06PreparedHand = vi.fn().mockResolvedValue(undefined);
  engine.getEngineLeaseAuthority = () => ({
    verified: true,
    generation: '70000000-0000-4000-8000-000000000099',
    scope: 'cash',
  });
  engine.hasCurrentEngineLeaseAuthority = vi.fn(() => true);
  engine.bombPotSchedPersistedJson = 'null';
  engine.eventShadowEnabled = false;
  engine.hub = { emitEvent: vi.fn(), publish: vi.fn(), sendToUser: vi.fn() };
  engine.refreshRakeConfig = async () => {};
  engine.fetchTimeBankExtras = vi.fn(async () => {
    throw new Error('UNEXPECTED_CONTROLLER_CREATED');
  });
  return { engine, seats, leaver: seats[2]! };
}

describe.each([
  ['horse', true],
  ['human', false],
] as const)(
  'pre-deal manifest seat-presence gate and tournament move ended-occupancy (%s)',
  (_who, isHorse) => {
    it('aborts dealHand before HandController creation and records endedOccupancy when fn_cash_capture_hand_manifest reports a vacated chair', async () => {
      const tableId = nextUuid();
      const manifestId = nextUuid();
      const { engine, seats, leaver } = buildCashEngine(tableId, isHorse);

      clientRpc.mockResolvedValue({
        data: {
          version: 1,
          manifest_id: manifestId,
          funding_provenance_complete: false,
          issues: [
            {
              reason: 'original_seat_or_starting_stack_unproven',
              user_id: leaver.user_id,
              occupancy_id: leaver.occupancy_id,
              seat_vacated: true,
            },
          ],
          vacated_occupancies: [leaver.occupancy_id],
        },
        error: null,
      });

      engine.preparedLoadSeats = {
        at: FIXED_NOW_MS,
        arrivalGeneration: 0,
        directSeatCreditEpoch: 0,
        leaveSignalGeneration: 0,
        promise: Promise.resolve(seats),
      };

      await expect(engine.dealHand(seats)).resolves.toBeUndefined();

      // HandController was NEVER constructed, fetchTimeBankExtras was NEVER reached,
      // and Accounting.original_cash_manifest was NOT falsely reported as an RPC fault.
      expect(engine.handController).toBeNull();
      expect(engine.fetchTimeBankExtras).not.toHaveBeenCalled();
      expect(reportError).not.toHaveBeenCalledWith(
        expect.anything(),
        'Accounting.original_cash_manifest'
      );
      expect(isOccupancyEnded(leaver.occupancy_id)).toBe(true);
      expect(isOccupancyCashedOut(leaver.occupancy_id)).toBe(true);
      expect(engine.preparedLoadSeats).toBeNull();
      expect(engine.seatedPlayers.map((p: any) => p.seat_number)).toEqual([1, 2]);
      expect(engine.revalidateDealRoster(seats).map((p: any) => p.seat_number)).toEqual([1, 2]);
    });

    it('prunes the vacated seat during between-hand rest when prepareCashHandManifest answers early', async () => {
      const tableId = nextUuid();
      const manifestId = nextUuid();
      const { engine, seats, leaver } = buildCashEngine(tableId, isHorse);

      clientRpc.mockResolvedValueOnce({
        data: {
          version: 1,
          manifest_id: manifestId,
          funding_provenance_complete: false,
          issues: [
            {
              reason: 'original_seat_or_starting_stack_unproven',
              user_id: leaver.user_id,
              occupancy_id: leaver.occupancy_id,
              seat_vacated: true,
            },
          ],
          vacated_occupancies: [leaver.occupancy_id],
        },
        error: null,
      });

      engine.prepareCashHandManifest(seats);
      for (let tick = 0; tick < 8; tick++) {
        await Promise.resolve();
      }

      expect(isOccupancyEnded(leaver.occupancy_id)).toBe(true);
      expect(engine.seatedPlayers.map((p: any) => p.seat_number)).toEqual([1, 2]);
      expect(engine.preparedHandNumberValue).toBeNull();
      expect(engine.revalidateDealRoster(seats).map((p: any) => p.seat_number)).toEqual([1, 2]);
    });

    it('allows an in-seat stack-only change (seat_vacated = false) to proceed without recording endedOccupancy', async () => {
      const manifestId = nextUuid();
      const stay = nextUuid();
      const userId = nextUuid();
      clientRpc.mockResolvedValueOnce({
        data: {
          version: 1,
          manifest_id: manifestId,
          funding_provenance_complete: false,
          issues: [
            {
              reason: 'original_seat_or_starting_stack_unproven',
              user_id: userId,
              occupancy_id: stay,
              seat_vacated: false,
              stack_changed: true,
            },
          ],
          vacated_occupancies: [],
        },
        error: null,
      });

      const returned = await captureCashHandProvenance(
        nextUuid(),
        63349900,
        [
          {
            user_id: userId,
            seat_id: nextUuid(),
            seat_joined_at: '2026-12-25T01:30:00Z',
            occupancy_id: stay,
            stack_before: 100,
            is_horse: isHorse,
          },
          {
            user_id: nextUuid(),
            seat_id: nextUuid(),
            seat_joined_at: '2026-12-25T01:30:00Z',
            occupancy_id: nextUuid(),
            stack_before: 100,
            is_horse: isHorse,
          },
        ],
        '1-instance',
        nextUuid()
      );
      expect(returned).toBe(manifestId);
      expect(isOccupancyEnded(stay)).toBe(false);
      await expect(
        captureCashHandProvenance(
          nextUuid(),
          63349901,
          [
            {
              user_id: userId,
              seat_id: nextUuid(),
              seat_joined_at: '2026-12-25T01:30:00Z',
              occupancy_id: stay,
              stack_before: 100,
              is_horse: isHorse,
            },
          ],
          '1-instance',
          nextUuid()
        )
      ).rejects.toThrow();
      expect(CashManifestSeatVacatedError.name).toBe('CashManifestSeatVacatedError');
    });

    it('records ended source occupancy on tournament seat move and filters stale pre-warmed tournament rosters', () => {
      const sourceTableId = nextUuid();
      const destTableId = nextUuid();
      const tournamentId = nextUuid();
      const sourceEngine = new ServerTableEngine(sourceTableId) as any;
      engines.push(sourceEngine);
      sourceEngine.tableInfo = {
        id: sourceTableId,
        club_id: 'club-1',
        tournament_id: tournamentId,
        game_variant: 'nlh',
        game_type: 'tournament',
        max_players: 9,
        small_blind: 50,
        big_blind: 100,
      };
      sourceEngine.running = true;
      sourceEngine.lifecycleCanMutate = () => true;

      const seats = [1, 2, 3].map((seat) => ({
        seat_number: seat,
        user_id: nextUuid(),
        username: `TPlayer${seat}`,
        stack: 5000,
        is_horse: seat === 3 ? isHorse : true,
        seat_id: nextUuid(),
        occupancy_id: nextUuid(),
      }));
      sourceEngine.seatedPlayers = seats.map((s) => ({ ...s }));
      const mover = seats[2]!;

      const manager: any = new TournamentManager(
        tournamentId,
        { getTableEngine: () => null } as any,
        nextUuid(),
        performance.now() + 60_000
      );
      manager.tableEngines.set(sourceTableId, sourceEngine);

      manager.emitTournamentSeatMovedEvent(sourceTableId, destTableId, mover.user_id, {
        sourceSeatNumber: mover.seat_number,
        destinationSeatNumber: 4,
      });

      expect(isOccupancyEnded(mover.occupancy_id)).toBe(true);
      // Even if a pre-warmed tournament loadSeats read sent before the move resolves afterwards,
      // adoptSeatRoster and revalidateDealRoster both exclude the moved stay.
      sourceEngine.adoptSeatRoster(seats.map((s) => ({ ...s })));
      expect(sourceEngine.seatedPlayers.map((p: any) => p.seat_number)).toEqual([1, 2]);
      expect(sourceEngine.revalidateDealRoster(seats).map((p: any) => p.seat_number)).toEqual([
        1, 2,
      ]);
    });
  }
);

describe('early-decided entry_open cohort satellites and guaranteed-seat overlay promises', () => {
  it('finishes an entry_open cohort satellite when remaining playing entrants reach 1, and continues when > 1 remain', async () => {
    const tournamentId = nextUuid();
    const winnerId = nextUuid();
    const manager: any = new TournamentManager(
      tournamentId,
      {} as any,
      nextUuid(),
      performance.now() + 60_000
    );
    manager.running = true;
    manager.tournamentCache = {
      id: tournamentId,
      status: 'RUNNING',
      format_contract: 'mtt-v2',
      variant: 'satellite',
      tournament_type: 'MTT',
      satellite_seats: 3,
      satellite_target_id: nextUuid(),
      prize_pool_finalized: false,
    };
    const tableId = nextUuid();
    const parkedEngine = {
      isRunning: () => true,
      parkForTerminalCloseout: vi.fn(async () => true),
      isPreparedOriginalHeldAtTerminalCloseout: vi.fn(() => false),
      releaseTerminalCloseoutPause: vi.fn(),
      pauseAfterHand: vi.fn(),
      getOccupiedSeatNumbers: vi.fn(() => [1, 2]),
      resumeDealing: vi.fn(),
    };
    manager.tableEngines.set(tableId, parkedEngine);
    manager.gameServer = {
      isTournamentWakeFeedClean: () => true,
      getTableEngine: () => parkedEngine,
    };
    manager.resumeCommittedTerminalCleanup = vi.fn(async () => false);
    manager.addOnOfferWindowOpen = () => false;
    manager.isCohortSatellite = () => true;
    manager.isRunning = () => true;
    manager.eliminationMutationAllowed = () => true;
    manager.eliminationWorkBudgetExpired = () => manager.eliminationSweepCursor.nextStage >= 3;
    manager.requestUrgentEliminationSweepAfter = vi.fn();
    manager.declareConsolidationOutstanding = vi.fn();
    manager.advanceHandForHandBarrier = vi.fn();
    manager.bountyOnlyPkoClosesAtTwo = () => false;
    manager.maybeActivateMysteryBounty = vi.fn(async () => false);
    manager.cleanupCommittedSatelliteQualifiers = vi.fn(async () => true);
    manager.rearmIfTheFinishWasRefused = () => {};
    manager.serveParkedBoundaryBalanceWithinSweep = vi.fn(async () => undefined);
    manager.finishTournament = vi.fn(async () => undefined);

    // Mock readSatelliteQualifierState RPC (`fn_get_satellite_qualifier_state` / `fn_check_satellite_qualifiers`)
    // by driving checkSatelliteQualifierCompletion's underlying RPC or setting up runEliminationSweep stage 2.
    let remainingPlaying = 5;
    let countQueries = 0;
    clientFrom.mockImplementation((table: string) => {
      if (table === 'tables') {
        const q: any = {};
        for (const step of ['select', 'eq', 'in', 'order', 'limit', 'gt']) q[step] = () => q;
        q.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
          Promise.resolve({ data: [{ id: tableId }], error: null }).then(resolve, reject);
        return q;
      }
      if (table === 'tournament_players') {
        const chain: any = {
          select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
            if (opts?.head) {
              return {
                eq: () => ({
                  eq: async () => {
                    countQueries += 1;
                    return { count: remainingPlaying, error: null };
                  },
                }),
              };
            }
            return {
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { user_id: winnerId }, error: null }),
                }),
              }),
            };
          },
        };
        return chain;
      }
      throw new Error(`unexpected table ${table}`);
    });

    // Drive the REAL checkSatelliteQualifierCompletion via fn_get_satellite_qualifier_state
    let qualifierState: any = {
      ok: true,
      tournament_id: tournamentId,
      state: 'entry_open',
    };
    serviceRpc.mockImplementation(async (fn: string, args: any) => {
      if (fn === 'fn_get_satellite_qualifier_state') {
        expect(args).toEqual({ p_tournament_id: tournamentId });
        return { data: qualifierState, error: null };
      }
      throw new Error(`unexpected rpc ${fn}`);
    });

    // 1. Field has 5 players left while entry_open: real checkSatelliteQualifierCompletion short-circuits finishStage without querying tournament_players
    manager.eliminationSweepCursor.reset();
    manager.eliminationSweepCursor.advanceTo(2);
    await manager.runEliminationSweep(new AbortController().signal);
    expect(countQueries).toBe(0);
    expect(manager.finishTournament).not.toHaveBeenCalled();

    // 2. Multi-seat ('continuing', full_ticket_count = 3) cohort satellite stays strictly owned by checkSatelliteQualifierCompletion
    qualifierState = {
      ok: true,
      tournament_id: tournamentId,
      state: 'continuing',
      full_ticket_count: 3,
      qualifier_ids: [winnerId],
    };
    remainingPlaying = 1;
    manager.eliminationSweepCursor.reset();
    manager.eliminationSweepCursor.advanceTo(2);
    await manager.runEliminationSweep(new AbortController().signal);
    expect(countQueries).toBe(0);
    expect(manager.finishTournament).not.toHaveBeenCalled();

    // 3. 1-seat early-decided cohort satellite ('continuing', full_ticket_count = 1) with 1 survivor falls through to finishTournament(winnerId)
    manager.satelliteContinuation = null;
    qualifierState = {
      ok: true,
      tournament_id: tournamentId,
      state: 'continuing',
      full_ticket_count: 1,
      qualifier_ids: [winnerId],
    };
    remainingPlaying = 1;
    manager.eliminationSweepCursor.reset();
    manager.eliminationSweepCursor.advanceTo(2);
    await manager.runEliminationSweep(new AbortController().signal);
    expect(countQueries).toBe(1);
    expect(manager.finishTournament).toHaveBeenCalledTimes(1);
    expect(manager.finishTournament).toHaveBeenCalledWith(winnerId);
  });

  it('resolves satellite seat promises (seats * (target buy_in + fee)) with zero DB reads when none are needed', async () => {
    // 1. Ordinary cash-guarantee event makes zero DB reads
    const none = await resolveSatelliteSeatPromises([
      { id: 't-cash', guaranteed_prize: 500, satellite_seats: 0 },
    ]);
    expect(none.size).toBe(0);
    expect(clientFrom).not.toHaveBeenCalled();

    // 2. Satellite Into Sunday 200 Deep Stack shape: 3 seats * (180 + 20) = 600.00
    const satId = '4522f699-8c6e-41bc-8751-004cf0085d4b';
    const targetId = '62a564de-12ca-4dfa-9b01-9bb4bbfec898';
    clientFrom.mockImplementationOnce((table: string) => {
      expect(table).toBe('tournaments');
      return {
        select: () => ({
          in: async (_col: string, ids: string[]) => {
            expect(ids).toEqual([targetId]);
            return {
              data: [{ id: targetId, buy_in_amount: 180, buy_in_fee: 20 }],
              error: null,
            };
          },
        }),
      };
    });

    const resolved = await resolveSatelliteSeatPromises([
      {
        id: satId,
        guaranteed_prize: 0,
        satellite_seats: 3,
        satellite_target_id: targetId,
        variant: 'satellite',
        tournament_type: 'MTT',
      },
    ]);
    expect(resolved.get(satId)).toBe(600);
  });
});

describe('cold-boot Prometheus collectors never emit invented zeroes and prime outside the background bulkhead', () => {
  it('TournamentMetrics, HorseFleetMetrics, and SpinMetrics withhold DB samples while collectedAt === 0 and report 86400s staleness', () => {
    const tmLines = new TournamentMetrics().toPrometheus({
      owned: 3,
      isLeader: true,
      stillBooting: false,
    });
    const hfLines = new HorseFleetMetrics().toPrometheus();
    const smLines = new SpinMetrics().toPrometheus();

    // 1. Staleness gauges loudly report 86400 on all three collectors
    expect(tmLines).toContain('poker_tournament_metrics_stale_seconds 86400');
    expect(tmLines).toContain('poker_mtt_launch_lateness_stale_seconds 86400');
    expect(hfLines).toContain('poker_horse_fleet_metrics_stale_seconds 86400');
    expect(smLines).toContain('poker_spin_metrics_stale_seconds 86400');

    // 2. HELP/TYPE declarations remain present, while uncollected DB samples are ABSENT (never invented 0!)
    for (const absentTournamentSample of [
      'poker_tournaments_overdue_start ',
      'poker_tournaments_running ',
      'poker_tournaments_registering ',
      'poker_tournaments_stuck_completing ',
      'poker_tournament_seatless_phantoms ',
      'poker_tournaments_unpaid_completed ',
      'poker_mtt_stalled_running ',
      'poker_mtt_overdue_breaks ',
    ]) {
      expect(tmLines.some((l) => l.startsWith(absentTournamentSample))).toBe(false);
    }

    for (const absentFleetSample of [
      'poker_tournaments_decided_unfinished ',
      'poker_horses_in_decided_games ',
      'poker_tournaments_unbatched_fee_running ',
      'poker_settlement_lane_waiters{',
      'poker_db_deadlocks_total ',
    ]) {
      expect(hfLines.some((l) => l.startsWith(absentFleetSample))).toBe(false);
    }

    for (const absentSpinSample of [
      'poker_spin_unpaid_settlements ',
      'poker_spin_draw_booking_gaps ',
      'poker_spin_draw_unbooked ',
      'poker_spin_human_unfilled_waits ',
      'poker_spin_human_oldest_wait_seconds ',
      'poker_rake_attribution_gaps ',
    ]) {
      expect(smLines.some((l) => l.startsWith(absentSpinSample))).toBe(false);
    }

    // 3. Spin constant ladder envelope gauges and in-process counters still emit from boot
    expect(smLines.some((l) => l.startsWith('poker_spin_ladder_full_envelope_seconds '))).toBe(
      true
    );
    expect(smLines.some((l) => l.startsWith('poker_spin_human_arrival_max_seconds '))).toBe(true);
    expect(smLines.some((l) => l.startsWith('poker_spin_seat_first_booking_refused_total{'))).toBe(
      true
    );

    // 4. HandOutboxMetrics also omits uncollected depth/age samples and emits 86400s staleness
    const hom = new HandOutboxMetrics();
    const homLines = hom.toPrometheus(FIXED_NOW_MS);
    expect(homLines).toContain('poker_hand_projection_outbox_sample_age_seconds 86400');
    expect(homLines.some((l) => l.startsWith('poker_hand_projection_outbox_depth '))).toBe(false);
    expect(
      homLines.some((l) => l.startsWith('poker_hand_projection_outbox_oldest_age_seconds '))
    ).toBe(false);
  });

  it('primes the initial boot read outside backgroundDatabaseBulkhead and publishes real samples once collected', async () => {
    const observedLanes: Array<{ fn: string; inLane: boolean; source: string | null }> = [];

    serviceRpc.mockImplementation(async (fn: string) => {
      observedLanes.push({
        fn,
        inLane: isInBackgroundDbLane(),
        source: currentBackgroundDbLaneSource(),
      });
      if (fn === 'fn_tournament_metrics') {
        return {
          data: [
            {
              running: 8,
              registering: 19,
              overdue_start: 1,
              stuck_completing: 0,
              seatless_phantoms: 0,
              unpaid_completed: 0,
              seat_first_waiting: 4,
            },
          ],
          error: null,
        };
      }
      if (fn === 'fn_tournament_progress_metrics') {
        return {
          data: [{ stalled_running: 0, progressing_running: 8, overdue_breaks: 0 }],
          error: null,
        };
      }
      if (fn === 'fn_tournament_launch_lateness_metrics') {
        return {
          data: [{ late_first_hands: 0, late_waiting: 1, worst_late_seconds: 310 }],
          error: null,
        };
      }
      if (fn === 'fn_ca_horse_fleet_metrics') {
        return {
          data: [
            {
              running: 8,
              decided: 0,
              decided_over_minutes: 0,
              oldest_decided_minutes: 0,
              horses_seated: 112,
              horses_in_decided: 0,
              unbatched_fee_running: 0,
              lane_g_waiters: 0,
              lane_f_waiters: 0,
              lane_b_waiters: 0,
              lane_waiters_oldest_ms: 0,
              deadlocks_total: 42,
            },
          ],
          error: null,
        };
      }
      if (fn === 'fn_spin_metrics') {
        return {
          data: [{ unpaid_settlements: 0, open_boards: 4, unfilled_waits: 2 }],
          error: null,
        };
      }
      if (fn === 'fn_spin_fill_waits') {
        return {
          data: [
            {
              human_unfilled_waits: 0,
              human_oldest_wait_seconds: 0,
              unfilled_past_window: 0,
              unfilled_oldest_wait_seconds: 35,
            },
          ],
          error: null,
        };
      }
      if (fn === 'fn_replication_slot_metrics') {
        return {
          data: [
            {
              slot_name: 'supabase_realtime_replication_slot',
              slot_type: 'logical',
              active: true,
              restart_lag_bytes: 512,
              flush_lag_bytes: 256,
              wal_position_bytes: 1_000_000,
            },
          ],
          error: null,
        };
      }
      return { data: null, error: { message: `unexpected ${fn}` } };
    });

    const tm = new TournamentMetrics();
    const hf = new HorseFleetMetrics();
    const sm = new SpinMetrics();
    const rm = new ReplicationMetrics();

    // First refresh on each cold collector exits the background DB lane even if
    // invoked from inside an outer background sweep context!
    await runInBackgroundDbLane('outer-boot-sweep', () =>
      Promise.all([tm.refresh(), hf.refresh(), sm.refresh(), rm.refresh()])
    );
    expect(observedLanes.length).toBeGreaterThanOrEqual(7);
    expect(observedLanes.every((entry) => entry.inLane === false && entry.source === null)).toBe(
      true
    );

    expect(tm.toPrometheus()).toContain('poker_tournaments_overdue_start 1');
    expect(hf.toPrometheus()).toContain('poker_tournaments_decided_unfinished 0');
    expect(sm.toPrometheus()).toContain('poker_spin_unpaid_settlements 0');
    expect(rm.toPrometheus()).toContain('poker_pg_replication_slots 1');

    // Second (periodic) refresh enters each collector's named background DB lane
    observedLanes.length = 0;
    await Promise.all([tm.refresh(), hf.refresh(), sm.refresh(), rm.refresh()]);
    expect(observedLanes.every((entry) => entry.inLane === true)).toBe(true);
    expect(new Set(observedLanes.map((entry) => entry.source))).toEqual(
      new Set(['TournamentMetrics', 'HorseFleetMetrics', 'SpinMetrics', 'ReplicationMetrics'])
    );
  });
});
