import { afterEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => ({
  read: vi.fn(),
  settle: vi.fn(),
  report: vi.fn(),
  frozen: false,
}));
vi.mock('./satelliteQualifierRpc.js', () => ({
  readSatelliteQualifierState: rpc.read,
  requestSatelliteQualifierReceipt: rpc.settle,
}));
vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => rpc.frozen }));
vi.mock('../services/errorReporter.js', () => ({
  reportError: rpc.report,
  reportWarning: vi.fn(),
  describeError: (value: unknown) => String(value),
}));

import { BOUNTY_ONLY_FINAL_TWO_PARK_MS } from './bountyOnlyFinalTwo.js';
import { TournamentManager } from './TournamentManager.js';
import { supabase } from '../services/supabase.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EVENT = id(4522);
const TABLE = id(77);
const WINNER = id(901);

function cohortSatelliteManager(remainingPlaying: number) {
  const m: any = new TournamentManager(EVENT, {} as any, id(9), performance.now() + 60_000);
  m.running = true;
  m.isRunning = () => true;
  m.isCohortSatellite = () => true;
  m.eliminationMutationAllowed = () => true;
  m.requestUrgentEliminationSweepAfter = vi.fn();
  m.declareConsolidationOutstanding = vi.fn();
  m.advanceHandForHandBarrier = vi.fn();
  m.serveParkedBoundaryBalanceWithinSweep = vi.fn(async () => undefined);
  m.bountyOnlyPkoClosesAtTwo = () => false;
  m.maybeActivateMysteryBounty = vi.fn(async () => false);
  m.finishTournament = vi.fn(async () => undefined);
  m.cleanupCommittedSatelliteQualifiers = vi.fn(async () => true);
  m.rearmIfTheFinishWasRefused = vi.fn();
  m.tournamentCache = {
    id: EVENT,
    format_contract: 'mtt-v2',
    variant: 'satellite',
    tournament_type: 'MTT',
    satellite_target_id: id(200),
    prize_pool_finalized: false,
  };
  m.prizePoolFinalized = false;

  const engine = {
    isRunning: () => true,
    parkForTerminalCloseout: vi.fn(async () => true),
    isPreparedOriginalHeldAtTerminalCloseout: vi.fn(() => false),
    releaseTerminalCloseoutPause: vi.fn(),
    pauseAfterHand: vi.fn(),
    getOccupiedSeatNumbers: vi.fn(() => [1, 2]),
    resumeDealing: vi.fn(),
  };
  m.tableEngines.set(TABLE, engine);
  m.gameServer.getTableEngine = () => engine;

  let countQueries = 0;
  vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
    let headCount = false;
    const q: Record<string, any> = {};
    q.select = (_cols: string, opts?: { count?: string; head?: boolean }) => {
      if (opts?.head) headCount = true;
      return q;
    };
    for (const step of ['eq', 'in', 'order', 'limit', 'gt']) q[step] = () => q;
    q.maybeSingle = async () => ({
      data: remainingPlaying === 1 ? { user_id: WINNER } : null,
      error: null,
    });
    q.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
      if (table === 'tournament_players' && headCount) {
        countQueries += 1;
        return Promise.resolve({ count: remainingPlaying, error: null }).then(resolve, reject);
      }
      if (table === 'tables') {
        return Promise.resolve({ data: [{ id: TABLE }], error: null }).then(resolve, reject);
      }
      return Promise.resolve({ data: [], error: null }).then(resolve, reject);
    };
    return q as never;
  }) as never);

  m.eliminationSweepCursor.advanceTo(2);
  m.eliminationWorkBudgetExpired = () => m.eliminationSweepCursor.nextStage >= 3;
  return { m, engine, getCountQueries: () => countQueries };
}

afterEach(() => {
  vi.restoreAllMocks();
  rpc.read.mockReset();
  rpc.settle.mockReset();
  rpc.report.mockReset();
  rpc.frozen = false;
});

describe('an early-decided cohort satellite settles via receipt_version=3 when seats >= 2 and legacy v2 when seats < 2', () => {
  it('settles a multi-seat early-decided cohort satellite through requestSatelliteQualifierReceipt without touching legacy finishTournament', async () => {
    const { m } = cohortSatelliteManager(1);
    const receipt = { tournamentId: EVENT, qualifierIds: [WINNER] };
    // fn_get_satellite_qualifier_state atomically finalized + funded the 1-survivor pool and answered qualifying (n = 2):
    rpc.read.mockResolvedValue({
      state: 'qualifying',
      fullTicketCount: 2,
      qualifierIds: [WINNER],
    });
    rpc.settle.mockResolvedValueOnce(receipt);

    await m.runEliminationSweep(new AbortController().signal);
    expect(rpc.settle).toHaveBeenCalledWith(EVENT, [WINNER]);
    expect(m.cleanupCommittedSatelliteQualifiers).toHaveBeenCalledWith(receipt);
    expect(m.finishTournament).not.toHaveBeenCalled();
  });

  it('falls through legacy to finishTournament(winner) when an early-decided 1-seat cohort satellite answers continuing (fullTicketCount = 1)', async () => {
    const { m, getCountQueries } = cohortSatelliteManager(1);
    rpc.read.mockResolvedValue({
      state: 'continuing',
      fullTicketCount: 1,
      qualifierIds: [WINNER],
    });

    await m.runEliminationSweep(new AbortController().signal);
    expect(getCountQueries()).toBe(1);
    expect(m.finishTournament).toHaveBeenCalledTimes(1);
    expect(m.finishTournament).toHaveBeenCalledWith(WINNER);
  });

  it('short-circuits finishStage without querying remaining players while entry_open and > 1 players remain', async () => {
    const { m, getCountQueries } = cohortSatelliteManager(5);
    rpc.read.mockResolvedValue({ state: 'entry_open' });
    await m.runEliminationSweep(new AbortController().signal);
    expect(getCountQueries()).toBe(0);
    expect(m.finishTournament).not.toHaveBeenCalled();
  });
});

