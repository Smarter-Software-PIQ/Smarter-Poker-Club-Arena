import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { sliceMethod } from '../testHelpers/sourceWindow.js';
import {
  forgetTournamentLevel,
  publishTournamentBlinds,
  publishTournamentLevel,
  tournamentBlindsFor,
  tournamentLevelFor,
} from './tournamentLevelRegistry.js';

const tmSource = readFileSync(
  path.join(process.cwd(), 'src/tournament/TournamentManagerBase.ts'),
  'utf8'
);

const h4hRuntime = ts.transpileModule(
  'return {\n' +
    [
      'protected resumeTableEnginesStaggered(',
      'private advanceHandForHandBarrier(',
      'protected stopHandForHandSync(',
    ]
      .map((sig) => sliceMethod(tmSource, sig).replace(/^(protected|private)\s+/, ''))
      .join(',\n') +
    '\n};',
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }
).outputText;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Wave 6B P0 #3 — Hand-for-Hand staggered resume cancellation on bubble burst', () => {
  it('cancels remaining staggered resumeDealingForOneHand timers immediately when bubble bursts and leaves zero tables armed to pause', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 16, 12, 0, 0) });

    const reportError = vi.fn();
    const methods = new Function('TournamentManagerBase', 'reportError', h4hRuntime)(
      { RESUME_STAGGER_STEP_MS: 25, RESUME_STAGGER_MAX_MS: 1_200 },
      reportError
    );

    const makeEngine = (id: string) => {
      const engine = {
        id,
        armPauseOnNextHandStart: false,
        waiting: true,
        oneHandCalls: 0,
        resumeCalls: 0,
        isHandForHandReleaseBlocked: () => false,
        isWaitingForHandForHand: () => engine.waiting,
        resumeDealingForOneHand() {
          engine.oneHandCalls += 1;
          engine.waiting = false;
          engine.armPauseOnNextHandStart = true;
        },
        resumeDealing() {
          engine.resumeCalls += 1;
          engine.waiting = false;
          engine.armPauseOnNextHandStart = false;
        },
      };
      return engine;
    };

    const engines = Array.from({ length: 8 }, (_, i) => makeEngine(`table-${i}`));
    const tableEngines = new Map(engines.map((e) => [e.id, e]));
    const handForHandTableIds = new Set(engines.map((e) => e.id));

    const manager: any = {
      ...methods,
      tournamentId: '11111111-1111-4111-8111-111111111111',
      running: true,
      handForHandActive: true,
      successorDrainRequested: false,
      mysteryActivationBoundaryPending: false,
      handForHandRePauseTimer: null,
      resumeStaggerEpoch: 0,
      tableEngines,
      handForHandTableIds,
      isOnBreak: () => false,
      recordHandForHand: vi.fn(),
      setLifecycleTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearLifecycleTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
    };

    // t=0: All 8 tables finished their H4H hand -> staggered resumeDealingForOneHand starts
    // (table-0 at 0ms, table-1 at 25ms, table-2 at 50ms, table-3..7 at 75..175ms).
    manager.advanceHandForHandBarrier();
    expect(engines[0]!.oneHandCalls).toBe(1);
    expect(engines[0]!.armPauseOnNextHandStart).toBe(true);
    expect(engines.slice(1).every((e) => e.oneHandCalls === 0)).toBe(true);

    // Advance to t=50ms -> tables 1 and 2 also release for one hand.
    await vi.advanceTimersByTimeAsync(50);
    expect(engines[1]!.oneHandCalls).toBe(1);
    expect(engines[2]!.oneHandCalls).toBe(1);
    expect(engines.slice(3).every((e) => e.oneHandCalls === 0)).toBe(true);

    // Bubble bursts at t=50ms!
    manager.handForHandActive = false;
    manager.stopHandForHandSync();
    for (const engine of engines) {
      engine.resumeDealing();
    }

    // Advance well past the 1,200ms stagger ceiling.
    await vi.advanceTimersByTimeAsync(2_000);

    // Tables 3..7 must NEVER receive resumeDealingForOneHand after bubble burst.
    expect(engines.slice(3).map((e) => e.oneHandCalls)).toEqual([0, 0, 0, 0, 0]);
    // Zero tables across the entire MTT remain armed to pause after their next hand.
    expect(engines.every((e) => e.armPauseOnNextHandStart === false)).toBe(true);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('bumps resumeStaggerEpoch in stopHandForHandSync even if handForHandActive is flipped later', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 16, 12, 0, 0) });
    const methods = new Function('TournamentManagerBase', 'reportError', h4hRuntime)(
      { RESUME_STAGGER_STEP_MS: 25, RESUME_STAGGER_MAX_MS: 1_200 },
      vi.fn()
    );
    const engines = Array.from({ length: 4 }, (_, i) => ({
      id: `t-${i}`,
      oneHandCalls: 0,
      isHandForHandReleaseBlocked: () => false,
      isWaitingForHandForHand: () => true,
      resumeDealingForOneHand() {
        this.oneHandCalls += 1;
      },
      resumeDealing: vi.fn(),
    }));
    const manager: any = {
      ...methods,
      tournamentId: '22222222-2222-4222-8222-222222222222',
      running: true,
      handForHandActive: true,
      successorDrainRequested: false,
      mysteryActivationBoundaryPending: false,
      handForHandRePauseTimer: null,
      resumeStaggerEpoch: 0,
      tableEngines: new Map(engines.map((e) => [e.id, e])),
      handForHandTableIds: new Set(engines.map((e) => e.id)),
      isOnBreak: () => false,
      recordHandForHand: vi.fn(),
      setLifecycleTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearLifecycleTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
    };
    manager.advanceHandForHandBarrier();
    const epochAfterBarrier = manager.resumeStaggerEpoch;
    manager.stopHandForHandSync();
    expect(manager.resumeStaggerEpoch).toBeGreaterThan(epochAfterBarrier);

    await vi.advanceTimersByTimeAsync(1_500);
    expect(engines.slice(1).map((e) => e.oneHandCalls)).toEqual([0, 0, 0]);
  });
});

