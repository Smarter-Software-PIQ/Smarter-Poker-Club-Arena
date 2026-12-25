/**
 * LAW: THE BLIND DEFENCE'S JAM IS PRICED ON THE OPENER'S MEASURED FOLD, AND REPLACES A CALL ONLY BY A MARGIN
 * (holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds, default OFF; HorseHoldemTournamentBlindDefenceMeasuredJam.ts,
 * HorseHoldemTournamentOpenerFoldToJam.data.ts, wired in HorseHoldemTournamentRaiseDefenceWiring.robustAnswer).
 *
 * Why (lane bd3, 2026-12-11): holdemTournamentBlindDefenceIsRobustlyPriced is watch-only; the audited sets fault folds
 * it turns into calls where the all in was priced higher. Its measured model reads the opener's fold to a jam by price
 * alone, pooled per event. Measured with each player counted once (16,516 events, 1,010 openers, 2026-11-20 to
 * 12-09): the fold is steep in price AND in the opener's position (price 0.36-0.38: four or more behind 18%, the button
 * 62%). Here: the predecessor's rule is unchanged; where it turns a fold into a call, the all in is priced once more
 * on that measured fold and replaces the call only where it is 0.10bb above the call on that price and 0.10bb above
 * folding under every model. Off is off; everywhere else the answer is the predecessor's.
 *
 * Every decision goes through HorseLogic.decide with the production switch snapshot and the re-dealt production
 * tournament request (HorseHoldemTournamentRaiseDefence.spots.ts), as the predecessor's law does.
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
  type RobustModelEvs,
} from './HorseHoldemTournamentBlindDefenceRobust.js';
import {
  measuredFoldRaiserModel,
  measuredJamStep,
  measuredOpenerFoldToJam,
  openerFoldGroup,
  openerPriceFacingJam,
} from './HorseHoldemTournamentBlindDefenceMeasuredJam.js';
import {
  HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM,
  HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM_ALL,
  HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM_PRICE_EDGES,
} from './HorseHoldemTournamentOpenerFoldToJam.data.js';
import { foldToShoveAt, raiserModel } from './HorseHoldemTournamentRaiseDefence.js';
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
const JAM = 'holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds';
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
/** Nine dealt, seat `opener` (1 = first to act ... 7 = the button) opens; the small blind (8) or big blind (9) decides. */
const openSpot = (
  depth: number,
  open: number,
  opener: number,
  hero: 8 | 9,
  heroCards: string
): RaiseDefenceSpotSpec => {
  const pre: Act[] = [];
  for (let s = 1; s <= 7; s++) pre.push(s === opener ? [s, 'raise', open * BB] : [s, 'fold', 0]);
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

const GRID2: Array<[number, number, number, 8 | 9]> = [
  [8, 2, 7, 9],
  [10, 2, 7, 9],
  [12, 2, 7, 9],
  [14, 2.2, 7, 9],
  [12, 2, 6, 9],
  [12, 2, 3, 9],
  [10, 2, 7, 8],
  [14, 2.2, 5, 8],
  [18, 2.2, 7, 9],
];

describe('the measured fold table', () => {
  it('has four position rows over the same price buckets, each cell a share or refused', () => {
    const n = HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM_PRICE_EDGES.length + 1;
    expect(Object.keys(HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM).sort()).toEqual(['1', '2', '3', '4+']);
    expect(HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM_ALL.length).toBe(n);
    for (const row of Object.values(HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM)) {
      expect(row.length).toBe(n);
      for (const c of row) {
        if (c.p !== null) {
          expect(c.p).toBeGreaterThanOrEqual(0);
          expect(c.p).toBeLessThanOrEqual(1);
        }
        // A cell measured on its own has the players the fit requires.
        if (c.own) expect(c.players).toBeGreaterThanOrEqual(10);
      }
    }
  });
  it('reads the position row and the price: null for an unknown position, a share within [0, 1] otherwise', () => {
    expect(openerFoldGroup(1)).toBe('1');
    expect(openerFoldGroup(4)).toBe('4+');
    expect(openerFoldGroup(8)).toBe('4+');
    expect(openerFoldGroup(0)).toBeNull();
    expect(measuredOpenerFoldToJam(null, 0.37)).toBeNull();
    expect(measuredOpenerFoldToJam(2, Number.NaN)).toBeNull();
    for (const b of [1, 2, 3, 6])
      for (let x = 0.2; x <= 0.5; x += 0.005) {
        const f = measuredOpenerFoldToJam(b, x);
        expect(f).not.toBeNull();
        expect(f!.p).toBeGreaterThanOrEqual(0);
        expect(f!.p).toBeLessThanOrEqual(1);
      }
  });
  it('is the measurement: a worse price for the opener and a later position fold more (the measured shape)', () => {
    // price: every row folds more at 0.43 than at 0.33
    for (const b of [1, 2, 3, 6])
      expect(measuredOpenerFoldToJam(b, 0.43)!.p).toBeGreaterThan(
        measuredOpenerFoldToJam(b, 0.33)!.p + 0.3
      );
    // position: at 0.37 the button folds more than an opener with four or more behind
    expect(measuredOpenerFoldToJam(2, 0.37)!.p).toBeGreaterThan(
      measuredOpenerFoldToJam(6, 0.37)!.p + 0.2
    );
  });
  it('prices the opener exactly as the v1 price does (the flat cells give the measured share at any price)', () => {
    const base = raiserModel({ role: 'open', depthBB: 15, dealt: 9, raiserBehind: 2 });
    const m = measuredFoldRaiserModel(base, 0.4321);
    for (const x of [0.2, 0.31, 0.36, 0.41, 0.6])
      expect(foldToShoveAt(m, x)).toBeCloseTo(0.4321, 12);
    expect(m.range).toBe(base.range);
    expect(m.foldScale).toBe(base.foldScale);
    // Ar / (P + Ah + Ar): hero 1,000 behind + 100 posted, opener raised to 220 with 2,000 behind, pot 470
    expect(
      openerPriceFacingJam({
        pot: 470,
        heroStack: 1000,
        heroBet: 100,
        raiserStack: 2000,
        raiserBet: 220,
      })
    ).toBeCloseTo(880 / (470 + 1000 + 880), 12);
    expect(
      openerPriceFacingJam({
        pot: 470,
        heroStack: 100,
        heroBet: 100,
        raiserStack: 2000,
        raiserBet: 220,
      })
    ).toBeNull();
  });
});

describe('the added step itself (pure)', () => {
  const m = (
    call: number | null,
    all_in: number | null,
    name: RobustModelEvs['name'] = 'v1_measured'
  ): RobustModelEvs => ({ name, call, all_in });
  const fold = { p: 0.5, group: '2' as const, own: true, players: 100 };
  const three = [m(0.3, 0.6, 'anchored_moved'), m(0.3, 0.5, 'anchored_solution'), m(0.2, 0.4)];
  it('jams only when the measured price puts the all in a margin above the call', () => {
    expect(measuredJamStep(three, { call: 0.3, all_in: 0.45 }, fold, 0.4).jam).toBe(true);
    const v = measuredJamStep(three, { call: 0.3, all_in: 0.35 }, fold, 0.4);
    expect(v.jam).toBe(false);
    expect(v.reason).toBe('call_is_better');
  });
  it('jams only when the all in is a margin above folding under every model', () => {
    const weak = [m(0.3, 0.6, 'anchored_moved'), m(0.3, 0.05, 'anchored_solution'), m(0.2, 0.4)];
    const v = measuredJamStep(weak, { call: 0.3, all_in: 0.9 }, fold, 0.4);
    expect(v.jam).toBe(false);
    expect(v.reason).toBe('not_above_fold_everywhere');
    expect(v.leastOverFold).toBeCloseTo(0.05, 12);
    // the measured price itself is one of the models
    expect(measuredJamStep(three, { call: -0.2, all_in: 0.05 }, fold, 0.4).jam).toBe(false);
  });
  it('keeps the call where anything cannot be priced', () => {
    expect(measuredJamStep(three, null, null, null).reason).toBe('unpriced');
    expect(measuredJamStep(three, { call: 0.3, all_in: 0.9 }, null, 0.4).reason).toBe('unpriced');
    expect(measuredJamStep(three, { call: null, all_in: 0.9 }, fold, 0.4).reason).toBe('unpriced');
    expect(
      measuredJamStep([m(0.3, null), ...three.slice(1)], { call: 0.3, all_in: 0.9 }, fold, 0.4)
        .reason
    ).toBe('unpriced');
  });
});

describe('registration', () => {
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(JAM);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(JAM);
    for (const k of ['robust_fold', 'robust_call', 'robust_all_in', 'all_in'])
      expect(
        (HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[
          `holdem_tournament_blind_defence_measured_jam_${k}`
        ]
      ).toBe(JAM);
    expect(OPTION_COST_LAWS[JAM]).toBe(
      'engine/aHoldemTournamentBlindDefenceJamIsPricedOnMeasuredFolds.law.test.ts'
    );
  });
});

