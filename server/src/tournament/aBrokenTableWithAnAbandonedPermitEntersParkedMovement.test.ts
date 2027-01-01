import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  reportError: vi.fn(),
  retained: vi.fn(async () => undefined),
  claimHand: vi.fn(async () => null),
  claimRiver: vi.fn(async () => null),
}));

vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => false }));
vi.mock('../services/errorReporter.js', () => ({
  reportError: mocks.reportError,
  reportWarning: vi.fn(),
  describeError: (v: unknown) => String(v),
}));
vi.mock('../services/supabase.js', async (original) => ({
  ...(await original<any>()),
  resumeRetainedHandSubmission: mocks.retained,
}));
vi.mock('../services/supabase/handContinuation.js', async (original) => ({
  ...(await original<any>()),
  claimHandContinuation: mocks.claimHand,
  claimLegacyRiverContinuation: mocks.claimRiver,
}));

import { TournamentManager } from './TournamentManager.js';
import { ServerTableEngineBase } from '../engine/ServerTableEngineBase.js';
import { ScheduledTournamentService } from '../services/ScheduledTournamentService.js';
import { supabase } from '../services/supabase.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EVENT = id(1);
const TABLE = id(2);
const SIBLING = id(3);
const LEASE = id(10);
const DEAD_GEN = id(11);

function stubDealer(occupiedSeats = 4) {
  return {
    isRunning: () => true,
    parkForTerminalCloseout: vi.fn(async () => true),
    releaseTerminalCloseoutPause: vi.fn(),
    pauseAfterHand: vi.fn(),
    resumeDealing: vi.fn(),
    releaseDealingHold: vi.fn(),
    getOccupiedSeatNumbers: () => Array.from({ length: occupiedSeats }, (_, i) => i + 1),
    start: vi.fn(async () => undefined),
    ready: new Promise<boolean>(() => undefined),
    getStartupTournamentPolicyRefusal: () => null,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  mocks.reportError.mockReset();
  mocks.retained.mockReset();
  mocks.claimHand.mockReset();
  mocks.claimRiver.mockReset();
});

describe('breaking source_excluded tables with abandoned hand permits enter parked movement custody', () => {
  it('retires the dead permit and immediately calls startParkedMovementEngine instead of throwing f06_engine_admission_unproven', async () => {
    const m: any = new TournamentManager(EVENT, {} as any, LEASE, performance.now() + 60_000);
    const token = {};
    m.lifecycleEpoch.current = () => token;
    m.lifecycleIsCurrent = () => true;
    m.running = true;
    m.isRunning = () => true;
    m.tournamentLeaseGeneration = LEASE;
    m.holdManagedTableUntilBookedStart = vi.fn();
    m.awaitTableOpeningWave = vi.fn(async () => undefined);
    m.releaseTableOpeningSlot = vi.fn();
    m.tryF06LaneRpc = undefined;
    const engine = stubDealer(3);
    m.tableEngines.set(TABLE, engine);
    m.gameServer.ownsTournamentTableEngine = (tid: string, eng: unknown) =>
      tid === TABLE && eng === engine;
    m.gameServer.tournamentRetirementCustody = { admissionAllowed: () => true };

    let handStateCalls = 0;
    vi.spyOn(supabase, 'rpc').mockImplementation((async (fn: string) => {
      if (fn === 'fn_f06_hand_number_state') {
        handStateCalls += 1;
        if (handStateCalls === 1) {
          return {
            data: {
              ok: true,
              table_id: TABLE,
              lifecycle: '42',
              can_reserve: false,
              blocked_reason: 'hand_permit_unresolved',
              unresolved_permit: {
                permit_id: id(99),
                tournament_id: EVENT,
                table_id: TABLE,
                lifecycle: '42',
                generation: DEAD_GEN,
                state: 'reserved',
                hand_number: '101',
                custody_id: id(98),
                evidence_id: null,
              },
              next_hand_number_candidate: null,
            },
            error: null,
          };
        }
        return {
          data: {
            ok: true,
            table_id: TABLE,
            lifecycle: '42',
            can_reserve: false,
            blocked_reason: 'source_excluded',
            unresolved_permit: null,
            next_hand_number_candidate: null,
          },
          error: null,
        };
      }
      throw new Error(`Unexpected RPC: ${fn}`);
    }) as never);

    m.decideAbandonedGeneration = vi.fn(async () => 'decided');
    m.continueExcludedNoStartTable = vi.fn(async () => false);
    m.startParkedMovementEngine = vi.fn(async () => undefined);

    m.startManagedTableEngine(engine, 'test.break_after_abandoned_permit');
    await vi.waitFor(() => {
      expect(m.startParkedMovementEngine).toHaveBeenCalledTimes(1);
    });
    expect(m.decideAbandonedGeneration).toHaveBeenCalledWith(
      expect.anything(),
      DEAD_GEN,
      [TABLE],
      LEASE
    );
    expect(handStateCalls).toBe(2);
    expect(m.startParkedMovementEngine).toHaveBeenCalledWith(
      engine,
      TABLE,
      '42',
      expect.any(Function)
    );
    expect(mocks.reportError).not.toHaveBeenCalled();
  });
});

