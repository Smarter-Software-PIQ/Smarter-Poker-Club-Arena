/**
 * LAW: A STUCK INTENDED WAIT ALERTS; AN HONEST ONE DOES NOT (2026-12-17).
 *
 * The hand-gap watch ("Unintended Delay Between Hands", incident 7c5dcaa6)
 * skips hand-for-hand and the Mystery Bounty activation hold on purpose, so a
 * freeze inside either was never reported. These cases run the production
 * manager methods (compiled from TournamentManagerBase.ts) with the real
 * IntendedWaitWatch and the real alert builder, on a fake clock, against
 * tables whose park clock is the production engine accessor (compiled from
 * ServerTableEngineBase.ts). The bounds are the measured ones in
 * intendedWaitWatch.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INTENDED_WAIT_ALERT_NAME,
  INTENDED_WAIT_CHECK_MS,
  INTENDED_WAIT_MAX_MS,
  IntendedWaitWatch,
  UNCAUSED_WAIT_MAX_MS,
  intendedWaitAlert,
} from './intendedWaitWatch.js';
import { sliceMethod } from '../testHelpers/sourceWindow.js';

const SRC = process.cwd();
const managerSrc = readFileSync(join(SRC, 'src/tournament/TournamentManagerBase.ts'), 'utf8');
const engineSrc = readFileSync(join(SRC, 'src/engine/ServerTableEngineBase.ts'), 'utf8');
const dealingSrc = readFileSync(join(SRC, 'src/engine/ServerTableEngineDealing.ts'), 'utf8');

function methodsOf(source: string, className: string) {
  const ast = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  const cls = ast.statements.find(
    (n): n is ts.ClassDeclaration => ts.isClassDeclaration(n) && n.name?.text === className
  );
  if (!cls) throw new Error(`${className} missing`);
  return (name: string) => {
    const found = cls.members.find(
      (n): n is ts.MethodDeclaration => ts.isMethodDeclaration(n) && n.name.getText(ast) === name
    );
    if (!found) throw new Error(`production method ${name} missing`);
    return found.getText(ast);
  };
}
const managerMethod = methodsOf(managerSrc, 'TournamentManagerBase');
const engineMethod = methodsOf(engineSrc, 'ServerTableEngineBase');

const compile = (body: string) =>
  ts.transpileModule(body, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;

/** The production park clock and felt naming, on a table we drive by hand. */
const ParkClockCls = new Function(
  compile(`class ParkClock {
  handForHandResolve = null;
  handForHandPaused = false;
  parkedBetweenHandsSinceMs = 0;
  tournamentHoldPresentation = null;
  maintenancePaused = false; finalTableDealPaused = false; weeklyPayoutPauseOwners = new Set();
  dealingHaltLock = false; operatorFloorPaused = false; dealHoldUntilMs = 0;
  tableFSM = { state: 'running' }; terminalCloseoutPaused = false;
  tournamentMovePauseOwners = new Set();
  notifyPauseOwnersSnapshot() {}
  ${engineMethod('msParkedBetweenHands')}
  ${engineMethod('endParkedBetweenHands')}
  ${engineMethod('setTournamentHoldPresentation')}
  ${engineMethod('describePauseOwners')}
}
return ParkClock;`)
)() as new () => {
  handForHandResolve: (() => void) | null;
  handForHandPaused: boolean;
  parkedBetweenHandsSinceMs: number;
  msParkedBetweenHands(): number | null;
  endParkedBetweenHands(): void;
  setTournamentHoldPresentation(hold: 'mystery_bounty_hold' | null): void;
  describePauseOwners(): string[];
};

/** The pinned fake clock; assigned in beforeEach once the time is set. */
let fakeNow: () => number = () => {
  throw new Error('fake clock not pinned');
};

