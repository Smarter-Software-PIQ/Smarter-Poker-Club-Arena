/**
 * THE STOPPED TABLES OF A FINISHED EVENT ARE NOT STALLED TABLES (2026-12-31)
 *
 * A manager stop that fails after its table engines have stopped throws
 * before it unregisters them, and a committed finish whose cleanup cannot
 * release a table leaves it the same way: stopped, still registered, still
 * holding the seats it last loaded, under a manager that stays in the map on
 * its quarantine retry. A stopped engine answers dealableCount() and
 * msSinceProgress() from that leftover memory and no reader asked whether it
 * was running, so the final table of a chopped event or the tables of a
 * cancelled one were counted as tables that should be dealing and were not
 * (poker_stalled_tables and PokerTablesFrozen, the fleet stall maximum, the
 * liveness verdict, the deal-rate verifier's list).
 *
 * GameServer.tableLivenessSnapshot now reports no dealable seat for a table
 * that is not running when its own manager says the event is over: the finish
 * is committed (hasCommittedFinish) or the cancellation is
 * (hasCommittedCancellation, set once from the settled closure receipt). The
 * stopped table of an event that is still RUNNING keeps counting exactly as
 * before, and an ended event's table stays in the not-running gauges.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./services/errorReporter.js', () => ({
  reportError: vi.fn(),
  describeError: (value: unknown) => String(value),
}));

import { GameServer } from './GameServer.js';
import { evaluateEngineLiveness } from './engine/EngineLivenessVerdict.js';
import { fleetStallMaxMs } from './fleetStallMax.js';
import { TournamentManagerBase } from './tournament/TournamentManagerBase.js';

const SRC = readFileSync(join(__dirname, 'GameServer.ts'), 'utf8');
const BASE = readFileSync(join(__dirname, 'tournament/TournamentManagerBase.ts'), 'utf8');

const FINISHED = 'table-of-a-finished-event';
const CANCELLED = 'table-of-a-cancelled-event';
const LIVE = 'table-of-a-running-event';
const DEALING = 'table-still-dealing-its-last-hand';
const TWENTY_MINUTES = 20 * 60_000;

/** A table engine as the snapshot reads it: five funded seats, silent for twenty minutes. */
function engine(running: boolean, msSinceProgress = TWENTY_MINUTES) {
  return {
    isTournament: () => true,
    seatedCount: () => 5,
    dealableCount: () => 5,
    humansSeated: () => 2,
    getHandCount: () => 40,
    msSinceProgress: () => msSinceProgress,
    settlementAgeMs: () => 0,
    describeLoopPhase: () => 'stopped',
    isPausedByDesign: () => false,
    hasLiveDecisionClock: () => false,
    isRunning: () => running,
    hasNeverStarted: () => false,
    msSinceLoopPhase: () => msSinceProgress,
  };
}

function manager(tableIds: string[], ended: 'finished' | 'cancelled' | null) {
  return {
    getPublicLiveTableFormat: () => 'mtt' as const,
    getPublicLiveTableClubId: () => null,
    hasSatelliteTarget: () => false,
    getTableIds: () => tableIds,
    hasCommittedFinish: () => ended === 'finished',
    hasCommittedCancellation: () => ended === 'cancelled',
  };
}

function server() {
  const s: any = new GameServer();
  s.tournamentEngines = new Map();
  s.tableEngines = new Map();
  return s;
}

type Row = ReturnType<GameServer['getStatus']> extends never ? never : any;
const stalled = (rows: Row[]) =>
  rows.filter(
    (t) => t.dealable >= 2 && !t.paused && !t.liveDecisionClock && t.msSinceProgress > 120_000
  );
const verdict = (rows: Row[]) =>
  evaluateEngineLiveness({
    isLeader: true,
    processUptimeMs: 60 * 60_000,
    discoveryLoopStalledMs: 0,
    discoveryStaleMs: 0,
    dbConfirmedDead: false,
    tables: rows,
  });

