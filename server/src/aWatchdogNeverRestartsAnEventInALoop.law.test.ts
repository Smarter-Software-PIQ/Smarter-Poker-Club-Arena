/**
 * LAW: A WATCHDOG NEVER RESTARTS AN EVENT IN A LOOP (Nightly 35K, December 30
 * 2026).
 *
 * From 20:45 to 21:25 Chicago the stalled-bust watchdog handed the Nightly 35K
 * (83 tables, 669 players) to a successor about nine times. Each hand-off
 * parks and reloads every table through the event's own database lane; the
 * reloads kept the lane full, so no bust could be recorded for two minutes,
 * so the watchdog fired again. Players sat at frozen tables for up to ten
 * minutes, no bust was recorded for forty, and it ended only with a hard
 * engine restart. The stalled-sweep path had no budget and its own two-minute
 * clock, and the rebuild of a drain held at a park moved no clock at all, so
 * two paths took turns at 20:50 and 20:53.
 *
 *  1. The stuck-table and stalled-sweep watchdogs together hand one event on
 *     at most three times an hour; a bust recorded after the last hand-off
 *     gives the budget back; past it the event pages once and is not restarted
 *     (a stalled bust stage then takes one announced pause, 2026-12-31).
 *  2. Every path that hands a whole event on moves one clock, and each path's
 *     spacing is measured from it.
 *  3. The first stall is still handed on at once (October 22 2026).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameServer } from './GameServer.js';
import { eventDatabaseBulkhead } from './services/supabase/eventDatabaseBulkhead.js';
import { reportError } from './services/errorReporter.js';

vi.mock('./services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('./services/financialAlerts.js', () => ({ raiseFinancialAlert: vi.fn(async () => {}) }));

const EVENT = '8dc7e413-0000-4000-8000-000000000001';
const TABLE = 'f76f9d68-0000-4000-8000-000000000001';
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 31, 2, 45, 0);

const pages = (key: string) =>
  vi.mocked(reportError).mock.calls.filter(([, context]) => context === key).length;

type Stall = { msInFlight: number; msBustWaiting: number } | null;

function sweepManager(view: { stall: Stall; bustProgressAt?: number; held?: boolean }) {
  return {
    getTableIds: () => [] as string[],
    getTablesFailingAdmission: () => [] as Array<{ tableId: string; msFailing: number }>,
    getStalledEliminationSweep: () =>
      view.stall ? { ...view.stall, stage: 1, step: null, msInStep: 0 } : null,
    requestSuccessorForStalledEliminationSweep: vi.fn(() => true),
    requestSuccessorForStuckTable: vi.fn(() => true),
    getSuccessorDrainHeldAtAPark: () =>
      view.held ? { msRequested: 3 * MIN, tableIds: [TABLE] } : null,
    getLastBustRecordedAtMs: () => view.bustProgressAt ?? 0,
    lastHandCompletedAtMs: () => 0,
  };
}

function server(manager: unknown) {
  const s = Object.create(GameServer.prototype) as any;
  s.tableEngines = new Map();
  s.tournamentEngines = new Map([[EVENT, manager]]);
  s.tournamentOwnedTables = new Set();
  s.unregisterTableEngine = vi.fn(() => true);
  s.retireTournamentManagerInDiscovery = vi.fn();
  return s;
}

// Past the ten-minute ceiling, so the rule that a rebuilt event gets time to
// record its busts (2026-12-31) has nothing left to hold: only the spacing and
// this budget stand between such an event and another restart.
const STALLED: Stall = {
  msInFlight: 0,
  msBustWaiting: GameServer.STALLED_ELIMINATION_SWEEP_MAX_IN_FLIGHT_MS,
};

beforeEach(() => {
  vi.mocked(reportError).mockClear();
  vi.spyOn(eventDatabaseBulkhead, 'parkedFor').mockReturnValue(0);
});
afterEach(() => vi.restoreAllMocks());

describe('the stalled-sweep watchdog has a budget', () => {
  it('hands a stalled event on at once, then at most three times an hour, and pages once', () => {
    const view = { stall: STALLED };
    const m = sweepManager(view);
    const s = server(m);
    // Every generation stalls again: nothing is ever recorded.
    for (let minute = 0; minute <= 59; minute++) s.escalateStuckTournamentTables(T0 + minute * MIN);
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(
      GameServer.TOURNAMENT_WATCHDOG_MAX_HANDOFFS
    );
    expect(pages('GameServer.stalled_elimination_successor_drain_requested')).toBe(3);
    expect(pages('GameServer.stalled_elimination_handoff_budget_exhausted')).toBe(1);
    // The first one was immediate (October 22 2026).
    expect(s.tournamentWatchdogHandoffsAt.get(EVENT)[0]).toBe(T0);
  });

  it('is not left for good: a hand-off an hour old leaves the budget', () => {
    const m = sweepManager({ stall: STALLED });
    const s = server(m);
    for (let minute = 0; minute <= 59; minute++) s.escalateStuckTournamentTables(T0 + minute * MIN);
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(3);
    s.escalateStuckTournamentTables(T0 + GameServer.TOURNAMENT_WATCHDOG_HANDOFF_WINDOW_MS);
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(4);
  });

  it('gives the whole budget back once a bust is recorded after the last hand-off', () => {
    const view: { stall: Stall; bustProgressAt?: number } = { stall: STALLED };
    const m = sweepManager(view);
    const s = server(m);
    for (let minute = 0; minute <= 10; minute++) s.escalateStuckTournamentTables(T0 + minute * MIN);
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(3);
    expect(pages('GameServer.stalled_elimination_handoff_budget_exhausted')).toBe(1);
    // The third successor records the backlog, and the sweep is healthy again.
    view.stall = null;
    view.bustProgressAt = T0 + 11 * MIN;
    s.escalateStuckTournamentTables(T0 + 12 * MIN);
    expect(s.tournamentWatchdogHandoffsAt.has(EVENT)).toBe(false);
    // A later, new stall is handed on at once again, and may page again.
    view.stall = STALLED;
    s.escalateStuckTournamentTables(T0 + 30 * MIN);
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(4);
  });

  it('a bust recorded before the last hand-off proves nothing about it', () => {
    const m = sweepManager({ stall: STALLED, bustProgressAt: T0 - MIN });
    const s = server(m);
    for (let minute = 0; minute <= 40; minute++) s.escalateStuckTournamentTables(T0 + minute * MIN);
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(3);
  });

  it('never asks a manager to park its field once the budget is spent', () => {
    const m = sweepManager({ stall: STALLED });
    const s = server(m);
    s.tournamentWatchdogHandoffsAt = new Map([
      [EVENT, [T0 - 30 * MIN, T0 - 20 * MIN, T0 - 10 * MIN]],
    ]);
    s.escalateStuckTournamentTables(T0);
    expect(m.requestSuccessorForStalledEliminationSweep).not.toHaveBeenCalled();
    expect(pages('GameServer.stalled_elimination_handoff_budget_exhausted')).toBe(1);
  });
});

describe('the stuck-table watchdog spends the same budget', () => {
  it('does not hand an event on for a fourth table inside the hour', () => {
    const m = sweepManager({ stall: null });
    const dead = ['a', 'b', 'c', 'd'].map((x) => `${x}0000000-0000-4000-8000-000000000001`);
    m.getTableIds = () => dead;
    const s = server(m);
    s.tableEngines = new Map(
      dead.map((id) => [
        id,
        { isRunning: () => false, isTournament: () => true, msSinceProgress: () => 1_000 },
      ])
    );
    s.tournamentOwnedTables = new Set(dead);
    // Each hand-off "takes" for one table only: the next table is asked next.
    let next = 0;
    m.requestSuccessorForStuckTable = vi.fn(
      (tableId: string) => tableId === dead[next] && ++next > 0
    );
    for (let minute = 0; minute <= 55; minute++) s.escalateStuckTournamentTables(T0 + minute * MIN);
    expect(next).toBe(GameServer.TOURNAMENT_WATCHDOG_MAX_HANDOFFS);
    expect(pages('GameServer.stuck_tournament_handoff_budget_exhausted')).toBe(1);
  });
});

describe('every path that hands an event on moves one clock', () => {
  it('a drain held at a park that was rebuilt is the hand-off the sweep path spaces from', () => {
    const view: { stall: Stall; held?: boolean } = { stall: STALLED };
    const m = sweepManager(view);
    const s = server(m);
    // 20:45 the stalled sweep asks for a successor.
    s.escalateStuckTournamentTables(T0);
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(1);
    // 20:48 only parked tables hold the drain: the manager is rebuilt.
    view.stall = null;
    view.held = true;
    s.escalateStuckTournamentTables(T0 + 3 * MIN);
    expect(s.retireTournamentManagerInDiscovery).toHaveBeenCalledTimes(1);
    expect(s.stuckTournamentLastHandoffAt.get(EVENT)).toBe(T0 + 3 * MIN);
    // 20:49 the successor's own sweep reads stalled. One minute after the
    // rebuild is inside the spacing; on the old clock (20:45) it was not.
    view.held = false;
    view.stall = STALLED;
    s.escalateStuckTournamentTables(T0 + 4 * MIN);
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(1);
  });

  it("a manager's own hand-off moves it too", () => {
    const m = sweepManager({ stall: null });
    const s = server(m);
    s.tournamentManagerRetirementOperations = new Map();
    s.launchServerLifecycleJob = vi.fn();
    s.stopTournamentManagerIfOwned = vi.fn(async () => true);
    vi.spyOn(Date, 'now').mockReturnValue(T0);
    s.handTournamentToSuccessorGeneration(EVENT, m);
    expect(s.launchServerLifecycleJob).toHaveBeenCalledTimes(1);
    expect(s.stuckTournamentLastHandoffAt.get(EVENT)).toBe(T0);
  });
});
