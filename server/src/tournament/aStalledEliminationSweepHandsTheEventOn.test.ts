import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameServer } from '../GameServer.js';
import { TournamentManagerBase } from './TournamentManagerBase.js';
import { eventDatabaseBulkhead } from '../services/supabase/eventDatabaseBulkhead.js';

/*
 * A STALLED BUST SWEEP HANDS THE EVENT TO A FRESH GENERATION (2026-10-22).
 *
 * Coffee Break Freeroll (PLO4) f5a98d7e: one admitted elimination sweep never
 * settled, so for 23 minutes no bust was recorded, every table break and
 * re-admission refused on unrecorded busts, and six tables lost their dealer.
 * The stalled sweep itself now triggers the hand-off.
 */

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 11, 18, 0, 0));
});
afterEach(() => {
  vi.restoreAllMocks();
});

const A = 'aaaaaaaa-0000-4000-8000-000000000002';
const B = 'aaaaaaaa-0000-4000-8000-000000000003';

function eng(running: boolean, betweenHands: boolean) {
  return {
    isRunning: vi.fn(() => running),
    isBetweenHands: vi.fn(() => betweenHands),
    pauseAfterHand: vi.fn(),
  };
}

function manager(engines: [string, any][], processing: boolean, startedAt: number, bustSince = 0) {
  const m = Object.create(TournamentManagerBase.prototype) as any;
  m.running = true;
  m.tournamentLeaseAuthorityIsCurrent = () => true;
  m.bustAwaitingSinceMs = bustSince;
  m.tournamentId = 'eeeeeeee-0000-4000-8000-000000000001';
  m.tableEngines = new Map(engines);
  m.isProcessingEliminations = processing;
  m.eliminationSweepStartedAt = startedAt;
  m.gameServer = { handTournamentToSuccessorGeneration: vi.fn() };
  return m;
}