describe('the stopped tables of a finished event are not stalled tables', () => {
  it('a chopped final table whose manager could not finish its stop is not a stalled table', () => {
    const s = server();
    s.tournamentEngines.set('finished-event', manager([FINISHED], 'finished'));
    s.tableEngines.set(FINISHED, engine(false));
    const rows = s.tableLivenessSnapshot();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tableId: FINISHED, dealable: 0, running: false });
    expect(stalled(rows)).toEqual([]);
    expect(fleetStallMaxMs(rows)).toBe(0);
    // It was the only table: before this law the whole fleet read as stalled
    // and the liveness verdict was 'dead'.
    expect(verdict(rows)).toMatchObject({
      status: 'ok',
      deadStalledCount: 0,
      dealableTableCount: 0,
    });
    // Still seen by the not-running gauges until its manager is gone.
    expect(rows.filter((t: Row) => t.isTournament && !t.running)).toHaveLength(1);
  });

  it('the stopped tables of a cancelled event are not stalled tables either', () => {
    const s = server();
    s.tournamentEngines.set('cancelled-event', manager([CANCELLED], 'cancelled'));
    s.tableEngines.set(CANCELLED, engine(false));
    const rows = s.tableLivenessSnapshot();
    expect(rows[0]).toMatchObject({ tableId: CANCELLED, dealable: 0, running: false });
    expect(stalled(rows)).toEqual([]);
    expect(fleetStallMaxMs(rows)).toBe(0);
  });

  it('the stopped table of an event that is still RUNNING keeps counting exactly as before', () => {
    const s = server();
    s.tournamentEngines.set('running-event', manager([LIVE], null));
    s.tableEngines.set(LIVE, engine(false));
    const rows = s.tableLivenessSnapshot();
    expect(rows[0]).toMatchObject({ tableId: LIVE, dealable: 5, running: false });
    expect(stalled(rows).map((t: Row) => t.tableId)).toEqual([LIVE]);
    expect(fleetStallMaxMs(rows)).toBe(TWENTY_MINUTES);
    expect(verdict(rows)).toMatchObject({ status: 'dead', deadStalledCount: 1 });
  });

  it('a table of a finished event that is still running is read as it is', () => {
    // The committed finish does not hide a dealer that has not stopped: only a
    // stopped engine's leftover seats are discounted.
    const s = server();
    s.tournamentEngines.set('finished-event', manager([DEALING], 'finished'));
    s.tableEngines.set(DEALING, engine(true, 5_000));
    expect(s.tableLivenessSnapshot()[0]).toMatchObject({ dealable: 5, running: true });
  });

  it('a stopped table no ended event owns keeps its seats, cash included', () => {
    const s = server();
    s.tournamentEngines.set('finished-event', manager([FINISHED], 'finished'));
    s.tableEngines.set(FINISHED, engine(false));
    s.tableEngines.set('cash-table', { ...engine(false), isTournament: () => false });
    const rows = s.tableLivenessSnapshot();
    expect(rows.find((t: Row) => t.tableId === 'cash-table')).toMatchObject({ dealable: 5 });
    expect(rows.find((t: Row) => t.tableId === FINISHED)).toMatchObject({ dealable: 0 });
  });

  it('every reader of the stall takes its seats from this one snapshot', () => {
    // The discount is made once, at the source. A reader that asked an engine
    // for dealableCount() itself would count the leftover seats again.
    expect(
      SRC.match(/dealable: stoppedAfterItsEventEnded \? 0 : engine\.dealableCount\(\)/g)
    ).toHaveLength(1);
    expect(SRC).toMatch(
      /this\.tableLivenessSnapshot\(\)\s*\.filter\(\(t\) => t\.dealable >= 2 && !t\.paused\)/
    );
    expect(SRC).toMatch(
      /const stalled = liveness\.filter\(\s*\(t\) => t\.dealable >= 2 && !t\.paused/
    );
    expect(SRC).toMatch(/poker_fleet_table_stall_max_ms \$\{fleetStallMaxMs\(liveness\)\}/);
    expect(SRC).toMatch(/tables: liveness,/);
  });
});

describe('a committed cancellation is a latch', () => {
  it('is false until noted, then true', () => {
    const m: any = { cancellationCommitted: false };
    expect(TournamentManagerBase.prototype.hasCommittedCancellation.call(m)).toBe(false);
    TournamentManagerBase.prototype.noteCancellationCommitted.call(m);
    expect(TournamentManagerBase.prototype.hasCommittedCancellation.call(m)).toBe(true);
  });

  it('is set in one place and never cleared', () => {
    expect(BASE.match(/cancellationCommitted = true/g)).toHaveLength(1);
    // The field's own initialiser is the only `= false`.
    expect(BASE.match(/cancellationCommitted = false/g)).toHaveLength(1);
    expect(BASE).toMatch(/private cancellationCommitted = false;/);
  });

  it('is noted only where the settled closure receipt is in hand', () => {
    expect(SRC.match(/noteCancellationCommitted/g)).toHaveLength(1);
    const settled = SRC.slice(
      SRC.indexOf("if (data.state === 'settled') {"),
      SRC.indexOf('manager.releaseTournamentAbortBoundary(operationId);')
    );
    expect(settled).toContain('data.receipt?.fully_settled !== true');
    expect(settled).toContain("data.tournament_status !== 'CANCELLED'");
    expect(settled).toContain("throw new Error('tournament_abort_terminal_owner_mismatch')");
    expect(settled.indexOf('manager.noteCancellationCommitted?.()')).toBeGreaterThan(
      settled.indexOf("throw new Error('tournament_abort_terminal_owner_mismatch')")
    );
  });
});