describe('table-park dealing transitions recover cleanly across add-on drains, mystery bounty club reads, and bounty-only PKO entry close', () => {
  it('retries triggerAddOnPeriod in addOnStage and on maintenance thaw when addOnDrainPending parked tables before DB proof', async () => {
    const { m } = cohortSatelliteManager(5);
    m.isCohortSatellite = () => false;
    m.addOnDrainPending = true;
    m.addOnPeriodTriggered = false;
    m.prizePoolFinalized = false;
    const triggerSpy = vi.spyOn(m, 'triggerAddOnPeriod').mockImplementation(async () => {
      m.addOnPeriodTriggered = true;
      m.addOnDrainPending = false;
    });
    m.tryTournamentAddOns = vi.fn(async () => undefined);
    m.scheduleAddOnRetry = vi.fn();

    m.eliminationSweepCursor.advanceTo(4);
    m.eliminationWorkBudgetExpired = () => m.eliminationSweepCursor.nextStage >= 5;
    await m.runEliminationSweep(new AbortController().signal);
    expect(triggerSpy).toHaveBeenCalledTimes(1);
    expect(m.addOnDrainPending).toBe(false);
    expect(m.addOnPeriodTriggered).toBe(true);

    // Also verify thaw recovery when pendingAddOnPeriod was held across a maintenance freeze:
    m.addOnPeriodTriggered = false;
    m.pendingAddOnPeriod = true;
    m.onBreak = false;
    await m.resyncAddOnPeriodAfterMaintenanceThaw();
    expect(triggerSpy).toHaveBeenCalledTimes(2);
    expect(m.pendingAddOnPeriod).toBe(false);
  });

  it('re-reads tournamentClub inside maybeActivateMysteryBounty when boot readTournamentClub left it undefined', async () => {
    const m: any = new TournamentManager(EVENT, {} as any, id(9), performance.now() + 60_000);
    m.running = true;
    m.isRunning = () => true;
    m.prizePoolFinalized = true;
    m.tournamentEntryWindowClosed = true;
    m.mysteryBountyStage = 'pending';
    m.tournamentClub = undefined;
    m.allTablesBetweenHands = () => true;
    m.holdMysteryActivationBoundary = vi.fn();
    m.tournamentCache = {
      id: EVENT,
      club_id: id(55),
      is_mystery_bounty: true,
      mystery_bounty_stage: 'pending',
      mystery_bounty_activation: 'entry_close',
    };
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      const q: Record<string, any> = {};
      for (const step of ['select', 'eq', 'order']) q[step] = () => q;
      q.range = async () => ({
        data: table === 'tournament_players' ? Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, rebuys: 0 })) : [],
        count: table === 'tournament_players' ? 12 : 0,
        error: null,
      });
      q.maybeSingle = async () => ({
        data: {
          id: EVENT,
          club_id: id(55),
          is_mystery_bounty: true,
          mystery_bounty_stage: 'pending',
          bounty_pool: 0,
        },
        error: null,
      });
      return q as never;
    }) as never);
    const readClub = vi.spyOn(m, 'readTournamentClub').mockImplementation(async () => {
      m.tournamentClub = { asset: 'chips', is_platform: false, union_id: id(1) };
    });

    const stillHolding = await m.maybeActivateMysteryBounty(5);
    expect(readClub).toHaveBeenCalledWith(id(55));
    expect(stillHolding).toBe(false);
    expect(
      rpc.report.mock.calls.some((c) => c[1] === 'Tournament.mystery_bounty_unit_unknown')
    ).toBe(false);
  });

  it('parks a 2-player bounty-only PKO table and wakes an immediate sweep when markPrizePoolFinalized closes entry', () => {
    const { m, engine } = cohortSatelliteManager(2);
    m.isCohortSatellite = () => false;
    m.tournamentCache = {
      id: EVENT,
      format_contract: 'mtt-v2',
      tournament_type: 'MTT',
      is_pko: true,
      is_mystery_bounty: false,
      buy_in_amount: '0.00',
      guaranteed_prize: '0.00',
      prize_pool: '0.00',
      bounty_pool: '120.00',
      prize_pool_finalized: false,
    };
    m.prizePoolFinalized = false;

    m.markPrizePoolFinalized();
    expect(m.prizePoolFinalized).toBe(true);
    expect(engine.pauseAfterHand).toHaveBeenCalledWith(BOUNTY_ONLY_FINAL_TWO_PARK_MS, {
      beforeNextHand: true,
    });
    expect(m.requestUrgentEliminationSweepAfter).toHaveBeenCalledWith(0);
  });
});