/** A table: plays a hand, parks at the gate (awaitPauseGate), is released (releasePauseGate). */
function table(id: string) {
  const e = new ParkClockCls();
  /** awaitPauseGate's two lines: the resolver, and the stamp only when unset. */
  const park = () => {
    e.handForHandResolve = () => undefined;
    // The engine reads Date.now(); here the same pinned fake clock, set in beforeEach.
    if (e.parkedBetweenHandsSinceMs === 0) e.parkedBetweenHandsSinceMs = fakeNow();
  };
  return Object.assign(e, {
    id,
    pauseAfterHand: vi.fn(() => {
      e.handForHandPaused = true;
    }),
    resumeDealing: vi.fn(() => {
      e.handForHandPaused = false;
      // releasePauseGate's two lines for the clock and the parked loop.
      e.parkedBetweenHandsSinceMs = 0;
      e.handForHandResolve = null;
    }),
    isHandForHandReleaseBlocked: vi.fn(() => false),
    park,
    /** The pause safety timeout walks the loop out and back without dealing. */
    safetyWalk() {
      e.handForHandResolve = null;
      park();
    },
    /** The released hand starts (startExactController). */
    startHand() {
      e.handForHandResolve = null;
      e.endParkedBetweenHands();
    },
  });
}

const ManagerCls = new Function(
  'IntendedWaitWatch',
  'INTENDED_WAIT_ALERT_NAME',
  'INTENDED_WAIT_CHECK_MS',
  'intendedWaitAlert',
  'raiseEngineAlert',
  'resolveEngineAlert',
  'isMaintenanceFrozen',
  'reportError',
  'supabase',
  compile(`class Manager {
  handForHandRecorded = false;
  handForHandHoldWanted = false;
  owedHoldRecordChain = Promise.resolve();
  intendedWaitWatch = new IntendedWaitWatch();
  intendedWaitTimer = null;
  ${managerMethod('recordHandForHand')}
  ${managerMethod('syncOwedHoldRecord')}
  ${managerMethod('syncIntendedWaitWatch')}
  ${managerMethod('intendedWaitKind')}
  ${managerMethod('observeIntendedWait')}
  ${managerMethod('holdMysteryActivationBoundary')}
  ${managerMethod('releaseMysteryActivationBoundary')}
}
return Manager;`)
);

function manager(tableCount: number) {
  const raised: Array<Record<string, any>> = [];
  const resolved: Array<[string, string, string]> = [];
  const intervals = new Set<ReturnType<typeof setInterval>>();
  const Cls = ManagerCls(
    IntendedWaitWatch,
    INTENDED_WAIT_ALERT_NAME,
    INTENDED_WAIT_CHECK_MS,
    intendedWaitAlert,
    vi.fn(async (a: Record<string, any>) => void raised.push(a)),
    vi.fn(async (n: string, c: string, s: string) => void resolved.push([n, c, s])),
    () => frozen.value,
    vi.fn(),
    { rpc: vi.fn(async () => ({ error: null })) }
  );
  const frozen = { value: false };
  const tables = Array.from({ length: tableCount }, (_, i) => table(`table-${i}-aaaaaaaa`));
  const m = Object.assign(new Cls(), {
    running: true,
    tournamentId: '9a651506-0000-4000-8000-000000000000',
    tournamentCache: { name: 'Union Mystery Bounty' },
    mysteryActivationBoundaryPending: false,
    mysteryActivationBoundaryEngines: new Set(),
    tableEngines: new Map(tables.map((t) => [t.id, t])),
    handForHandTableIds: new Set<string>(),
    onBreak: false,
    isOnBreak() {
      return this.onBreak;
    },
    stageEndPause: null,
    addOnDrainPending: false,
    addOnBreakActive: false,
    addOnBreakOwnsPause: false,
    handForHandActive: false,
    satelliteQualifierBoundaryPending: false,
    successorDrainRequested: false,
    bountyOnlyFinalTwoOwnsPause: () => false,
    advanceHandForHandBarrier: vi.fn(),
    setLifecycleInterval: (cb: () => void, ms: number) => {
      const t = setInterval(cb, ms);
      intervals.add(t);
      return t;
    },
    clearLifecycleInterval: (t: ReturnType<typeof setInterval>) => {
      clearInterval(t);
      intervals.delete(t);
    },
  });
  return { m, tables, raised, resolved, intervals, frozen };
}

const SECOND = 1000;

