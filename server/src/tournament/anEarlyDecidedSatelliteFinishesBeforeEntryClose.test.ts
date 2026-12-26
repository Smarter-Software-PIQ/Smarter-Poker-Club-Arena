import { afterEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => ({ read: vi.fn(), settle: vi.fn(), report: vi.fn() }));
vi.mock('./satelliteQualifierRpc.js', () => ({
  readSatelliteQualifierState: rpc.read,
  requestSatelliteQualifierReceipt: rpc.settle,
}));
vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => false }));
vi.mock('../services/errorReporter.js', () => ({
  reportError: rpc.report,
  reportWarning: vi.fn(),
  describeError: (value: unknown) => String(value),
}));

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

  // Jump the cursor straight to FINISH_STAGE (2) and pause after stage 2 completes so we isolate finishStage behavior.
  m.eliminationSweepCursor.advanceTo(2);
  m.eliminationWorkBudgetExpired = () => m.eliminationSweepCursor.nextStage >= 3;
  return { m, getCountQueries: () => countQueries };
}

afterEach(() => {
  vi.restoreAllMocks();
  rpc.read.mockReset();
  rpc.settle.mockReset();
  rpc.report.mockReset();
});

describe('an early-decided cohort satellite finishes immediately instead of freezing while entry_open', () => {
  it('calls finishTournament(winner) when entry_open and remaining playing count reaches 1', async () => {
    const { m, getCountQueries } = cohortSatelliteManager(1);
    rpc.read.mockResolvedValue({ state: 'entry_open' });
    await m.runEliminationSweep(new AbortController().signal);
    expect(getCountQueries()).toBe(1);
    expect(m.finishTournament).toHaveBeenCalledTimes(1);
    expect(m.finishTournament).toHaveBeenCalledWith(WINNER);
  });

  it('keeps playing without calling finishTournament when entry_open and > 1 players remain', async () => {
    const { m, getCountQueries } = cohortSatelliteManager(5);
    rpc.read.mockResolvedValue({ state: 'entry_open' });
    await m.runEliminationSweep(new AbortController().signal);
    expect(getCountQueries()).toBe(1);
    expect(m.finishTournament).not.toHaveBeenCalled();
  });

  it('short-circuits finishStage without querying remaining players once pool is finalized and continuing', async () => {
    const { m, getCountQueries } = cohortSatelliteManager(5);
    m.prizePoolFinalized = true;
    m.tournamentCache.prize_pool_finalized = true;
    rpc.read.mockResolvedValue({
      state: 'continuing',
      fullTicketCount: 3,
      qualifierIds: [id(1), id(2), id(3), id(4), id(5)],
    });
    await m.runEliminationSweep(new AbortController().signal);
    expect(getCountQueries()).toBe(0);
    expect(m.finishTournament).not.toHaveBeenCalled();
  });
});