describe('Wave 6B P1 #4 — tournamentLevelRegistry stale blind invalidation', () => {
  const tid = '33333333-3333-4333-8333-333333333333';

  afterEach(() => {
    forgetTournamentLevel(tid);
  });

  it('clears stale cached blinds when publishTournamentLevel is called without valid blinds and updates immediately when valid blinds are supplied', () => {
    publishTournamentLevel(tid, 3, { small_blind: 100, big_blind: 200, ante: 25 });
    expect(tournamentLevelFor(tid)).toBe(3);
    expect(tournamentBlindsFor(tid)).toEqual({ small_blind: 100, big_blind: 200, ante: 25 });

    // Omitting blinds on level change (e.g., fallback without resolved blinds) clears stale entry.
    publishTournamentLevel(tid, 4);
    expect(tournamentLevelFor(tid)).toBe(4);
    expect(tournamentBlindsFor(tid)).toBeNull();

    // Passing authoritative blinds updates immediately.
    publishTournamentLevel(tid, 5, { small_blind: 200, big_blind: 400, ante: 50 });
    expect(tournamentLevelFor(tid)).toBe(5);
    expect(tournamentBlindsFor(tid)).toEqual({ small_blind: 200, big_blind: 400, ante: 50 });

    // Passing invalid blinds (NaN / 0 / null) also clears stale blinds instead of retaining them.
    publishTournamentLevel(tid, 6, { small_blind: Number.NaN, big_blind: 600, ante: 75 });
    expect(tournamentLevelFor(tid)).toBe(6);
    expect(tournamentBlindsFor(tid)).toBeNull();

    publishTournamentBlinds(tid, { small_blind: 300, big_blind: 600, ante: 75 });
    expect(tournamentBlindsFor(tid)).toEqual({ small_blind: 300, big_blind: 600, ante: 75 });
    publishTournamentBlinds(tid, null);
    expect(tournamentBlindsFor(tid)).toBeNull();
  });
});