describe('a stuck intended wait alerts; an honest one does not', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T04:09:54Z'));
    fakeNow = () => Date.now();
  });
  afterEach(() => vi.useRealTimers());

  it('the Dec 17 mystery hold (seven tables wait 11 to 45 s for one slow hand) never alerts', () => {
    const { m, tables, raised } = manager(8);
    const slow = tables[0];
    m.holdMysteryActivationBoundary();
    tables.slice(1).forEach((t) => t.park());
    vi.advanceTimersByTime(45 * SECOND);
    slow.park(); // the slow table's 61 s hand ends; the sweep opens the chests
    vi.advanceTimersByTime(2 * SECOND);
    m.releaseMysteryActivationBoundary(); // MYSTERY BOUNTY OPEN
    for (const t of tables) t.resumeDealing();
    vi.advanceTimersByTime(10 * 60 * SECOND);
    expect(raised).toEqual([]);
  });

  it('a mystery hold stuck behind a hand that never ends alerts once after the bound, naming the tournament, the hold and the tables', () => {
    const { m, tables, raised, resolved } = manager(8);
    const slow = tables[3];
    m.holdMysteryActivationBoundary();
    tables.filter((t) => t !== slow).forEach((t) => t.park());
    vi.advanceTimersByTime(INTENDED_WAIT_MAX_MS - 2 * INTENDED_WAIT_CHECK_MS);
    expect(raised, 'alerted before the measured bound').toEqual([]);
    vi.advanceTimersByTime(3 * INTENDED_WAIT_CHECK_MS);
    expect(raised).toHaveLength(1);
    const alert = raised[0];
    expect(alert.alertname).toBe('ClubArenaIntendedWaitOverran');
    expect(alert.severity).toBe('critical');
    expect(alert.component).toBe(`intended-wait:${m.tournamentId}`);
    expect(alert.labels).toMatchObject({
      tournament_id: m.tournamentId,
      tournament_name: 'Union Mystery Bounty',
      wait_kind: 'mystery_bounty_hold',
      reason: 'over_bound',
      holding_tables: slow.id,
    });
    expect(alert.labels.parked_tables.split(',')).toHaveLength(7);
    expect(alert.summary).toContain('Union Mystery Bounty (9a651506)');
    expect(alert.summary).toContain('Mystery Bounty chests-opening hold');
    // Fire once, not every five seconds.
    vi.advanceTimersByTime(5 * 60 * SECOND);
    expect(raised).toHaveLength(1);
    // The hold ends: the alert closes itself.
    slow.park();
    m.releaseMysteryActivationBoundary();
    expect(resolved).toEqual([
      [INTENDED_WAIT_ALERT_NAME, `intended-wait:${m.tournamentId}`, 'The intended wait ended'],
    ]);
  });

  it('a hold that keeps every table parked with nothing left to wait for alerts after 30 s, not before', () => {
    const { m, tables, raised } = manager(3);
    m.holdMysteryActivationBoundary();
    tables.forEach((t) => t.park()); // the release is lost
    vi.advanceTimersByTime(UNCAUSED_WAIT_MAX_MS - INTENDED_WAIT_CHECK_MS);
    expect(raised).toEqual([]);
    vi.advanceTimersByTime(2 * INTENDED_WAIT_CHECK_MS);
    expect(raised).toHaveLength(1);
    expect(raised[0].labels).toMatchObject({ reason: 'no_table_in_hand', holding_tables: '' });
  });

  it('hand-for-hand cycles at the measured waits (6 s typical, 145 s longest) for an hour never alert', () => {
    const { m, tables, raised } = manager(3);
    for (const t of tables) m.handForHandTableIds.add(t.id);
    m.recordHandForHand(true);
    const waits = [6, 34, 47, 86, 145, 6, 6, 12];
    for (let cycle = 0; cycle < 40; cycle++) {
      const wait = waits[cycle % waits.length] * SECOND;
      tables[0].park();
      tables[1].park();
      vi.advanceTimersByTime(wait);
      // The 120 s pause safety timeout walks a long-parked table back to the gate.
      if (wait > 120 * SECOND) tables[0].safetyWalk();
      tables[2].park();
      for (const t of tables) {
        t.resumeDealing();
        t.startHand();
      }
      vi.advanceTimersByTime(30 * SECOND); // the next hand
    }
    expect(raised).toEqual([]);
  });

  it('a hand-for-hand park is not restarted by the 120 s safety walk: a stuck barrier still alerts', () => {
    const { m, tables, raised } = manager(2);
    for (const t of tables) m.handForHandTableIds.add(t.id);
    m.recordHandForHand(true);
    tables[0].park();
    vi.advanceTimersByTime(120 * SECOND);
    tables[0].safetyWalk();
    vi.advanceTimersByTime(INTENDED_WAIT_MAX_MS - 120 * SECOND + 2 * INTENDED_WAIT_CHECK_MS);
    expect(raised).toHaveLength(1);
    expect(raised[0].labels).toMatchObject({
      wait_kind: 'hand_for_hand',
      reason: 'over_bound',
      parked_tables: tables[0].id,
      holding_tables: tables[1].id,
    });
  });

  it('a break, a maintenance freeze or a seat move holding the tables is not this wait; the clock restarts after it', () => {
    const { m, tables, raised, frozen } = manager(2);
    for (const t of tables) m.handForHandTableIds.add(t.id);
    m.recordHandForHand(true);
    tables.forEach((t) => t.park());
    m.onBreak = true; // the :55 break overlaps the bubble
    vi.advanceTimersByTime(5 * 60 * SECOND);
    expect(raised).toEqual([]);
    m.onBreak = false;
    frozen.value = true; // the maintenance window follows
    vi.advanceTimersByTime(60 * SECOND);
    frozen.value = false;
    tables[1].isHandForHandReleaseBlocked.mockReturnValue(true); // a seat move claims a table
    vi.advanceTimersByTime(60 * SECOND);
    tables[1].isHandForHandReleaseBlocked.mockReturnValue(false);
    vi.advanceTimersByTime(UNCAUSED_WAIT_MAX_MS - INTENDED_WAIT_CHECK_MS);
    expect(raised, 'time under another owner was counted').toEqual([]);
    vi.advanceTimersByTime(2 * INTENDED_WAIT_CHECK_MS);
    expect(raised).toHaveLength(1);
  });

  it('the watch runs only while a hold is armed, so a manager with none keeps no interval', () => {
    const { m, intervals } = manager(2);
    expect(intervals.size).toBe(0);
    m.holdMysteryActivationBoundary();
    expect(intervals.size).toBe(1);
    m.recordHandForHand(true);
    expect(intervals.size).toBe(1);
    m.releaseMysteryActivationBoundary();
    expect(intervals.size).toBe(1); // hand-for-hand still owns the tables
    m.recordHandForHand(false);
    expect(intervals.size).toBe(0);
    m.holdMysteryActivationBoundary();
    m.running = false;
    m.recordHandForHand(false); // a stopping manager closes its interval
    expect(intervals.size).toBe(0);
  });

  it('the felt names the mystery hold while it owns a parked table, and stops naming it at release', () => {
    const { m, tables } = manager(2);
    m.holdMysteryActivationBoundary();
    tables[0].park();
    expect(tables[0].describePauseOwners()).toContain('mystery_bounty_hold');
    m.releaseMysteryActivationBoundary();
    expect(tables[0].describePauseOwners()).not.toContain('mystery_bounty_hold');
  });

  it('the bounds stay above every honest wait measured on 2026-12-17', () => {
    // Longest honest hold wait outside a break (7 days): 145 s. Longest human
    // tournament hand (3 days): 157 s. Two minutes would have paged on both.
    expect(INTENDED_WAIT_MAX_MS).toBeGreaterThan(157_000);
    expect(INTENDED_WAIT_MAX_MS).toBeLessThanOrEqual(180_000);
    expect(UNCAUSED_WAIT_MAX_MS).toBeLessThan(INTENDED_WAIT_MAX_MS);
    expect(INTENDED_WAIT_ALERT_NAME).toBe('ClubArenaIntendedWaitOverran');
  });

  it('the engine stamps the park once, keeps it through the safety walk, and ends it at release or a dealt hand', () => {
    const gate = sliceMethod(engineSrc, 'protected async awaitPauseGate');
    expect(gate).toContain(
      'if (this.parkedBetweenHandsSinceMs === 0) this.parkedBetweenHandsSinceMs = Date.now();'
    );
    const release = sliceMethod(engineSrc, 'private releasePauseGate');
    expect(release).toContain('this.parkedBetweenHandsSinceMs = 0;');
    const start = sliceMethod(dealingSrc, 'const startExactController = () => {');
    expect(start).toContain('this.endParkedBetweenHands();');
  });
});
