import { emptyManagerWakeInbox } from './__fixtures__/emptyManagerWakeInbox.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), reportError: vi.fn() }));
vi.mock('../services/supabase/client.js', () => ({
  supabase: { from: fixture.from, rpc: fixture.rpc },
  maintenanceSupabase: { from: fixture.from, rpc: fixture.rpc },
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: fixture.reportError }));
const { TournamentManagerEliminations } = await import('./TournamentManagerEliminations.js');
const { TournamentSweepWorkCursor } = await import('./TournamentSweepWorkCursor.js');

const USER = 'aaaaaaaa-0000-4000-8000-000000000002';
const EVENT = 'aaaaaaaa-0000-4000-8000-000000000001';

function setup(mode: 'rebought' | 'concurrent-rebuy' | 'unreadable', users = [USER]) {
  fixture.from.mockImplementation((table: string) => {
    if (table === 'tournament_manager_wakes') return emptyManagerWakeInbox();
    let head = false;
    let columns = '';
    const query: any = {
      select: (_columns: string, options?: { head?: boolean }) => {
        head = options?.head === true;
        columns = _columns;
        return query;
      },
      eq: () => query,
      lte: () => query,
      in: () => query,
      order: () => query,
      limit: () => query,
      gt: () => query,
      not: () => query,
      is: () => query,
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve(
          table === 'tournament_knockout_candidates'
            ? {
                data: users.map((userId) => ({
                  id: userId,
                  eliminated_user_id: userId,
                  hand_number: 123,
                  stack_before: 1000,
                  state: 'pending',
                  created_at: new Date(1000).toISOString(),
                })),
                count: users.length,
                error: null,
              }
            : head
              ? { count: users.length + 4, data: null, error: null }
              : {
                  data:
                    columns === 'id, position'
                      ? []
                      : users.map((user_id) => ({ user_id, chips: 0 })),
                  error: null,
                }
        ).then(resolve),
    };
    return query;
  });
  fixture.rpc.mockResolvedValue(
    mode === 'unreadable'
      ? { data: null, error: { message: 'rebuy decision read unavailable' } }
      : // An omitted row is the authoritative contract for a player who rebought
        // concurrently after the initial playing-zero snapshot was captured.
        { data: [], error: null }
  );
  const manager = Object.assign(Object.create(TournamentManagerEliminations.prototype), {
    recoveredOriginalAdmissions: new Map(),
    tournamentId: EVENT,
    running: true,
    pendingManagerWakes: new Map(),
    pendingManagerWakeGenerations: new Map(),
    eliminationSweepCursor: new TournamentSweepWorkCursor(),
    bustRefusalStreak: new Map(),
    bustAwaitingSinceMs: 1000,
    tournamentCache: { is_rebuy: true, is_reentry: true },
    resumeCommittedTerminalCleanup: vi.fn().mockResolvedValue(false),
    requestEliminationSweep: vi.fn(),
    requestUrgentEliminationSweepAfter: vi.fn(),
    tryTournamentRebuys: vi.fn().mockResolvedValue({
      rebought: new Set(mode === 'rebought' ? users.slice(0, 20) : []),
      deferredUntil: new Map(),
      answered: new Set(),
    }),
    checkDynamicTableExpansion: vi.fn().mockResolvedValue(true),
    tableEngines: new Map(),
    tournamentLeaseAuthorityIsCurrent: () => true,
    gameServer: { handTournamentToSuccessorGeneration: vi.fn() },
    // A pass whose busts all rebought or are still deciding goes on to its
    // later stages (aRebuyWindowDoesNotStarveTheBalancer). They are isolated
    // here; this file measures the bust clock, and the pass yields after the
    // balance stage on top of the real work budget.
    checkSatelliteQualifierCompletion: vi.fn(async () => 'continue'),
    checkFinalTableDeal: vi.fn(async () => true),
    checkTableBalance: vi.fn(async () => undefined),
    eliminationWorkBudgetExpired(this: any) {
      return (
        this.eliminationSweepCursor.nextStage >= 6 ||
        (TournamentManagerEliminations.prototype as any).eliminationWorkBudgetExpired.call(this)
      );
    },
  }) as any;
  manager.eliminationSweepCursor.advanceTo(1);
  return manager;
}