describe('through HorseLogic.decide', () => {
  it('off is off; on, it differs from its predecessor only where a fold became a call, and then only by the rule', () => {
    let jams = 0;
    let same = 0;
    let stepPriced = 0;
    for (const [depth, open, opener, hero] of GRID2)
      for (const cls of SAMPLE) {
        const spec = openSpot(depth, open, opener, hero, comboOf(cls));
        const off = run(spec, {});
        const offF = run(spec, { [JAM]: false });
        expect([offF.action, offF.amount]).toEqual([off.action, off.amount]);
        const pred = run(spec, { [ROBUST]: true });
        const on = run(spec, { [JAM]: true });
        const pend = holdemRaiseDefenceOfLastDecision();
        const both = run(spec, { [JAM]: true, [ROBUST]: true });
        expect([both.action, both.amount]).toEqual([on.action, on.amount]);
        // No predecessor receipt fires for the successor, alone or with the predecessor on.
        for (const f of [...on.fires, ...both.fires])
          expect(f.startsWith('holdem_tournament_blind_defence_robust')).toBe(false);
        if (pend?.measuredJam && pend.measuredJam.reason !== 'unpriced') stepPriced++;
        if (on.action === pred.action && on.amount === pred.amount) {
          same++;
          expect(pend?.measuredJam?.jam ?? false).toBe(false);
          continue;
        }
        jams++;
        const tag = `${cls} ${depth}bb opener ${opener} hero ${hero}`;
        // The only difference: the option-off fold, the predecessor's call, this option's all in.
        expect(off.shape, tag).toBe('fold');
        expect(pred.shape, tag).toBe('call');
        expect(on.shape, tag).toBe('all_in');
        const r = pend!.robust!;
        const j = pend!.measuredJam!;
        expect(r.reference).toBe('fold');
        expect(r.action).toBe('call');
        expect(j.jam).toBe(true);
        expect(j.evAllIn! - j.evCall!).toBeGreaterThanOrEqual(ROBUST_MARGIN_BB - 1e-9);
        expect(j.evAllIn!).toBeGreaterThanOrEqual(ROBUST_MARGIN_BB - 1e-9);
        for (const mm of r.models)
          expect(mm.all_in!, tag).toBeGreaterThanOrEqual(ROBUST_MARGIN_BB - 1e-9);
        expect(j.leastOverFold!).toBeGreaterThanOrEqual(ROBUST_MARGIN_BB - 1e-9);
        // The fold read is the table's at the opener's position (players behind: seat 7 = 2, 6 = 3, 5 and earlier = 4+).
        expect(j.fold!.group, tag).toBe(opener === 7 ? '2' : opener === 6 ? '3' : '4+');
        expect(j.fold!.p).toBeCloseTo(measuredOpenerFoldToJam(9 - opener, j.price!)!.p, 12);
        expect(on.fires).toContain('holdem_tournament_blind_defence_measured_jam_all_in');
      }
    expect(jams).toBeGreaterThan(0);
    expect(same).toBeGreaterThan(0);
    expect(stepPriced).toBeGreaterThan(jams);
  }, 600_000);

  it('draws no random number: the same state gives the same answer under any seed', () => {
    for (const [depth, open, opener, hero] of GRID2.slice(0, 4))
      for (const cls of SAMPLE.slice(0, 20)) {
        const spec = openSpot(depth, open, opener, hero, comboOf(cls));
        const a = run(spec, { [JAM]: true }, 1);
        for (const seed of [7, 42]) {
          const b = run(spec, { [JAM]: true }, seed);
          const offA = run(spec, {}, 1);
          const offB = run(spec, {}, seed);
          if (offA.action === offB.action && offA.amount === offB.amount)
            expect([b.action, b.amount]).toEqual([a.action, a.amount]);
        }
      }
  }, 300_000);

  it('never replaces a non-all-in raise or an all in the engine makes with the option off by its added step', () => {
    for (const [depth, open, opener, hero] of GRID2)
      for (const cls of SAMPLE) {
        const spec = openSpot(depth, open, opener, hero, comboOf(cls));
        const off = run(spec, {});
        if (off.shape === 'fold') continue;
        const pred = run(spec, { [ROBUST]: true });
        const on = run(spec, { [JAM]: true });
        // A decision that is not a fold with the option off: exactly the predecessor's answer.
        expect([on.action, on.amount]).toEqual([pred.action, pred.amount]);
        if (off.shape === 'raise') expect([on.action, on.amount]).toEqual([off.action, off.amount]);
      }
  }, 300_000);

  it('leaves the all-in call price as it is off, with the re-jam successor on', () => {
    for (const depth of [8, 12, 18, 24])
      for (const cls of SAMPLE) {
        const spec = rejamSpot(depth, comboOf(cls));
        const off = run(spec, { [REJAM]: true });
        const on = run(spec, { [JAM]: true, [REJAM]: true });
        expect([on.action, on.amount], `${cls} ${depth}bb`).toEqual([off.action, off.amount]);
        expect(
          on.fires.some((f) => f.startsWith('holdem_tournament_blind_defence_measured_jam'))
        ).toBe(false);
      }
  }, 300_000);

  it('with holdemTournamentBlindDefenceIsPriced on, that option owns the node (the record is unchanged)', () => {
    for (const [depth, open, hero] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 25)) {
        const spec = stealSpot(depth, open, hero, comboOf(cls));
        const bd = run(spec, { [BLIND]: true });
        const both = run(spec, { [BLIND]: true, [JAM]: true });
        expect([both.action, both.amount]).toEqual([bd.action, bd.amount]);
        expect(
          both.fires.some((f) => f.startsWith('holdem_tournament_blind_defence_measured_jam'))
        ).toBe(false);
      }
  }, 300_000);

  it('costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts: fastest of alternating rounds)', () => {
    const specs = GRID2.slice(0, 6).flatMap(([depth, open, opener, hero]) =>
      SAMPLE.slice(0, 12).map((cls) => openSpot(depth, open, opener, hero, comboOf(cls)))
    );
    const runAll = (extra: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, extra);
    };
    const cost = measureRelativeCost(runAll({ [JAM]: true }), runAll({}), {
      warmupRounds: 3,
      rounds: 15,
    });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});
