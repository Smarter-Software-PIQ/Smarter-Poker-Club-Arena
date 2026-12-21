/**
 * LAW (slow24, PLO lead-24, 2026-12-20): a tournament Phase 13 receipt is never in candidate mode live, and the
 * Phase 13 tournament 4 ms wall clock is reached only by a shadow receipt, so it can never pick an action.
 *
 * Why: horseDecisionWallClockUses.json listed that clock as "deciding" from 2026-12-17 to 2026-12-20. It never was on
 * a live decision (the worker admits every non-cash decision as shadow), but nothing tied the label to the admission,
 * and an offline candidate without evidence mode DID let the clock stop the arbiter that then picked the action, so
 * the same node could act differently under load in a benchmark. Root cause:
 * docs/horse-root-causes.d/the-phase13-tournament-clock-was-listed-as-deciding.md.
 *
 * What it checks: (1) horsePhase13AdmittedMode gives shadow (or off) for every non-cash game mode, every caller mode,
 * a usable authority and every board count, and candidate for the cash control; (2) on a real tournament decision
 * with a clock that jumps 10 ms per read, a shadow receipt stops on the budget and the action is the action with an
 * unhurried clock; (3) a candidate receipt with the same jumping clock is evaluated to completion (the clock is never
 * read: the old code stopped it); (4) the wall-clock inventory lists the clock as measure and names this law.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HorseLogic, type HorseDecideOpts } from './HorseLogic.js';
import { seedFastRandom } from './HorseEval.js';
import { HORSE_PHASE13_VARIANTS, horsePhase13AdmittedMode } from './HorsePhase13Authority.js';
import { jointPolicyFixture } from './multiway/JointRangeFixture.test-support.js';

const opts: HorseDecideOpts = {
  telemetry: false,
  mind: false,
  decisionTimeMs: 0,
  phase10Plo4: 'off',
  phase11Omaha: 'off',
  phase12Remaining: 'off',
};
const authority = { phase: 'phase13', admittedBoardCounts: [1, 2, 3] } as never;

describe('a tournament Phase 13 receipt is never candidate live', () => {
  const nonCash = ['tournament', 'sng', 'spin', 'lightning', 'diamond', undefined, null, ''];
  it('every joint variant, non-cash game mode, caller mode and board count is shadow under a usable authority', () => {
    const notShadow: string[] = [];
    for (const variant of HORSE_PHASE13_VARIANTS)
      for (const gameMode of nonCash)
        for (const callerMode of [undefined, 'shadow', 'candidate'] as const)
          for (const boardCount of [1, 2, 3]) {
            const mode = horsePhase13AdmittedMode({
              callerMode,
              gameMode,
              variant,
              asset: undefined,
              boardCount,
              packVariant: variant,
              verdict: 'usable',
              authority,
            });
            if (mode !== 'shadow')
              notShadow.push(
                `${variant}/${String(gameMode)}/${String(callerMode)}/${boardCount}=${mode}`
              );
          }
    expect(notShadow).toEqual([]);
  });

  it('the caller may only turn it off', () => {
    expect(
      horsePhase13AdmittedMode({
        callerMode: 'off',
        gameMode: 'tournament',
        variant: 'nlh',
        asset: undefined,
        boardCount: 1,
        packVariant: 'nlh',
        verdict: 'usable',
        authority,
      })
    ).toBe('off');
  });

  it('control: a usable cash authority does admit candidate (the check above is not vacuous)', () => {
    expect(
      horsePhase13AdmittedMode({
        callerMode: undefined,
        gameMode: 'cash',
        variant: 'nlh',
        asset: undefined,
        boardCount: 1,
        packVariant: 'nlh',
        verdict: 'usable',
        authority,
      })
    ).toBe('candidate');
  });
});

describe('the Phase 13 tournament clock is reached only by a shadow receipt', () => {
  afterEach(() => vi.restoreAllMocks());

  /** A clock that moves 10 ms on every read: any wall-clock budget it meets is spent at once. */
  const hurried = () => {
    let t = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => (t += 10));
  };
  /** A clock that never moves: the 4 ms budget never runs out, whatever the machine's load (a CI runner under load
   *  stopped the real clock on the 'unhurried' arm once: the very load dependence this law is about). */
  const frozen = () => {
    vi.spyOn(performance, 'now').mockReturnValue(1_000);
  };
  const decide = (mode: 'shadow' | 'candidate' | 'off') => {
    const s = jointPolicyFixture('nlh', 1, 'tournament', 'river');
    seedFastRandom(130999);
    return HorseLogic.decide(s.hero, s.state, 'balanced', {}, { ...opts, phase13Joint: mode });
  };
  const act = (d: ReturnType<typeof decide>) => `${d.action}:${d.amount ?? ''}`;

  it('the fixture reaches the clock: an unhurried shadow receipt is evaluated', () => {
    frozen();
    const d = decide('shadow');
    expect(d.jointPolicy?.fired, d.jointPolicy?.reason).toBe(true);
    expect(d.jointPolicy?.mode).toBe('shadow');
    expect(d.jointPolicy?.utilityOwner).toBe('phase7_evaluated');
  });

  it('a hurried shadow receipt stops on the budget and the action does not move', () => {
    frozen();
    const calm = decide('shadow');
    vi.restoreAllMocks();
    hurried();
    const rushed = decide('shadow');
    expect(rushed.jointPolicy?.utilityOwner).toBe('phase7_unavailable');
    expect(rushed.jointPolicy?.utilityUnavailableReason).toBe('operation_budget');
    expect(act(rushed)).toBe(act(calm));
    expect(rushed.jointPolicy?.applied).toBe(false);
  });

  it('a candidate receipt never reads the clock: evaluated to completion however hurried', () => {
    frozen();
    const calm = decide('candidate');
    vi.restoreAllMocks();
    hurried();
    const rushed = decide('candidate');
    expect(rushed.jointPolicy?.mode).toBe('candidate');
    expect(rushed.jointPolicy?.utilityUnavailableReason).toBeUndefined();
    expect(rushed.jointPolicy?.utilityOwner).toBe(calm.jointPolicy?.utilityOwner);
    expect(act(rushed)).toBe(act(calm));
  });
});

describe('the wall-clock inventory says what the clock is', () => {
  const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const uses = (
    JSON.parse(
      readFileSync(join(serverRoot, 'src/engine/horseDecisionWallClockUses.json'), 'utf8')
    ) as { uses: { file: string; line: string; use: string; reason: string }[] }
  ).uses.filter((u) => u.file === 'src/engine/HorseLogic.ts');
  for (const line of [
    ': () => performance.now() - utilityStarted < 4;',
    'const utilityStarted = performance.now();',
  ])
    it(`"${line}" is measure, never deciding`, () => {
      const u = uses.find((x) => x.line === line);
      expect(u?.use).toBe('measure');
    });
  it('the budget entry names this law', () => {
    const u = uses.find((x) => x.line === ': () => performance.now() - utilityStarted < 4;');
    expect(u?.reason).toContain('aTournamentPhase13ClockNeverDecides');
  });
  it('the source still guards the clock with the receipt mode (a refactor that drops the guard fails here)', () => {
    const src = readFileSync(join(serverRoot, 'src/engine/HorseLogic.ts'), 'utf8');
    const at = src.indexOf(': () => performance.now() - utilityStarted < 4;');
    expect(at).toBeGreaterThan(0);
    const guard = src.lastIndexOf('input.withinBudget =', at);
    expect(src.slice(guard, at)).toContain("jointPolicy.receipt.mode !== 'shadow'");
  });
});