/** A real bust assignment and cursor yield; only the authoritative door is isolated. */
function assignmentManager(accepted: boolean) {
  const manager = setup('concurrent-rebuy');
  fixture.rpc.mockResolvedValue({ data: [{ user_id: USER, decision_open: false }], error: null });
  Object.assign(manager, {
    // The door's durable success/refusal is the input. Spend the work budget
    // after it answers so actual completedStage(2) retains a continuation.
    eliminatePlayer: vi.fn(async () => {
      vi.setSystemTime(Date.now() + 5001);
      return accepted;
    }),
    checkSatelliteQualifierCompletion: vi.fn(async () => {
      vi.setSystemTime(Date.now() + 5001);
      return 'continue';
    }),
  });
  return manager;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(130000);
});
afterEach(() => vi.useRealTimers());

describe('resolved rebuys do not manufacture a stalled tournament manager', () => {
  it.each(['rebought', 'concurrent-rebuy'] as const)(
    'clears the old bust clock after %s',
    async (mode) => {
      const manager = setup(mode);
      await manager.runEliminationSweep(new AbortController().signal);
      expect(manager.tryTournamentRebuys).toHaveBeenCalledOnce();
      expect(fixture.reportError).not.toHaveBeenCalled();
      expect(manager.isProcessingEliminations).toBe(false);
      expect(manager.getStalledEliminationSweep(130000)).toBeNull();
      expect(manager.requestSuccessorForStalledEliminationSweep()).toBe(false);
      expect(manager.gameServer.handTournamentToSuccessorGeneration).not.toHaveBeenCalled();
    }
  );

  it('retains an unresolved bust when its authoritative decision read fails', async () => {
    const manager = setup('unreadable');
    await manager.runEliminationSweep(new AbortController().signal);
    expect(manager.getStalledEliminationSweep(130000)).toMatchObject({
      msInFlight: 0,
      msBustWaiting: 129000,
    });
    expect(fixture.reportError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'rebuy decision read unavailable' }),
      'Tournament.rebuy_decisions_unavailable'
    );
    expect(manager.requestSuccessorForStalledEliminationSweep()).toBe(true);
    expect(manager.gameServer.handTournamentToSuccessorGeneration).toHaveBeenCalledOnce();
    // Nothing was recorded: the watchdog's hand-off budget is not given back.
    expect(manager.getLastBustRecordedAtMs() || 0).toBe(0);
  });

  it('starts a fresh pending clock for an authoritative future open decision', async () => {
    const manager = setup('concurrent-rebuy');
    fixture.rpc.mockResolvedValue({
      data: [
        { user_id: USER, decision_open: true, rebuy_prompt_until: new Date(160000).toISOString() },
      ],
      error: null,
    });
    await manager.runEliminationSweep(new AbortController().signal);
    expect(fixture.reportError).not.toHaveBeenCalled();
    expect(manager.requestUrgentEliminationSweepAfter).toHaveBeenCalled();
    expect(manager.getStalledEliminationSweep(130000)).toBeNull();
    expect(manager.getStalledEliminationSweep(249999)).toMatchObject({
      msInFlight: 0,
      msBustWaiting: 119999,
    });
    expect(manager.getStalledEliminationSweep(250000)).toMatchObject({
      msInFlight: 0,
      msBustWaiting: 120000,
    });
  });

  it.each([undefined, 'not-a-date', new Date(129999).toISOString()])(
    'retains the original clock when an open decision has no proven future deadline (%s)',
    async (deadline) => {
      const manager = setup('concurrent-rebuy');
      fixture.rpc.mockResolvedValue({
        data: [{ user_id: USER, decision_open: true, rebuy_prompt_until: deadline }],
        error: null,
      });
      await manager.runEliminationSweep(new AbortController().signal);
      expect(manager.getStalledEliminationSweep(130000)).toMatchObject({
        msInFlight: 0,
        msBustWaiting: 129000,
      });
    }
  );

  it('keeps a fresh pending clock when only the first twenty of twenty-one busts rebought', async () => {
    const users = Array.from(
      { length: 21 },
      (_, index) => `aaaaaaaa-0000-4000-8000-${String(index + 2).padStart(12, '0')}`
    );
    const manager = setup('rebought', users);
    await manager.runEliminationSweep(new AbortController().signal);
    expect(manager.tryTournamentRebuys).toHaveBeenCalledOnce();
    expect(manager.tryTournamentRebuys.mock.calls[0][0]).toEqual(users.slice(0, 20));
    expect(fixture.reportError).not.toHaveBeenCalled();
    expect(manager.bustAwaitingSinceMs).toBe(130000);
    expect(manager.getStalledEliminationSweep(249999)).toMatchObject({
      msInFlight: 0,
      msBustWaiting: 119999,
    });
    expect(manager.getStalledEliminationSweep(250000)).toMatchObject({
      msInFlight: 0,
      msBustWaiting: 120000,
    });
  });

  it('retires a fully committed bust before later cursor stages can age it into a stall', async () => {
    const manager = assignmentManager(true);
    await manager.runEliminationSweep(new AbortController().signal);
    expect(manager.eliminatePlayer).toHaveBeenCalledWith(USER, 5);
    expect(manager.eliminationSweepNextStage).toBe(2);
    // A recorded bust is the proof a hand-off worked (GameServer's budget).
    expect(manager.getLastBustRecordedAtMs()).toBeGreaterThan(0);
    // A later admission consumes its real continuation, without another bust
    // read. Successful assignment must already have retired that obligation.
    await manager.runEliminationSweep(new AbortController().signal);
    expect(manager.checkSatelliteQualifierCompletion).toHaveBeenCalledOnce();
    expect(manager.eliminationSweepNextStage).toBe(3);
    expect(manager.isProcessingEliminations).toBe(false);
    expect(fixture.reportError).not.toHaveBeenCalled();
    expect(manager.getStalledEliminationSweep(Date.now() + 120000)).toBeNull();
  });

  it('keeps a refused assignment pending across later cursor stages', async () => {
    const manager = assignmentManager(false);
    await manager.runEliminationSweep(new AbortController().signal);
    expect(manager.eliminatePlayer).toHaveBeenCalledWith(USER, 5);
    expect(manager.eliminationSweepNextStage).toBe(2);
    await manager.runEliminationSweep(new AbortController().signal);
    expect(manager.eliminationSweepNextStage).toBe(3);
    expect(manager.getStalledEliminationSweep(Date.now() + 120000)).toMatchObject({
      msInFlight: 0,
      msBustWaiting: 125001,
    });
  });

  it('a knockout that got no answer keeps its age, pass after pass', async () => {
    const manager = assignmentManager(false);
    manager.eliminatePlayer.mockImplementation(async () => {
      // What the knockout door's own error path leaves behind: the row was
      // locked and the database cancelled the call (freeze rehearsal, 2027-01-01).
      manager.knockoutDoorGaveNoAnswer = true;
      vi.setSystemTime(Date.now() + 8_000);
      return false;
    });
    for (let pass = 0; pass < 8; pass++) {
      manager.eliminationSweepCursor = new TournamentSweepWorkCursor();
      manager.eliminationSweepCursor.advanceTo(1);
      await manager.runEliminationSweep(new AbortController().signal);
    }
    // Waiting since 1,000 and never recorded: every pass used to start it again.
    expect(manager.getStalledEliminationSweep(Date.now())!.msBustWaiting).toBe(Date.now() - 1_000);
    expect(manager.getLastBustRecordedAtMs() || 0).toBe(0);
    expect(manager.waitingKnockouts()).toEqual([USER]);
  });

  it('a pass that recorded nobody does not give the restart budget back', async () => {
    const refused = assignmentManager(false);
    await refused.runEliminationSweep(new AbortController().signal);
    expect(refused.getLastBustRecordedAtMs() || 0).toBe(0);
    const deciding = setup('concurrent-rebuy');
    fixture.rpc.mockResolvedValue({
      data: [
        { user_id: USER, decision_open: true, rebuy_prompt_until: new Date(160000).toISOString() },
      ],
      error: null,
    });
    await deciding.runEliminationSweep(new AbortController().signal);
    expect(deciding.getLastBustRecordedAtMs() || 0).toBe(0);
  });

  it('retains a new hand-complete bust that arrives while the captured assignment is awaited', async () => {
    const manager = assignmentManager(true);
    let handComplete: ((tableId: string, stacks: Array<{ stack: number }>) => void) | undefined;
    const engine = {
      onHandComplete: (callback: typeof handComplete) => {
        handComplete = callback;
      },
      onPauseReady: vi.fn(),
      onRestartRequired: vi.fn(),
    };
    Object.assign(manager, {
      isCohortSatellite: () => false,
      mysteryActivationMayOpenOnBust: () => false,
      declareFieldDecidedIfOneStackRemains: vi.fn(),
      horseRebuyOfferMayHaveOpened: vi.fn(),
    });
    manager.gameServer.getTableEngine = (id: string) => manager.tableEngines.get(id);
    manager.tableEngines.set('another-table', engine);
    manager.wireEliminationWake(engine);
    manager.eliminatePlayer.mockImplementationOnce(async () => {
      await Promise.resolve();
      vi.setSystemTime(Date.now() + 5001);
      handComplete!('another-table', [{ stack: 0 }, { stack: 2000 }]);
      return true;
    });
    await manager.runEliminationSweep(new AbortController().signal);
    expect(manager.eliminatePlayer).toHaveBeenCalledOnce();
    expect(manager.requestEliminationSweep).toHaveBeenCalled();
    expect(manager.bustAwaitingSinceMs).toBeGreaterThan(0);
    expect(manager.getStalledEliminationSweep(Date.now() + 120000)).toMatchObject({
      msInFlight: 0,
      msBustWaiting: 120000,
    });
  });

  it('keeps the first of two new hand-complete bust times during an awaited receipt', async () => {
    const manager = assignmentManager(true);
    let handComplete: ((tableId: string, stacks: Array<{ stack: number }>) => void) | undefined;
    const engine = {
      onHandComplete: (callback: typeof handComplete) => {
        handComplete = callback;
      },
      onPauseReady: vi.fn(),
      onRestartRequired: vi.fn(),
    };
    Object.assign(manager, {
      isCohortSatellite: () => false,
      mysteryActivationMayOpenOnBust: () => false,
      declareFieldDecidedIfOneStackRemains: vi.fn(),
      horseRebuyOfferMayHaveOpened: vi.fn(),
    });
    manager.gameServer.getTableEngine = (id: string) => manager.tableEngines.get(id);
    manager.tableEngines.set('another-table', engine);
    manager.wireEliminationWake(engine);
    manager.eliminatePlayer.mockImplementationOnce(async () => {
      await Promise.resolve();
      vi.setSystemTime(135001);
      handComplete!('another-table', [{ stack: 0 }, { stack: 2000 }]);
      vi.setSystemTime(136001);
      handComplete!('another-table', [{ stack: 0 }, { stack: 3000 }]);
      return true;
    });
    await manager.runEliminationSweep(new AbortController().signal);
    expect(manager.bustAwaitingSinceMs).toBe(135001);
    expect(manager.getStalledEliminationSweep(255001)).toMatchObject({
      msInFlight: 0,
      msBustWaiting: 120000,
    });
    expect(manager.bustObservationInFlight).toBeNull();
    expect(fixture.reportError).not.toHaveBeenCalled();
  });

  it('retains the old clock when a successful bust query has no authoritative rows', async () => {
    const manager = assignmentManager(true);
    const query: any = {
      select: () => query,
      eq: () => query,
      lte: () => query,
      order: () => query,
      limit: () => query,
      gt: () => query,
      then: (resolve: any) => Promise.resolve({ data: null, error: null }).then(resolve),
    };
    fixture.from.mockReturnValueOnce(emptyManagerWakeInbox()).mockReturnValueOnce(query);
    await manager.runEliminationSweep(new AbortController().signal);
    expect(manager.eliminatePlayer).not.toHaveBeenCalled();
    expect(manager.getStalledEliminationSweep(130000)).toMatchObject({
      msInFlight: 0,
      msBustWaiting: 129000,
    });
    expect(fixture.reportError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('incomplete bust roster') }),
      'Tournament.busted_list_unavailable'
    );
    expect(manager.requestUrgentEliminationSweepAfter).toHaveBeenCalledWith(5000);
    expect(manager.bustObservationInFlight).toBeNull();
  });

  it('does not rewind bustAwaitingSinceMs behind lastBustProgressAt when a multi-bust batch drains (2026-12-14)', async () => {
    const users = [
      'aaaaaaaa-0000-4000-8000-000000000010',
      'aaaaaaaa-0000-4000-8000-000000000011',
      'aaaaaaaa-0000-4000-8000-000000000012',
    ];
    const manager = setup('concurrent-rebuy', users);
    fixture.rpc.mockResolvedValue({
      data: users.map((user_id) => ({ user_id, decision_open: false })),
      error: null,
    });
    let handComplete: ((tableId: string, stacks: Array<{ stack: number }>) => void) | undefined;
    const engine = {
      onHandComplete: (callback: typeof handComplete) => {
        handComplete = callback;
      },
      onPauseReady: vi.fn(),
      onRestartRequired: vi.fn(),
    };
    Object.assign(manager, {
      isCohortSatellite: () => false,
      mysteryActivationMayOpenOnBust: () => false,
      declareFieldDecidedIfOneStackRemains: vi.fn(),
      horseRebuyOfferMayHaveOpened: vi.fn(),
      eliminatePlayer: vi.fn(),
    });
    manager.gameServer.getTableEngine = (id: string) => manager.tableEngines.get(id);
    manager.tableEngines.set('another-table', engine);
    manager.wireEliminationWake(engine);

    let call = 0;
    manager.eliminatePlayer.mockImplementation(async () => {
      call++;
      if (call === 1) {
        // A new bust arrives on another table early in a 135-second 3-bust batch.
        vi.setSystemTime(132_000);
        handComplete!('another-table', [{ stack: 0 }, { stack: 2000 }]);
        vi.setSystemTime(180_000);
      } else if (call === 2) {
        vi.setSystemTime(230_000);
      } else {
        vi.setSystemTime(265_000);
      }
      return true;
    });

    await manager.runEliminationSweep(new AbortController().signal);
    expect(manager.eliminatePlayer).toHaveBeenCalledTimes(3);
    // Must NOT rewind to 132_000 (which would make msBustWaiting = 133_000 >= 120_000!).
    expect(manager.bustAwaitingSinceMs).toBe(230_000);
    expect(manager.getStalledEliminationSweep(265_000)).toMatchObject({
      msInFlight: 0,
      msBustWaiting: 35_000,
    });
  });

  it('advances bustAwaitingSinceMs on partial tryTournamentRebuys progress when some players proceed to elimination (2026-12-14)', async () => {
    const users = ['aaaaaaaa-0000-4000-8000-000000000020', 'aaaaaaaa-0000-4000-8000-000000000021'];
    const manager = setup('concurrent-rebuy', users);
    manager.tryTournamentRebuys.mockResolvedValue({
      rebought: new Set([users[0]]),
      deferredUntil: new Map(),
      answered: new Set(),
    });
    // Fail the rebuy decision read for the remaining player so the sweep stops right after tryTournamentRebuys.
    fixture.rpc.mockResolvedValue({ data: null, error: { message: 'transient' } });
    await manager.runEliminationSweep(new AbortController().signal);
    // Partial rebuy progress refreshed the wait clock from 1_000 to 130_000.
    expect(manager.bustAwaitingSinceMs).toBe(130_000);
    expect(manager.getStalledEliminationSweep(130_000)).toBeNull();
  });
});
