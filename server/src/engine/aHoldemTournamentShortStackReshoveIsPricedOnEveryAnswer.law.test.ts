/**
 * LAW: THE SHORT-STACK RE-SHOVE IS PRICED ON EVERY ANSWER (holdemTournamentShortStackReshoveIsPricedOnEveryAnswer, default
 * OFF; lead-21 worker reshove21, 2026-12-17; HorseHoldemTournamentShortStackReshove.ts, wired as the last step of
 * HorseLogic.decide's captured run in holdemShortStackReshoveFinal).
 *
 * Why: the generic final-step law (aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts) hands the predecessor
 * holdemTournamentShortStackReshoveIsPriced every answer the option-off engine could give at a node; it answers some and
 * keeps others on 116 of 116 probe nodes (a handed non-all-in re-raise "kept_raise", a handed covering all in at a bounty
 * event "kept_bounty", a handed answer whose price is not offered). The option-off answer varies by seed, so the seed
 * passes into the answer: the determinism failure (B8) of the opener-facing-a-re-raise price at hand 828881f8. The
 * successor answers every priced node with the best of fold, call and all in, one canonical answer whatever it is
 * handed; in a bounty event it stands down (every answer passes through) where the Horse covers a live player or a
 * bounty price option is on, so the bounty is never under-priced or counted twice.
 *
 * Bars: reshove21/BARS.md (sha256 ecd7e82209dede4f..., written before this code). B1: the EVs equal the independent
 * calculation (reshove20/job/indep.py) to 1e-9 bb and the class-range equities the independent table within 0.02 (the
 * predecessor's tables and arithmetic, unchanged). B8: one answer per state for every handed answer and every seed.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import {
  RESHOVE_EVERY_ANSWER_OPTION,
  RESHOVE_MAX_BB,
  RESHOVE_OPTION,
  holdemShortStackReshoveReference,
  reshoveBest,
  reshoveEvs,
  reshoveOfLastDecision,
  reshoveUnpricedOfLastDecision,
  type ReshoveHost,
} from './HorseHoldemTournamentShortStackReshove.js';
import * as RESHOVE_DATA from './HorseHoldemTournamentShortStackReshove.data.js';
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
import { classifyFinalStep, possibleOffAnswers } from './testing/finalStepOptionProbe.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import type { Card, HorseDecision, SeatPlayer } from '../types.js';

const OPT = RESHOVE_EVERY_ANSWER_OPTION;
const RECEIPT = 'holdem_tournament_reshove_every';
const BB = 100;
const DECISION_TIME_MS = 1795000000000;
let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

interface IndepSpot {
  pot: number;
  call: number;
  e: number;
  R: number;
  bfc: number;
  ans: Array<[number, number, number, number, number]> | null;
  fold: number;
  callEv: number;
  allIn: number | null;
}
/** The independent calculation (reshove20/job/indep.py output, hardcoded; the predecessor's law holds the same values). */
const INDEP_EVS: IndepSpot[] = [
  {
    pot: 5.5,
    call: 2.2,
    e: 0.52,
    R: 0.85,
    bfc: 1.0,
    ans: [
      [0.92, 0.38, 9.0, 9.0, 1.0],
      [0.9, 0.35, 9.0, 9.0, 1.0],
      [0.55, 0.47, 6.8, 9.0, 1.0],
    ],
    fold: 0.0,
    callEv: 1.2033999999999998,
    allIn: 2.8044986,
  },
  {
    pot: 7.9,
    call: 2.4,
    e: 0.44,
    R: 0.78,
    bfc: 1.0,
    ans: [
      [0.95, 0.33, 14.5, 14.5, 1.0],
      [0.4, 0.42, 12.1, 14.5, 1.0],
      [0.7, 0.5, 12.1, 14.5, 1.0],
    ],
    fold: 0.0,
    callEv: 1.1349600000000002,
    allIn: 2.29305,
  },
  {
    pot: 4.6,
    call: 2.0,
    e: 0.3,
    R: 0.8,
    bfc: 1.0,
    ans: [
      [0.97, 0.3, 22.0, 22.0, 1.0],
      [0.85, 0.28, 20.0, 22.0, 1.0],
    ],
    fold: 0.0,
    callEv: -0.41600000000000015,
    allIn: 2.267584,
  },
  {
    pot: 6.0,
    call: 2.5,
    e: 0.58,
    R: 0.9,
    bfc: 1.4,
    ans: [
      [0.9, 0.4, 8.0, 8.0, 1.7],
      [0.5, 0.55, 5.5, 8.0, 1.3],
    ],
    fold: 0.0,
    callEv: 1.4590000000000003,
    allIn: 3.1842500000000005,
  },
  {
    pot: 5.0,
    call: 2.0,
    e: 0.45,
    R: 0.88,
    bfc: 1.0,
    ans: null,
    fold: 0.0,
    callEv: 0.772,
    allIn: null,
  },
];
const INDEP_RANGES: Record<string, Record<string, number>> = {
  premium: { AA: 1, KK: 1, QQ: 1, AKs: 1, AKo: 1 },
  mid: { JJ: 1, TT: 1, '99': 1, AQs: 1, AJs: 1, KQs: 1, AQo: 1, A5s: 0.5 },
  wide: {
    AA: 1.0,
    AKs: 1.0,
    AKo: 1.0,
    AQs: 1.0,
    AQo: 1.0,
    AJs: 1.0,
    AJo: 1.0,
    ATs: 1.0,
    ATo: 1.0,
    A9s: 1.0,
    A8s: 1.0,
    A7s: 1.0,
    A6s: 1.0,
    A5s: 1.0,
    A4s: 1.0,
    A3s: 1.0,
    A2s: 1.0,
    KK: 1.0,
    KQs: 1.0,
    KQo: 1.0,
    KJs: 1.0,
    KJo: 1.0,
    KTs: 1.0,
    KTo: 1.0,
    K9s: 1.0,
    K8s: 1.0,
    K7s: 1.0,
    K6s: 1.0,
    K5s: 1.0,
    K4s: 1.0,
    K3s: 1.0,
    K2s: 1.0,
    QQ: 1.0,
    QJs: 1.0,
    QJo: 1.0,
    QTs: 1.0,
    QTo: 1.0,
    Q9s: 1.0,
    Q8s: 1.0,
    Q7s: 1.0,
    Q6s: 1.0,
    Q5s: 1.0,
    Q4s: 1.0,
    Q3s: 1.0,
    Q2s: 1.0,
    JJ: 1.0,
    JTs: 1.0,
    JTo: 1.0,
    J9s: 1.0,
    J8s: 1.0,
    J7s: 1.0,
    J6s: 1.0,
    J5s: 1.0,
    J4s: 1.0,
    J3s: 1.0,
    J2s: 1.0,
    TT: 1.0,
    T9s: 1.0,
    T8s: 1.0,
    T7s: 1.0,
    T6s: 1.0,
    T5s: 1.0,
    T4s: 1.0,
    T3s: 1.0,
    T2s: 1.0,
  },
};
const INDEP_EQUITY: Record<string, number> = {
  'AcKd|premium': 0.388497,
  'AcKd|mid': 0.584486,
  'AcKd|wide': 0.642534,
  'QcQd|premium': 0.403711,
  'QcQd|mid': 0.750311,
  'QcQd|wide': 0.726229,
  'JcTc|premium': 0.294096,
  'JcTc|mid': 0.387514,
  'JcTc|wide': 0.434891,
  '7c6c|premium': 0.309176,
  '7c6c|mid': 0.321874,
  '7c6c|wide': 0.385679,
  'AcQc|premium': 0.286949,
  'AcQc|mid': 0.529215,
  'AcQc|wide': 0.633691,
  'KdJd|premium': 0.253934,
  'KdJd|mid': 0.400711,
  'KdJd|wide': 0.544674,
  '9c9d|premium': 0.356147,
  '9c9d|mid': 0.434995,
  '9c9d|wide': 0.570991,
  'Ah5h|premium': 0.303913,
  'Ah5h|mid': 0.35983,
  'Ah5h|wide': 0.523896,
};