describe('cohort satellite expansion during open late-reg does not park sibling tables', () => {
  it('skips holdSatelliteQualifierBoundary when prizePoolIsProvablyOpen, while still holding when finalized or already pending', () => {
    const m: any = new TournamentManager(EVENT, {} as any, LEASE, performance.now() + 60_000);
    const token = {};
    m.lifecycleEpoch.current = () => token;
    m.lifecycleIsCurrent = () => true;
    m.running = true;
    m.isRunning = () => true;
    m.holdManagedTableUntilBookedStart = vi.fn();
    m.declareConsolidationOutstanding = vi.fn();
    m.tournamentCache = {
      id: EVENT,
      format_contract: 'mtt-v2',
      variant: 'satellite',
      tournament_type: 'MTT',
      satellite_target_id: id(77),
      prize_pool_finalized: false,
    };
    m.prizePoolFinalized = false;
    const sibling = stubDealer(6);
    const expansion = stubDealer(2);
    m.tableEngines.set(SIBLING, sibling);
    m.tableEngines.set(TABLE, expansion);
    m.gameServer.ownsTournamentTableEngine = () => false; // stop async admission immediately after synchronous preface

    // 1. Provably open entry pool: opening an expansion table must NOT park sibling tables
    m.startManagedTableEngine(expansion, 'test.open_expansion');
    expect(m.satelliteQualifierBoundaryPending).toBe(false);
    expect(sibling.parkForTerminalCloseout).not.toHaveBeenCalled();
    expect(expansion.parkForTerminalCloseout).not.toHaveBeenCalled();

    // 2. Finalized pool without watermark (e.g. cutover adoption): MUST hold fail-closed
    m.prizePoolFinalized = true;
    m.tournamentCache.prize_pool_finalized = true;
    m.startManagedTableEngine(expansion, 'test.finalized_adoption');
    expect(m.satelliteQualifierBoundaryPending).toBe(true);
    expect(sibling.parkForTerminalCloseout).toHaveBeenCalledWith(0);
    expect(expansion.parkForTerminalCloseout).toHaveBeenCalledWith(0);
  });
});

describe('movement-only ServerTableEngine pause ownership and bounty-only final-two pre-close latch', () => {
  it('keeps handForHandPaused intact across resumeDealing on a running f06MovementAdmission engine and marks parked movement engines drained', () => {
    const eng: any = Object.create(ServerTableEngineBase.prototype);
    Object.assign(eng, {
      running: true,
      f06MovementAdmission: { ownerId: 'move-owner', receipt: { lifecycle: '9' } },
      armPauseOnNextHandStart: true,
      handForHandPaused: true,
      pauseRequiresExplicitResume: true,
      pausedSinceMs: 0,
      handForHandResolve: () => {},
      notifyPauseOwnersSnapshot: vi.fn(),
      hasSettlementInFlight: () => false,
      postHandTasksPromise: null,
    });

    eng.resumeDealing();
    expect(eng.armPauseOnNextHandStart).toBe(false);
    expect(eng.pauseRequiresExplicitResume).toBe(false);
    expect(eng.handForHandPaused).toBe(true);
    expect(eng.isWaitingForHandForHand()).toBe(true);
    expect(eng.isDrained()).toBe(true);

    // Even if handForHandPaused started false before parking at awaitPauseGate, isDrained() is true
    eng.handForHandPaused = false;
    expect(eng.isDrained()).toBe(true);
  });

  it('latches bountyOnlyFinalTwoOwnsPause at markPrizePoolFinalized so withdrawn add-on breaks cannot release the 2-player hold', () => {
    const fixedNow = Date.UTC(2026, 11, 27, 9, 0, 0);
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    const m: any = new TournamentManager(EVENT, {} as any, LEASE, performance.now() + 60_000);
    const token = {};
    m.lifecycleEpoch.current = () => token;
    m.lifecycleIsCurrent = () => true;
    m.running = true;
    m.isRunning = () => true;
    m.requestUrgentEliminationSweepAfter = vi.fn();
    m.advanceHandForHandBarrier = vi.fn();
    m.tournamentCache = {
      id: EVENT,
      format_contract: 'mtt-v2',
      variant: 'nlh',
      tournament_type: 'MTT',
      is_bounty: true,
      is_pko: true,
      is_mystery_bounty: false,
      buy_in_amount: 0,
      guaranteed_prize: 0,
      prize_pool: 0,
      bounty_pool: 100,
      prize_pool_finalized: false,
    };
    m.prizePoolFinalized = false;
    const loneTable = stubDealer(2);
    m.tableEngines.set(TABLE, loneTable);

    m.markPrizePoolFinalized();
    expect(loneTable.pauseAfterHand).toHaveBeenCalledTimes(1);
    expect(m.bountyOnlyFinalTwoOwnsPause()).toBe(true);

    // Simulate withdrawAddOnBreakBegunBeforeItsStart: must NOT resume loneTable while pre-close hold is active!
    m.addOnBreakActive = true;
    m.addOnBreakEndsAtMs = fixedNow + 30_000;
    m.addOnBreakOwnsLevelClock = false;
    m.resumeTableEnginesStaggered = vi.fn();
    m.withdrawAddOnBreakBegunBeforeItsStart();
    expect(m.resumeTableEnginesStaggered).not.toHaveBeenCalled();
  });
});

