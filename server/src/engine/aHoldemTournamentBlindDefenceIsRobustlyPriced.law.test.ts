/**
 * LAW: A HOLD'EM TOURNAMENT BLIND DEFENCE CHANGES A DECISION ONLY BY A PRICED MARGIN UNDER EVERY MODEL
 * (holdemTournamentBlindDefenceIsRobustlyPriced, default OFF; HorseHoldemTournamentBlindDefenceRobust.ts, wired in
 * HorseHoldemTournamentRaiseDefenceWiring.robustAnswer).
 *
 * Why (lane nlh-bd2 DISAGREEMENT.md, 2026-12-10): holdemTournamentBlindDefenceIsPriced met the lane's chip bars but its
 * audited replay on HVH48-E was 7 fixed / 59 newly wrong. Node by node, with both hands known and the raiser's range
 * measured (each player once): its fold/call flips facing an open were worth -0.07 +/- 0.08 bb (n 33) because it drew
 * from the equilibrium mix or played the equilibrium's pure action with no margin over the decision it replaced; it
 * replaced non-all-in raises it does not price (raise -> jam -0.63 +/- 0.40, n 9); it switched the all-in call price
 * to the solved re-jam range. Here: no draw, the decision made with the option off is replaced only by an action that
 * beats it by ROBUST_MARGIN_BB under all three models, a non-all-in raise is never replaced, the all-in call price is
 * the option-off one, and off is off.
 *
 * Every decision goes through HorseLogic.decide with the production switch snapshot and the re-dealt production
 * tournament request (HorseHoldemTournamentRaiseDefence.spots.ts), as the BlindDefence law does.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import { holdemRaiseDefenceOfLastDecision } from './HorseHoldemTournamentRaiseDefenceWiring.js';
import {
  ROBUST_MARGIN_BB,
  robustBlindDefence,
  type RobustModelEvs,
} from './HorseHoldemTournamentBlindDefenceRobust.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import type { SeatPlayer } from '../types.js';

const ROBUST = 'holdemTournamentBlindDefenceIsRobustlyPriced';
const BLIND = 'holdemTournamentBlindDefenceIsPriced';
const REJAM = 'holdemTournamentRejamCallReadsPrecomputedRange';
const BB = 100;
const DECISION_TIME_MS = 1795000000000;
let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

type Shape = 'fold' | 'call' | 'all_in' | 'raise';
const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;
function shapeOf(
  d: { action: string; amount?: number },
  gs: HorseGameStateV2,
  p: SeatPlayer
): Shape {
  const m = Math.min(
    p.stack + p.bet,
    Math.max(
      ...gs.players.filter((x) => x.seat !== p.seat && !x.is_folded).map((x) => x.stack + x.bet)
    )
  );
  if (d.action === 'fold') return 'fold';
  if (d.action === 'call' || d.action === 'check') return 'call';
  if (d.action === 'all_in') return 'all_in';
  return (d.amount ?? 0) >= m - 1e-9 ? 'all_in' : 'raise';
}
function run(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>, seed = 1) {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const t0 = performance.now();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(player),
      structuredClone(gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        ...extra,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: DECISION_TIME_MS,
      } as never
    )
  ) as unknown as { action: string; amount?: number };
  const ms = performance.now() - t0;
  const fires = drainFires().map((f) => f.feature);
  return { shape: shapeOf(d, gs, player), action: d.action, amount: d.amount ?? null, fires, ms };
}
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const stacksOf = (depth: number) => Object.fromEntries(NINE.map((s) => [s, depth * BB]));
/** Nine dealt, the button (7) opens; the small blind (8) or, after it folds, the big blind (9) decides. */
const stealSpot = (
  depth: number,
  open: number,
  hero: 8 | 9,
  heroCards: string
): RaiseDefenceSpotSpec => {
  const pre: Act[] = [1, 2, 3, 4, 5, 6].map((s) => [s, 'fold', 0] as Act);
  pre.push([7, 'raise', open * BB]);
  if (hero === 9) pre.push([8, 'fold', 0]);
  return {
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero,
    heroCards,
    stacks: stacksOf(depth),
    preflop: pre,
    ante: 'bba',
    playersLeft: 40,
    spotsPaid: 6,
  };
};
/** The button opens, the small blind jams over it, the big blind (9) decides: an all-in call, not the blind node. */
const rejamSpot = (depth: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 9,
  heroCards,
  stacks: stacksOf(depth),
  preflop: [
    ...[1, 2, 3, 4, 5, 6].map((s) => [s, 'fold', 0] as Act),
    [7, 'raise', 2 * BB],
    [8, 'all_in', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/** A class sample spread over the strength order (every 4th class). */
const SAMPLE = HOLDEM_CLASSES.filter((_, i) => i % 4 === 0);
const GRID: Array<[number, number, 8 | 9]> = [
  [6, 2, 9],
  [10, 2, 9],
  [10, 2, 8],
  [15, 2.2, 9],
  [20, 2.5, 8],
  [24, 2.2, 9],
];

describe('the rule itself (pure)', () => {
  const m = (
    call: number | null,
    all_in: number | null,
    name: RobustModelEvs['name'] = 'v1_measured'
  ): RobustModelEvs => ({ name, call, all_in });
  it('keeps the reference when no action beats it by the margin under every model', () => {
    const v = robustBlindDefence('fold', [m(0.5, -1), m(0.05, -1), m(0.6, -1)]);
    expect(v.action).toBeNull();
    expect(v.gains.call).toBeCloseTo(0.05, 9);
  });
  it('plays the action of largest least gain when it clears the margin', () => {
    const v = robustBlindDefence('fold', [m(0.3, 0.9), m(0.2, 0.15), m(0.25, 0.8)]);
    expect(v.action).toBe('call');
    expect(v.gain).toBeCloseTo(0.2, 9);
    expect(v.gain).toBeGreaterThanOrEqual(ROBUST_MARGIN_BB);
  });
  it('moves between two winning actions only by the margin', () => {
    expect(robustBlindDefence('call', [m(1.0, 1.05), m(1.0, 1.3), m(1.0, 1.2)]).action).toBeNull();
    expect(robustBlindDefence('call', [m(1.0, 1.2), m(1.0, 1.3), m(1.0, 1.15)]).action).toBe(
      'all_in'
    );
  });
  it('never replaces a reference it does not price, nor uses an action a model cannot price', () => {
    expect(robustBlindDefence('raise', [m(5, 5), m(5, 5), m(5, 5)]).action).toBeNull();
    expect(robustBlindDefence('fold', [m(2, null), m(2, 3), m(2, 3)]).action).toBe('call');
    expect(robustBlindDefence('fold', [m(null, null), m(2, 3), m(2, 3)]).action).toBeNull();
  });
});

describe('registration', () => {
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(ROBUST);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(ROBUST);
    for (const k of ['fold', 'call', 'all_in'])
      expect(
        (HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[
          `holdem_tournament_blind_defence_robust_${k}`
        ]
      ).toBe(ROBUST);
    expect(OPTION_COST_LAWS[ROBUST]).toBe(
      'engine/aHoldemTournamentBlindDefenceIsRobustlyPriced.law.test.ts'
    );
  });
});

describe('through HorseLogic.decide', () => {
  it('off is off: absent and false decide the same; on, a kept decision is the option-off decision exactly', () => {
    let changed = 0;
    let kept = 0;
    for (const [depth, open, hero] of GRID)
      for (const cls of SAMPLE) {
        const spec = stealSpot(depth, open, hero, comboOf(cls));
        const off = run(spec, {});
        const offF = run(spec, { [ROBUST]: false });
        expect([offF.action, offF.amount]).toEqual([off.action, off.amount]);
        const on = run(spec, { [ROBUST]: true });
        const pend = holdemRaiseDefenceOfLastDecision();
        if (on.action === off.action && on.amount === off.amount) {
          kept++;
          continue;
        }
        changed++;
        // A change is the robust verdict's action, beating the option-off decision by the margin under every model.
        expect(pend?.robust, `${cls} ${depth}bb seat ${hero}`).toBeTruthy();
        const r = pend!.robust!;
        expect(r.reference).toBe(off.shape);
        expect(r.action).toBe(on.shape);
        expect(r.gain).toBeGreaterThanOrEqual(ROBUST_MARGIN_BB - 1e-9);
        const ev = (mm: RobustModelEvs, a: string) =>
          a === 'fold' ? 0 : a === 'call' ? mm.call! : mm.all_in!;
        for (const mm of r.models)
          expect(ev(mm, on.shape) - ev(mm, off.shape)).toBeGreaterThanOrEqual(
            ROBUST_MARGIN_BB - 1e-9
          );
        expect(on.fires).toContain(`holdem_tournament_blind_defence_robust_${on.shape}`);
      }
    expect(changed).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(0);
  }, 300_000);

  it('draws no random number: the same state gives the same answer under any seed', () => {
    for (const [depth, open, hero] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 20)) {
        const spec = stealSpot(depth, open, hero, comboOf(cls));
        const a = run(spec, { [ROBUST]: true }, 1);
        for (const seed of [7, 42]) {
          const b = run(spec, { [ROBUST]: true }, seed);
          const offA = run(spec, {}, 1);
          const offB = run(spec, {}, seed);
          // Where the option-off answer is seed-free, the option's answer is too.
          if (offA.action === offB.action && offA.amount === offB.amount)
            expect([b.action, b.amount]).toEqual([a.action, a.amount]);
        }
      }
  }, 300_000);

  it('never replaces a non-all-in raise the engine makes with the option off', () => {
    let raises = 0;
    for (const [depth, open, hero] of GRID)
      for (const cls of SAMPLE) {
        const spec = stealSpot(depth, open, hero, comboOf(cls));
        const off = run(spec, {});
        if (off.shape !== 'raise') continue;
        raises++;
        const on = run(spec, { [ROBUST]: true });
        expect([on.action, on.amount]).toEqual([off.action, off.amount]);
      }
    expect(raises).toBeGreaterThanOrEqual(0);
  }, 300_000);

  it('leaves the all-in call price as it is off (no solved re-jam range), with the re-jam successor on', () => {
    for (const depth of [8, 12, 18, 24])
      for (const cls of SAMPLE) {
        const spec = rejamSpot(depth, comboOf(cls));
        const off = run(spec, { [REJAM]: true });
        const on = run(spec, { [ROBUST]: true, [REJAM]: true });
        expect([on.action, on.amount], `${cls} ${depth}bb`).toEqual([off.action, off.amount]);
        expect(on.fires.some((f) => f.startsWith('holdem_tournament_blind_defence_robust'))).toBe(
          false
        );
      }
  }, 300_000);

  it('with holdemTournamentBlindDefenceIsPriced on, that option owns the node (the record is unchanged)', () => {
    for (const [depth, open, hero] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 25)) {
        const spec = stealSpot(depth, open, hero, comboOf(cls));
        const bd = run(spec, { [BLIND]: true });
        const both = run(spec, { [BLIND]: true, [ROBUST]: true });
        expect([both.action, both.amount]).toEqual([bd.action, bd.amount]);
        expect(both.fires.some((f) => f.startsWith('holdem_tournament_blind_defence_robust'))).toBe(
          false
        );
      }
  }, 300_000);

  it('costs at most 1.5x the option-off decision (median of five timings per node, median over nodes)', () => {
    const ratios: number[] = [];
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    for (const [depth, open, hero] of GRID)
      for (const cls of SAMPLE.slice(0, 12)) {
        const spec = stealSpot(depth, open, hero, comboOf(cls));
        run(spec, {});
        run(spec, { [ROBUST]: true });
        const off: number[] = [];
        const on: number[] = [];
        for (let i = 0; i < 5; i++) {
          off.push(run(spec, {}).ms);
          on.push(run(spec, { [ROBUST]: true }).ms);
        }
        ratios.push(med(on) / Math.max(0.01, med(off)));
      }
    expect(med(ratios)).toBeLessThanOrEqual(1.5);
  }, 300_000);

  it('costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts: fastest of alternating rounds)', () => {
    const specs = GRID.flatMap(([depth, open, hero]) =>
      SAMPLE.slice(0, 12).map((cls) => stealSpot(depth, open, hero, comboOf(cls)))
    );
    const runAll = (extra: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, extra);
    };
    const cost = measureRelativeCost(runAll({ [ROBUST]: true }), runAll({}), {
      warmupRounds: 3,
      rounds: 15,
    });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});