describe('a stalled elimination sweep hands the event to a fresh generation', () => {
  it('reports how long the in-flight sweep has been running', () => {
    const m = manager([], true, 1_000);
    expect(m.getStalledEliminationSweep(181_000)).toEqual({
      msInFlight: 180_000,
      msBustWaiting: 0,
      msOldestKnockout: 0,
      stage: -1,
      step: null,
      msInStep: 0,
    });
  });

  it('names the step a stalled sweep is stuck in, and for how long', () => {
    const m = manager([], true, 1_000);
    m.eliminationSweepStep = 'recoverPendingBountyObligations';
    m.eliminationSweepStepAt = 61_000;
    expect(m.getStalledEliminationSweep(181_000)).toEqual({
      msInFlight: 180_000,
      msBustWaiting: 0,
      msOldestKnockout: 0,
      stage: -1,
      step: 'recoverPendingBountyObligations',
      msInStep: 120_000,
    });
  });

  it('records each step the sweep enters', () => {
    const m = manager([], true, 1);
    const before = Date.now();
    m.noteEliminationSweepStep('eliminatePlayer');
    expect(m.eliminationSweepStep).toBe('eliminatePlayer');
    expect(m.eliminationSweepStepAt).toBeGreaterThanOrEqual(before);
  });

  it('reports nothing while no sweep is in flight', () => {
    expect(manager([], false, 0).getStalledEliminationSweep(5_000)).toBeNull();
    expect(manager([], true, 0).getStalledEliminationSweep(5_000)).toBeNull();
  });

  it('parks every running table and hands off once all are between hands', () => {
    const a = eng(true, true);
    const b = eng(true, true);
    const m = manager(
      [
        [A, a],
        [B, b],
      ],
      true,
      1
    );
    expect(m.requestSuccessorForStalledEliminationSweep()).toBe(true);
    expect(a.pauseAfterHand).toHaveBeenCalledWith(undefined, {
      beforeNextHand: true,
      untilResumed: true,
    });
    expect(b.pauseAfterHand).toHaveBeenCalledWith(undefined, {
      beforeNextHand: true,
      untilResumed: true,
    });
    expect(m.gameServer.handTournamentToSuccessorGeneration).toHaveBeenCalledWith(
      m.tournamentId,
      m
    );
  });

  it('never cuts a hand short: waits while a table still has cards in the air', () => {
    const a = eng(true, false);
    const m = manager([[A, a]], true, 1);
    expect(m.requestSuccessorForStalledEliminationSweep()).toBe(true);
    expect(a.pauseAfterHand).toHaveBeenCalled();
    expect(m.gameServer.handTournamentToSuccessorGeneration).not.toHaveBeenCalled();
  });

  it('times a bust the bust stage never completed, even with no sweep in flight', () => {
    // A sweep that returns early on every pass leaves no promise in flight;
    // the waiting bust is what proves the event is stuck.
    const m = manager([], false, 0, 10_000);
    expect(m.getStalledEliminationSweep(130_000)).toEqual({
      msInFlight: 0,
      msBustWaiting: 120_000,
      msOldestKnockout: 120_000,
      stage: -1,
      step: null,
      msInStep: 0,
    });
  });

  it('hands off an event whose busts are waiting though no sweep is in flight', () => {
    const a = eng(true, true);
    const m = manager([[A, a]], false, 0, 1);
    expect(m.requestSuccessorForStalledEliminationSweep()).toBe(true);
    expect(m.gameServer.handTournamentToSuccessorGeneration).toHaveBeenCalled();
  });

  it('does nothing once the sweep has settled', () => {
    const a = eng(true, true);
    const m = manager([[A, a]], false, 0);
    expect(m.requestSuccessorForStalledEliminationSweep()).toBe(false);
    expect(a.pauseAfterHand).not.toHaveBeenCalled();
    expect(m.gameServer.handTournamentToSuccessorGeneration).not.toHaveBeenCalled();
  });

  it('does not trigger a full-tournament successor drain while an elimination sweep is actively making step progress (2026-12-14)', () => {
    const now = 500_000;
    const makeServer = (
      stalled: ReturnType<TournamentManagerBase['getStalledEliminationSweep']>
    ) => {
      const requestSuccessorForStalledEliminationSweep = vi.fn(() => true);
      const server = Object.create(GameServer.prototype) as any;
      server.tableEngines = new Map();
      server.tournamentEngines = new Map([
        [
          '2260af9e-0000-4000-8000-000000000001',
          {
            getTableIds: () => [],
            getTablesFailingAdmission: () => [],
            getStalledEliminationSweep: () => stalled,
            requestSuccessorForStalledEliminationSweep,
          },
        ],
      ]);
      return { server, requestSuccessorForStalledEliminationSweep };
    };

    // Exact Prime Time Free Buy false positive: 131 s total sweep time recording a
    // large bust batch, while both oldest bust wait and current eliminatePlayer step
    // are only 7 s old. Must NOT freeze the entire tournament for a successor drain.
    const activeBatch = makeServer({
      msInFlight: 131_000,
      msBustWaiting: 7_000,
      msOldestKnockout: 7_000,
      stage: 1,
      step: 'eliminatePlayer',
      msInStep: 7_000,
    });
    activeBatch.server.escalateStuckTournamentTables(now);
    expect(activeBatch.requestSuccessorForStalledEliminationSweep).not.toHaveBeenCalled();

    // Truly hung inside a tracked step (>= 2 min): MUST still trigger immediately.
    const hungStep = makeServer({
      msInFlight: 131_000,
      msBustWaiting: 7_000,
      msOldestKnockout: 7_000,
      stage: 1,
      step: 'eliminatePlayer',
      msInStep: GameServer.STALLED_ELIMINATION_SWEEP_MS,
    });
    hungStep.server.escalateStuckTournamentTables(now);
    expect(hungStep.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(1);

    // No step tracked (step === null) with msInFlight >= 2 min: falls back to msInFlight.
    const untrackedHang = makeServer({
      msInFlight: GameServer.STALLED_ELIMINATION_SWEEP_MS,
      msBustWaiting: 0,
      msOldestKnockout: 0,
      stage: -1,
      step: null,
      msInStep: 0,
    });
    untrackedHang.server.escalateStuckTournamentTables(now);
    expect(untrackedHang.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(1);

    // Bust waiting >= 2 min even if step keeps advancing: MUST trigger immediately.
    const bustStarved = makeServer({
      msInFlight: 10_000,
      msBustWaiting: GameServer.STALLED_ELIMINATION_SWEEP_MS,
      msOldestKnockout: GameServer.STALLED_ELIMINATION_SWEEP_MS,
      stage: 1,
      step: 'db:tournament_players',
      msInStep: 5_000,
    });
    bustStarved.server.escalateStuckTournamentTables(now);
    expect(bustStarved.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(1);

    // Step-cycling livelock past absolute 10-minute ceiling: MUST still trigger.
    const livelock = makeServer({
      msInFlight: GameServer.STALLED_ELIMINATION_SWEEP_MAX_IN_FLIGHT_MS,
      msBustWaiting: 0,
      msOldestKnockout: 0,
      stage: 1,
      step: 'db:tournament_players',
      msInStep: 3_000,
    });
    livelock.server.escalateStuckTournamentTables(now);
    expect(livelock.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(1);
  });
  it('does not hand the event on again within ten minutes while its database calls are still queued (Nightly 35K, 2026-12-30)', () => {
    const id = '8dc7e413-0000-4000-8000-000000000001';
    const request = vi.fn(() => true);
    const server = Object.create(GameServer.prototype) as any;
    server.tableEngines = new Map();
    const t0 = 1_000_000;
    server.tournamentEngines = new Map([
      [
        id,
        {
          getTableIds: () => [],
          getTablesFailingAdmission: () => [],
          // The same bust keeps waiting: at eight minutes it passes the
          // ten-minute ceiling a rebuilt event is judged by (2026-12-31), so
          // from there only the queue rule holds the next hand-off.
          getStalledEliminationSweep: (now: number) => ({
            msInFlight: 0,
            msBustWaiting: now - t0 + GameServer.STALLED_ELIMINATION_SWEEP_MS + 1_000,
            msOldestKnockout: now - t0 + GameServer.STALLED_ELIMINATION_SWEEP_MS + 1_000,
            stage: 0,
            step: null,
            msInStep: 0,
          }),
          requestSuccessorForStalledEliminationSweep: request,
        },
      ],
    ]);
    const parked = vi.spyOn(eventDatabaseBulkhead, 'parkedFor');
    // The first stall is handed on at once, queue or no queue.
    parked.mockReturnValue(200);
    server.escalateStuckTournamentTables(t0);
    expect(request).toHaveBeenCalledTimes(1);
    // Two, four and nine minutes later the bust still waits behind the
    // event's own queue: another reload of every table would only refill it.
    for (const minutes of [2.1, 4.2, 9.9]) {
      server.escalateStuckTournamentTables(t0 + minutes * 60_000);
    }
    expect(request).toHaveBeenCalledTimes(1);
    expect(parked).toHaveBeenCalledWith(id);
    // Past the spacing the event is handed on again even with a queue.
    server.escalateStuckTournamentTables(
      t0 + GameServer.STUCK_TOURNAMENT_HANDOFF_SPACING_MS + 1_000
    );
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('still hands on, two minutes after the last hand-off, an event stalled past the ten-minute ceiling with nothing queued', () => {
    const request = vi.fn(() => true);
    const server = Object.create(GameServer.prototype) as any;
    server.tableEngines = new Map();
    server.tournamentEngines = new Map([
      [
        'f5a98d7e-0000-4000-8000-000000000001',
        {
          getTableIds: () => [],
          getTablesFailingAdmission: () => [],
          getStalledEliminationSweep: () => ({
            msInFlight: GameServer.STALLED_ELIMINATION_SWEEP_MAX_IN_FLIGHT_MS,
            msBustWaiting: 0,
            msOldestKnockout: 0,
            stage: -1,
            step: null,
            msInStep: 0,
          }),
          requestSuccessorForStalledEliminationSweep: request,
        },
      ],
    ]);
    vi.spyOn(eventDatabaseBulkhead, 'parkedFor').mockReturnValue(0);
    const t0 = 2_000_000;
    server.escalateStuckTournamentTables(t0);
    server.escalateStuckTournamentTables(t0 + GameServer.STALLED_ELIMINATION_SWEEP_MS + 1_000);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