describe('ScheduledTournamentService.maybeRestartTournament repeating satellite target fallback', () => {
  it('resolves the next recurring target by title prefix when the prior target ID already started, clears legacy satellite_target, and defaults satellite_seats to 1', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 27, 9, 0, 0));
    const svc: any = new ScheduledTournamentService();
    const OLD_TARGET = id(50);
    const NEXT_TARGET = id(51);
    const insertedRows: Array<Record<string, unknown>> = [];

    vi.spyOn(svc, 'resolveSatelliteTarget').mockImplementation((async (
      _sched: unknown,
      prefix: string,
      targetId?: string
    ) => {
      if (targetId === OLD_TARGET) return null; // old target already started
      if (prefix === 'Sunday 200 Deep Stack') {
        return { id: NEXT_TARGET, entryValue: 200, nativeEntryValue: 200 };
      }
      return null;
    }) as never);
    vi.spyOn(svc, 'scheduleIsDiamondArena').mockResolvedValue(false);

    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'tournaments') {
        const chain: any = {
          select: () => chain,
          eq: (_k: string, val: unknown) => {
            chain._eqVal = val;
            return chain;
          },
          in: () => chain,
          limit: () => chain,
          then: (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
            Promise.resolve({ data: [], count: 0, error: null }).then(onFulfilled, onRejected),
          maybeSingle: async () => {
            if (chain._eqVal === OLD_TARGET) {
              return { data: { name: 'Sunday 200 Deep Stack' }, error: null };
            }
            return { data: null, error: null };
          },
          insert: (payload: Record<string, unknown>) => {
            insertedRows.push(payload);
            return {
              select: () => ({
                single: async () => ({ data: { id: id(60), ...payload }, error: null }),
                maybeSingle: async () => ({ data: { id: id(60), ...payload }, error: null }),
              }),
            };
          },
        };
        return chain;
      }
      throw new Error(`Unexpected table ${table}`);
    }) as never);

    await svc.maybeRestartTournament({
      id: id(40),
      name: 'Satellite 25',
      club_id: id(90),
      union_id: id(91),
      ended_at: '2026-12-27T09:00:00.000Z',
      format_contract: 'mtt-v2',
      tournament_type: 'MTT',
      variant: 'satellite',
      is_bounty: false,
      is_pko: false,
      is_mystery_bounty: false,
      is_premium_spin: false,
      buy_in_amount: 22.5,
      buy_in_fee: 2.5,
      starting_chips: 5000,
      min_players: 9,
      satellite_target: OLD_TARGET,
      satellite_target_id: null,
      satellite_seats: null,
      restart_every_minutes: 60,
      blind_structure: [{ level: 1, smallBlind: 25, bigBlind: 50, ante: 0, duration: 300 }],
      payout_structure: [{ place: 1, percentage: 100 }],
    });

    expect(insertedRows).toHaveLength(1);
    expect(insertedRows[0].satellite_target_id).toBe(NEXT_TARGET);
    expect(insertedRows[0].satellite_target).toBeNull();
    expect(insertedRows[0].satellite_seats).toBe(1);
  });
});