/** sha256 of the predecessor's measured tables (every export of HorseHoldemTournamentShortStackReshove.data.ts, by name, as
 *  JSON) at its graded build reshove20 6142cb5a39: this option reads the same tables and adds none. */
const TABLES_SHA256 = '8bd5d2ce6bb59aea006e02374da9f3835e38610cceb9ef14c26d48ccfba92b41';

const SUIT: Record<string, string> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cardsOf = (s: string): Card[] =>
  [s.slice(0, 2), s.slice(2, 4)].map((x) => ({ rank: x[0], suit: SUIT[x[1]] }) as unknown as Card);
const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;
type Shape = 'fold' | 'call' | 'all_in' | 'raise';
function shapeOf(d: { action: string; amount?: number }, p: SeatPlayer): Shape {
  if (d.action === 'fold') return 'fold';
  if (d.action === 'call' || d.action === 'check') return 'call';
  if (d.action === 'all_in') return 'all_in';
  return (d.amount ?? 0) >= p.stack + p.bet - 1e-9 ? 'all_in' : 'raise';
}
function decideOn(
  gs: HorseGameStateV2,
  player: SeatPlayer,
  extra: Record<string, unknown>,
  seed = 1
): { action: string; amount?: number } {
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  return withFrozenDecisionClock(() =>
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
}
function run(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>, seed = 1, bounty = false) {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  if (bounty) (gs.tournament as unknown as Record<string, unknown>).isPko = true;
  const d = decideOn(gs, player, extra, seed);
  const fires = drainFires().map((f) => f.feature);
  return {
    shape: shapeOf(d, player),
    action: d.action,
    amount: d.amount ?? null,
    fires,
    pend: reshoveOfLastDecision(),
  };
}
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const stacksOf = (depth: number) => Object.fromEntries(NINE.map((s) => [s, depth * BB]));
/** Nine dealt (dealer 7, blinds 8 and 9): `raiser` opens to `open`bb, `callers` call, the rest fold, until `hero`
 *  decides. `heroDepth`: the hero's own chips (else `depth`; a shorter hero covers nobody). */
const reshoveSpot = (
  depth: number,
  raiser: number,
  open: number,
  callers: number[],
  hero: number,
  heroCards: string,
  heroDepth = depth
): RaiseDefenceSpotSpec => {
  const pre: Act[] = [];
  for (const s of NINE) {
    if (s === hero) break;
    if (s === raiser) pre.push([s, 'raise', open * BB]);
    else if (callers.includes(s)) pre.push([s, 'call', open * BB]);
    else pre.push([s, 'fold', 0]);
  }
  return {
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero,
    heroCards,
    stacks: { ...stacksOf(depth), [hero]: heroDepth * BB },
    preflop: pre,
    ante: 'bba',
    playersLeft: 40,
    spotsPaid: 6,
  };
};
/** A blind facing one open (the blind-defence node, not this option's). */
const blindSpot = (depth: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 9,
  heroCards,
  stacks: stacksOf(depth),
  preflop: [
    ...[1, 2, 3, 4, 5, 6].map((s) => [s, 'fold', 0] as Act),
    [7, 'raise', 2.2 * BB],
    [8, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/** The opener facing a re-raise (another option's node). */
const openerSpot = (depth: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 5,
  heroCards,
  stacks: stacksOf(depth),
  preflop: [
    ...[1, 2, 3, 4].map((s) => [s, 'fold', 0] as Act),
    [5, 'raise', 2.2 * BB],
    [6, 'raise', 7 * BB],
    [7, 'fold', 0],
    [8, 'fold', 0],
    [9, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
const SAMPLE = HOLDEM_CLASSES.filter((_, i) => i % 6 === 0);
/** [depth, raiser, open, callers, hero] */
const GRID: Array<[number, number, number, number[], number]> = [
  [8, 3, 2.0, [], 6],
  [12, 5, 2.2, [], 7],
  [18, 1, 2.3, [4], 6],
  [24, 4, 2.1, [], 5],
  [15, 6, 2.0, [], 7],
];
const host = (over: Partial<ReshoveHost> = {}): ReshoveHost => ({
  inScope: true,
  bountyEvent: false,
  pairwiseFactor: () => null,
  ...over,
});
/** Every handed answer through the reference at one node: the answers and the verdict. */
function probe(spec: RaiseDefenceSpotSpec, opts: HorseDecideOpts, h: ReshoveHost) {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  const handed = possibleOffAnswers(gs, player);
  const answers: HorseDecision[] = [];
  const why: Array<string | null> = [];
  for (const d of handed) {
    answers.push(
      holdemShortStackReshoveReference(
        structuredClone(d),
        structuredClone(player),
        structuredClone(gs),
        opts,
        h
      )
    );
    why.push(reshoveUnpricedOfLastDecision());
  }
  return { handed, answers, why, verdict: classifyFinalStep(handed, answers), player };
}
const key = (d: { action: string; amount?: number | null }) => `${d.action}|${d.amount ?? ''}`;

describe('the short-stack re-shove is priced on every answer (holdemTournamentShortStackReshoveIsPricedOnEveryAnswer)', () => {
  it('B1: fold / call / all in equal the independent calculation (reshove20/job/indep.py) to 1e-9 bb', () => {
    for (const s of INDEP_EVS) {
      const evs = reshoveEvs({
        potBB: s.pot,
        callBB: s.call,
        equityCall: s.e,
        realisation: s.R,
        bubbleCall: s.bfc,
        answerers: s.ans
          ? s.ans.map(([fold, equity, villainAddBB, heroAddBB, bubble]) => ({
              fold,
              equity,
              villainAddBB,
              heroAddBB,
              bubble,
            }))
          : null,
      });
      expect(evs.fold).toBe(0);
      expect(Math.abs(evs.call - s.callEv)).toBeLessThan(1e-9);
      if (s.allIn === null) expect(evs.all_in).toBeNull();
      else expect(Math.abs((evs.all_in as number) - s.allIn)).toBeLessThan(1e-9);
      // The best of the independent values, ties fold, call, all in.
      const want =
        s.allIn !== null && s.allIn > Math.max(0, s.callEv) + 1e-12
          ? 'all_in'
          : s.callEv > 1e-12
            ? 'call'
            : 'fold';
      expect(reshoveBest(evs)).toBe(want);
    }
  });
  it('B1: the class-range equity the price reads equals the independent 169 x 169 table within 0.02', () => {
    for (const [k, want] of Object.entries(INDEP_EQUITY)) {
      const [hero, name] = k.split('|');
      const range = new Float64Array(169);
      for (const [cls, w] of Object.entries(INDEP_RANGES[name]))
        range[HOLDEM_CLASSES.indexOf(cls)] = w;
      const got = equityVsRange(cardsOf(hero), range) as number;
      expect(Math.abs(got - want), k).toBeLessThan(0.02);
    }
  });
  it("B1: the measured tables are the predecessor's, unchanged (the data file is not edited by this option)", () => {
    const D = RESHOVE_DATA as unknown as Record<string, unknown>;
    const names = Object.keys(D).sort();
    const sha = createHash('sha256')
      .update(JSON.stringify(names.map((k) => [k, D[k]])))
      .digest('hex');
    expect(sha).toBe(TABLES_SHA256);
  });
  it('reshoveBest never reads the option-off answer: ties fold, then call, then all in', () => {
    expect(reshoveBest({ fold: 0, call: 0.01, all_in: -1 })).toBe('call');
    expect(reshoveBest({ fold: 0, call: 0, all_in: 0 })).toBe('fold');
    expect(reshoveBest({ fold: 0, call: 1, all_in: 1 })).toBe('call');
    expect(reshoveBest({ fold: 0, call: 1, all_in: 1.05 })).toBe('all_in');
    expect(reshoveBest({ fold: 0, call: Number.NaN, all_in: null })).toBe('fold');
    expect(reshoveBest({ fold: 0, call: Number.NaN, all_in: 0.3 })).toBe('all_in');
  });
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const k of [`${RECEIPT}_fold`, `${RECEIPT}_call`, `${RECEIPT}_all_in`])
      expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[k]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentShortStackReshoveIsPricedOnEveryAnswer.law.test.ts'
    );
  });
  it('B8: every own node handed every answer the off engine could give gives ONE answer (or passes all through)', () => {
    let one = 0;
    for (const [depth, raiser, open, callers, hero] of GRID)
      for (const cls of SAMPLE) {
        const r = probe(
          reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls)),
          { [OPT]: true },
          host()
        );
        expect(r.verdict, `${depth}bb ${cls}`).not.toBe('mixed');
        if (r.verdict === 'one_answer') {
          one++;
          // fold / call / all in only; never a non-all-in raise
          expect(['fold', 'call', 'all_in']).toContain(shapeOf(r.answers[0], r.player));
          expect(['fold', 'call', 'all_in']).toContain(r.answers[0].action);
        }
      }
    expect(one).toBeGreaterThan(0);
  }, 300_000);
  it('B8: the predecessor still mixes on the same nodes (the finding this option answers; it is unchanged)', () => {
    let mixed = 0;
    for (const [depth, raiser, open, callers, hero] of GRID.slice(0, 2))
      for (const cls of SAMPLE.slice(0, 10)) {
        const r = probe(
          reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls)),
          { [RESHOVE_OPTION]: true },
          host()
        );
        if (r.verdict === 'mixed') mixed++;
        expect(r.why.includes('kept_raise')).toBe(true);
      }
    expect(mixed).toBeGreaterThan(0);
  }, 300_000);
  it('both switches on: the successor decides (identical to the successor alone)', () => {
    for (const [depth, raiser, open, callers, hero] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 10)) {
        const spec = reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls));
        const a = probe(spec, { [OPT]: true }, host());
        const b = probe(spec, { [OPT]: true, [RESHOVE_OPTION]: true }, host());
        expect(b.answers.map(key)).toEqual(a.answers.map(key));
      }
  }, 300_000);
  it('bounty: covering a live player, every handed answer passes through untouched (stand down)', () => {
    for (const [depth, raiser, open, callers, hero] of GRID)
      for (const cls of SAMPLE.slice(0, 12)) {
        const r = probe(
          reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls)),
          { [OPT]: true },
          host({ bountyEvent: true })
        );
        expect(r.verdict).toBe('pass_through');
        expect(r.why.every((w) => w === 'bounty_stand_down')).toBe(true);
      }
  }, 300_000);
  it('bounty: a bounty price option on, every handed answer passes through untouched even covering nobody', () => {
    for (const [depth, raiser, open, callers, hero] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 12)) {
        const spec = reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls), depth * 0.6);
        const r = probe(
          spec,
          { [OPT]: true },
          host({ bountyEvent: true, bountyPricedElsewhere: true })
        );
        expect(r.verdict).toBe('pass_through');
      }
  }, 300_000);
  it('bounty: covering nobody and no bounty option on, the node is priced with ONE answer (no head can be won)', () => {
    let one = 0;
    for (const [depth, raiser, open, callers, hero] of GRID.slice(0, 4))
      for (const cls of SAMPLE) {
        const spec = reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls), depth * 0.6);
        const bounty = probe(spec, { [OPT]: true }, host({ bountyEvent: true }));
        const chips = probe(spec, { [OPT]: true }, host());
        expect(bounty.verdict).not.toBe('mixed');
        expect(bounty.answers.map(key)).toEqual(chips.answers.map(key));
        if (bounty.verdict === 'one_answer') one++;
      }
    expect(one).toBeGreaterThan(0);
  }, 300_000);
  it('bounty through HorseLogic: a PKO hand stands down where the Horse covers, and where a bounty option is on', () => {
    for (const cls of SAMPLE.slice(0, 8)) {
      const cover = reshoveSpot(12, 5, 2.2, [], 7, comboOf(cls));
      const off = run(cover, {}, 1, true);
      const on = run(cover, { [OPT]: true }, 1, true);
      expect([on.action, on.amount]).toEqual([off.action, off.amount]);
      expect(on.fires).toContain(`${RECEIPT}_bounty_stand_down_seen`);
      const short = reshoveSpot(12, 5, 2.2, [], 7, comboOf(cls), 7);
      const offS = run(short, { holdemTournamentAllInPriceCountsTheBounty: true }, 1, true);
      const onS = run(
        short,
        { [OPT]: true, holdemTournamentAllInPriceCountsTheBounty: true },
        1,
        true
      );
      expect([onS.action, onS.amount]).toEqual([offS.action, offS.amount]);
      expect(onS.fires).toContain(`${RECEIPT}_bounty_stand_down_seen`);
    }
  }, 300_000);
  it('off is off (absent = false); on, the node changes only to fold / call / all in, never a non-all-in raise', () => {
    let priced = 0;
    let changed = 0;
    let replacedRaise = 0;
    for (const [depth, raiser, open, callers, hero] of GRID)
      for (const cls of SAMPLE) {
        const spec = reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls));
        const absent = run(spec, {});
        const off = run(spec, { [OPT]: false });
        expect([off.action, off.amount]).toEqual([absent.action, absent.amount]);
        expect(off.fires.some((f) => f.startsWith('holdem_tournament_reshove'))).toBe(false);
        const on = run(spec, { [OPT]: true });
        if (on.fires.includes(`${RECEIPT}_priced_seen`)) {
          priced++;
          expect(on.pend?.everyAnswer).toBe(true);
          expect(['fold', 'call', 'all_in']).toContain(on.shape);
          expect(on.shape).toBe(on.pend!.shape);
        }
        if (on.action !== off.action || on.amount !== off.amount) {
          changed++;
          expect(['fold', 'call', 'all_in']).toContain(on.shape);
          expect(on.pend).not.toBeNull();
          expect(on.pend!.effBB).toBeLessThanOrEqual(RESHOVE_MAX_BB);
          if (off.shape === 'raise') replacedRaise++;
        }
        expect(on.shape === 'raise' && on.amount !== off.amount).toBe(false);
        // never touches the predecessor's receipts
        expect(
          on.fires.some((f) => f.startsWith('holdem_tournament_reshove_') && !f.startsWith(RECEIPT))
        ).toBe(false);
      }
    expect(priced).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0);
    expect(replacedRaise).toBeGreaterThanOrEqual(0);
  }, 300_000);
  it('leaves every other node alone: a blind facing an open, the opener facing a re-raise, deeper than 25bb', () => {
    for (const cls of SAMPLE) {
      for (const spec of [
        blindSpot(12, comboOf(cls)),
        openerSpot(20, comboOf(cls)),
        reshoveSpot(40, 3, 2.2, [], 6, comboOf(cls)),
      ]) {
        const off = run(spec, {});
        const on = run(spec, { [OPT]: true });
        expect([on.action, on.amount], cls).toEqual([off.action, off.amount]);
        expect(on.fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
        const r = probe(spec, { [OPT]: true }, host());
        expect(r.verdict).toBe('pass_through');
      }
    }
  }, 300_000);
  it('leaves cash alone: the same request as a cash hand decides as with the option off', () => {
    for (const [depth, raiser, open, callers, hero] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 10)) {
        const { gs, player } = buildRaiseDefenceSpot(
          reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls))
        );
        const cash = {
          ...gs,
          gameMode: 'cash',
          tournament: undefined,
          tournamentId: undefined,
        } as unknown as HorseGameStateV2;
        const off = decideOn(cash, player, {});
        drainFires();
        const on = decideOn(cash, player, { [OPT]: true });
        const fires = drainFires().map((f) => f.feature);
        expect([on.action, on.amount]).toEqual([off.action, off.amount]);
        expect(fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
      }
  }, 300_000);
  it('B8 through HorseLogic.decide: every priced node gives the same action and amount on seeds 1, 7, 42 and with Math.random replaced', () => {
    let checked = 0;
    for (const [depth, raiser, open, callers, hero] of GRID)
      for (const cls of SAMPLE.slice(0, 12)) {
        const spec = reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls));
        const runs = [1, 7, 42].map((seed) => run(spec, { [OPT]: true }, seed));
        const rnd = Math.random;
        Math.random = () => 0.999;
        try {
          runs.push(run(spec, { [OPT]: true }, 1));
        } finally {
          Math.random = rnd;
        }
        if (!runs.some((r) => r.pend)) continue;
        checked++;
        for (const r of runs) {
          expect(r.pend, cls).not.toBeNull();
          expect([r.action, r.amount], `${depth}bb ${cls}`).toEqual([
            runs[0].action,
            runs[0].amount,
          ]);
        }
      }
    expect(checked).toBeGreaterThan(0);
  }, 300_000);
  it('costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts)', () => {
    const specs = GRID.flatMap(([depth, raiser, open, callers, hero]) =>
      SAMPLE.slice(0, 10).map((cls) =>
        reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls))
      )
    );
    const runAll = (extra: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, extra);
    };
    const cost = measureRelativeCost(runAll({ [OPT]: true }), runAll({}), {
      warmupRounds: 3,
      rounds: 15,
    });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});
