/**
 * A BREAKING TABLE IS MOVED AT ITS OWN BOUNDARY, NOT AFTER THE SWEEP
 * (2026-12-22, owner report: "Balancing Tables - Next Hand Starts
 * Momentarily" on Nightly 35K table 84, hand 63117503).
 *
 * Table 84 was told to break at 04:25:48.79 UTC, its hand ended at
 * 04:26:17.48, and its seven players were moved between 04:26:24.26 and
 * 04:26:25.66. Production 2026-12-13 to 2026-12-22: the first player of a
 * breaking table left a median 1.2 to 2.4 s after the table's normal next
 * deal (8 to 27 s at p90), while single-seat balance moves landed about a
 * second before it. A single-seat source is moved at its park edge and inside
 * a running sweep; a breaking table only asked for a sweep and was worked in
 * that sweep's balance stage, after every stage before it.
 *
 * The law: a durable break whose source dealer is parked is worked by the
 * sweep that holds the manager at its next yield point, through the same
 * visit window the balance stage uses; a table still playing its hand is left
 * alone; with no break open nothing is read; one attempt before the bust
 * stage and one after it per sweep; a break another owner is already working
 * is not worked twice.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportError } from '../services/errorReporter.js';
import { TournamentManager } from './TournamentManager.js';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EVENT = id(1);
const GENERATION = id(9);
const SOURCE = id(2001);
const BREAK = id(5001);

function fakeEngine() {
  return {
    awaitsTournamentMoveClaim: vi.fn(() => false),
    hasClaimedTournamentMoveBoundary: vi.fn(() => false),
  };
}

function breakState(state: 'park_requested' | 'begun' | 'close_confirmed' = 'park_requested') {
  return {
    ok: true,
    reason: null,
    break_id: BREAK,
    tournament_id: EVENT,
    source_table_id: SOURCE,
    lifecycle: '1',
    state,
    revision: '1',
    custody_id: null,
    custody_generation: null,
    members: [],
    terminal_handoff_required: false,
  };
}

function manager() {
  const m: any = new TournamentManager(EVENT, {} as any, GENERATION, performance.now() + 60_000);
  m.running = true;
  m.lifecycleEpoch.begin();
  m.eliminationSweepDeadlineAt = 0;
  m.eliminationSweepStartedAt = 1_000;
  m.isProcessingEliminations = true;
  m.eliminationMutationAllowed = () => true;
  m.requestUrgentEliminationSweepAfter = vi.fn();
  m.requestEliminationSweep = vi.fn();
  m.tournamentBreakDiscoveryComplete = true;
  m.isOnBreak = () => false;
  m.gameServer = { ownsTournamentTableEngine: () => true };
  const engine = fakeEngine();
  m.tableEngines = new Map([[SOURCE, engine]]);
  const windows: boolean[] = [];
  m.recoverTournamentBreak = vi.fn(async () => {
    windows.push(m.tournamentBreakVisitOpen);
  });
  // The gap-balance half of the hook has nothing to do in these cases.
  m.balanceParkedGapSources = vi.fn(async () => {});
  return { m, engine, windows };
}

afterEach(() => vi.clearAllMocks());

describe('a breaking table is moved at its own boundary, not after the sweep', () => {
  it("works a parked break at the sweep's next yield point, inside the visit window", async () => {
    const { m, engine, windows } = manager();
    const state = breakState();
    m.durableTournamentBreaks.set(BREAK, state);
    engine.awaitsTournamentMoveClaim.mockReturnValue(true);

    await m.serveParkedBoundaryBalanceWithinSweep();

    expect(m.recoverTournamentBreak).toHaveBeenCalledTimes(1);
    expect(m.recoverTournamentBreak).toHaveBeenCalledWith(state);
    // The visit finishes once started: the budget cannot stop it half way.
    expect(windows).toEqual([true]);
    expect(m.tournamentBreakVisitOpen).toBe(false);
    expect(m.balanceParkedGapSources).not.toHaveBeenCalled();
  });

  it('also works a begun break whose boundary this manager already claimed', async () => {
    const { m, engine } = manager();
    m.durableTournamentBreaks.set(BREAK, breakState('begun'));
    engine.hasClaimedTournamentMoveBoundary.mockReturnValue(true);
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.recoverTournamentBreak).toHaveBeenCalledTimes(1);
  });

  it('leaves a table that is still playing its hand alone', async () => {
    const { m } = manager();
    m.durableTournamentBreaks.set(BREAK, breakState());
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.recoverTournamentBreak).not.toHaveBeenCalled();
  });

  it('does nothing when no break is open, or when the sweep does not hold the manager', async () => {
    const { m, engine } = manager();
    engine.awaitsTournamentMoveClaim.mockReturnValue(true);
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.recoverTournamentBreak).not.toHaveBeenCalled();

    m.durableTournamentBreaks.set(BREAK, breakState());
    m.isProcessingEliminations = false;
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.recoverTournamentBreak).not.toHaveBeenCalled();
  });

  it('does not work a break that is past its moves', async () => {
    const { m, engine } = manager();
    m.durableTournamentBreaks.set(BREAK, breakState('close_confirmed'));
    engine.hasClaimedTournamentMoveBoundary.mockReturnValue(true);
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.recoverTournamentBreak).not.toHaveBeenCalled();
  });

  it('tries once before the bust stage and once after it in one sweep', async () => {
    const { m, engine } = manager();
    m.durableTournamentBreaks.set(BREAK, breakState());
    engine.awaitsTournamentMoveClaim.mockReturnValue(true);

    await m.serveParkedBoundaryBalanceWithinSweep();
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.recoverTournamentBreak).toHaveBeenCalledTimes(1);

    // The bust stage has recorded the source's bust: the break can begin now.
    m.eliminationSweepCursor.advanceTo(2);
    await m.serveParkedBoundaryBalanceWithinSweep();
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.recoverTournamentBreak).toHaveBeenCalledTimes(2);

    // The next sweep starts its own count.
    m.eliminationSweepStartedAt = 2_000;
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.recoverTournamentBreak).toHaveBeenCalledTimes(3);
  });

  it('waits for the bust stage while a bust is still unrecorded, then works the break', async () => {
    const { m, engine } = manager();
    m.durableTournamentBreaks.set(BREAK, breakState());
    engine.awaitsTournamentMoveClaim.mockReturnValue(true);
    m.bustAwaitingSinceMs = 1_797_950_000_000;

    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.recoverTournamentBreak).not.toHaveBeenCalled();

    m.eliminationSweepCursor.advanceTo(2);
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.recoverTournamentBreak).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the balance stage is visiting breaks', (m: any) => (m.tournamentBreakVisitOpen = true)],
    ['a fresh plan is being prepared', (m: any) => (m.balancePreparationOpen = true)],
    [
      'a seat move outcome is unknown',
      (m: any) => m.pendingTournamentSeatMoveOutcomes.set('x', {}),
    ],
    ['a park request reply is unknown', (m: any) => m.pendingTournamentParkRequests.set('x', {})],
    ['an earlier break is being retired', (m: any) => (m.pendingTableBreakRetirement = {})],
    ['break discovery is incomplete', (m: any) => (m.tournamentBreakDiscoveryComplete = false)],
    ['the event is on its break', (m: any) => (m.isOnBreak = () => true)],
    ['the event has finished', (m: any) => (m.tournamentFinished = true)],
    ['the work budget is spent', (m: any) => (m.eliminationSweepDeadlineAt = 1)],
    ['mutations are not allowed', (m: any) => (m.eliminationMutationAllowed = () => false)],
  ])('stands down while %s', async (_name, arrange) => {
    const { m, engine } = manager();
    m.durableTournamentBreaks.set(BREAK, breakState());
    engine.awaitsTournamentMoveClaim.mockReturnValue(true);
    const visitWasOpen = m.tournamentBreakVisitOpen;
    arrange(m);
    await m.serveParkedBoundaryBalanceWithinSweep();
    expect(m.recoverTournamentBreak).not.toHaveBeenCalled();
    // Another owner's window is never closed from here.
    if (m.tournamentBreakVisitOpen !== visitWasOpen) expect(m.tournamentBreakVisitOpen).toBe(true);
  });

  it('reports a thrown visit, asks for a redrive and closes the window', async () => {
    const { m, engine } = manager();
    m.durableTournamentBreaks.set(BREAK, breakState());
    engine.awaitsTournamentMoveClaim.mockReturnValue(true);
    m.recoverTournamentBreak = vi.fn(async () => {
      throw new Error('door refused');
    });
    await expect(m.serveParkedBoundaryBalanceWithinSweep()).resolves.toBeUndefined();
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      'Tournament.break_recovery_unresolved',
      expect.objectContaining({ breakId: BREAK, withinSweep: true })
    );
    expect(m.requestUrgentEliminationSweepAfter).toHaveBeenCalled();
    expect(m.tournamentBreakVisitOpen).toBe(false);
  });

  it('is reached from the hook every sweep stage already calls', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./TournamentManager.ts', import.meta.url)),
      'utf8'
    );
    const hook = source.slice(
      source.indexOf('protected override async serveParkedBoundaryBalanceWithinSweep()')
    );
    const breakCall = hook.indexOf('await this.serveParkedTournamentBreakWithinSweep();');
    const gapGate = hook.indexOf('this.hasParkedGapBalanceSource()');
    expect(breakCall).toBeGreaterThan(0);
    // The break is worked before the hook can return for want of a gap source.
    expect(breakCall).toBeLessThan(gapGate);
  });
});
