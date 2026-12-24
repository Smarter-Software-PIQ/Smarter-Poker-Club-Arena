/**
 * LAW: THE SHORT-STACK RE-SHOVE OVER A RAISE IS PRICED (holdemTournamentShortStackReshoveIsPriced, default OFF;
 * HorseHoldemTournamentShortStackReshove.ts, HorseHoldemTournamentShortStackReshove.data.ts, wired as the last step of
 * HorseLogic.decide's captured run).
 *
 * Why (lane audit exactfolds20, Dec 6-13 2026, every Horse decision priced on its own cards): a Horse not in a blind folded
 * to a raise where a call or a short re-shove alone beats folding 1,378 times (1,748 bb in the week, SE 58). Here, facing
 * one first-in raise (and only callers) at 25bb effective or less, fold, call and all in are priced on the Horse's own
 * cards against the raiser's MEASURED opening range, the call at the MEASURED realisation, the all in against the MEASURED
 * fold of every player who can answer, prize-zone losses weighted by the pairwise bubble factor against each; the answer is
 * the best of the three, a function of the state alone.
 *
 * B1 (lane bars, reshove20/BARS.md): the EVs equal an independent calculation (reshove20/job/indep.py, which imports no
 * engine code and enumerates every answer sequence) and the class-range equities the price reads equal an independent
 * 169 x 169 table within 0.02. Decisions go through HorseLogic.decide with the production switch snapshot and the re-dealt
 * production tournament request (HorseHoldemTournamentRaiseDefence.spots.ts).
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
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import {
  RESHOVE_MAX_BB,
  reshoveCallRange,
  reshoveChoice,
  reshoveEvs,
  reshoveFold,
  reshoveOfLastDecision,
  reshoveOpenRange,
  reshoveRealisation,
} from './HorseHoldemTournamentShortStackReshove.js';
import {
  RESHOVE_CALL_RANGES,
  RESHOVE_OPEN_RANGES,
  RESHOVE_REALISATION,
  RESHOVE_RESPONSE,
} from './HorseHoldemTournamentShortStackReshove.data.js';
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
import type { Card, SeatPlayer } from '../types.js';

const OPT = 'holdemTournamentShortStackReshoveIsPriced';
const RECEIPT = 'holdem_tournament_reshove';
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
/** The independent calculation (reshove20/job/indep.py output, hardcoded). */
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

const SUIT: Record<string, string> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cardsOf = (s: string): Card[] =>
  [s.slice(0, 2), s.slice(2, 4)].map((x) => ({ rank: x[0], suit: SUIT[x[1]] }) as unknown as Card);

type Shape = 'fold' | 'call' | 'all_in' | 'raise';
const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;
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
function run(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>, seed = 1) {
  const { gs, player } = buildRaiseDefenceSpot(spec);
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
/** Nine dealt (dealer 7, blinds 8 and 9): seats 1.. act in turn; `raiser` opens to `open`bb, `callers` call, the rest
 *  fold, until `hero` decides. */
const reshoveSpot = (
  depth: number,
  raiser: number,
  open: number,
  callers: number[],
  hero: number,
  heroCards: string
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
    stacks: stacksOf(depth),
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
/** The opener facing a re-raise (another option's node): the hero opened and was re-raised. */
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

describe('the short-stack re-shove over a raise is priced (holdemTournamentShortStackReshoveIsPriced)', () => {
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
    }
  });
  it('B1: the class-range equity the price reads equals the independent 169 x 169 table within 0.02', () => {
    for (const [key, want] of Object.entries(INDEP_EQUITY)) {
      const [hero, name] = key.split('|');
      const range = new Float64Array(169);
      for (const [cls, w] of Object.entries(INDEP_RANGES[name]))
        range[HOLDEM_CLASSES.indexOf(cls)] = w;
      const got = equityVsRange(cardsOf(hero), range) as number;
      expect(Math.abs(got - want), key).toBeLessThan(0.02);
    }
  });
  it('the tables: shares sum to 1, folds and realisations are rates, every parent exists', () => {
    for (const tab of [RESHOVE_OPEN_RANGES, RESHOVE_CALL_RANGES])
      for (const [k, c] of Object.entries(tab)) {
        expect(Math.abs(c.shares.reduce((a, b) => a + b, 0) - 1), k).toBeLessThan(1e-3);
        expect(tab.all).toBeDefined();
      }
    for (const c of Object.values(RESHOVE_RESPONSE)) expect(c.fold >= 0 && c.fold <= 1).toBe(true);
    for (const c of Object.values(RESHOVE_REALISATION)) expect(c.r > 0 && c.r < 2).toBe(true);
    expect(reshoveFold('raiser', 8, 0.4).fold).toBeGreaterThanOrEqual(0);
    expect(reshoveFold('behind_blind', 12, 0.45).fold).toBeGreaterThan(0);
    expect(reshoveRealisation(0, 2).r).toBeGreaterThan(0);
    expect(reshoveCallRange(12)).not.toBeNull();
    const r = reshoveOpenRange('ep', 14);
    expect(r).not.toBeNull();
    expect(equityVsRange(cardsOf('AcAd'), r!.range)!).toBeGreaterThan(
      equityVsRange(cardsOf('7c2d'), r!.range)!
    );
    // a later seat opens wider than an early seat (the measured composition is weaker on average)
    const ep = reshoveOpenRange('ep', 14)!.range;
    const btn = reshoveOpenRange('btn', 14)!.range;
    expect(equityVsRange(cardsOf('AcTd'), btn)!).toBeGreaterThan(
      equityVsRange(cardsOf('AcTd'), ep)!
    );
  });
  it('answers with the best priced action whatever the option-off answer was, two-way', () => {
    expect(reshoveChoice({ fold: 0, call: 0.01, all_in: -1 }, 'fold')).toEqual({
      best: 'call',
      replace: true,
      gain: 0.01,
    });
    expect(reshoveChoice({ fold: 0, call: 0.01, all_in: null }, 'call').replace).toBe(false);
    expect(reshoveChoice({ fold: 0, call: -0.5, all_in: -0.2 }, 'call')).toEqual({
      best: 'fold',
      replace: true,
      gain: 0.5,
    });
    expect(reshoveChoice({ fold: 0, call: -0.1, all_in: -0.3 }, 'all_in').best).toBe('fold');
    expect(reshoveChoice({ fold: 0, call: 1, all_in: 1.05 }, 'fold').best).toBe('all_in');
    expect(reshoveChoice({ fold: 0, call: 0, all_in: 0 }, 'all_in').best).toBe('fold');
  });
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const k of [`${RECEIPT}_fold`, `${RECEIPT}_call`, `${RECEIPT}_all_in`])
      expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[k]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentShortStackReshoveIsPriced.law.test.ts'
    );
  });
  it('off is off (absent = false); on, the node changes only to fold / call / all in, never a non-all-in raise', () => {
    let priced = 0;
    let changed = 0;
    for (const [depth, raiser, open, callers, hero] of GRID)
      for (const cls of SAMPLE) {
        const spec = reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls));
        const absent = run(spec, {});
        const off = run(spec, { [OPT]: false });
        expect([off.action, off.amount]).toEqual([absent.action, absent.amount]);
        expect(off.fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
        const on = run(spec, { [OPT]: true });
        if (on.fires.includes(`${RECEIPT}_priced_seen`)) priced++;
        if (on.action !== off.action || on.amount !== off.amount) {
          changed++;
          expect(['fold', 'call', 'all_in']).toContain(on.shape);
          expect(on.pend).not.toBeNull();
          expect(on.pend!.effBB).toBeLessThanOrEqual(RESHOVE_MAX_BB);
        }
        if (off.shape === 'raise') expect([on.action, on.amount]).toEqual([off.action, off.amount]);
        if (on.shape === 'raise') expect([on.action, on.amount]).toEqual([off.action, off.amount]);
      }
    expect(priced).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0);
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
  it('B8: draws no random number: the same state gives the same answer under any seed', () => {
    for (const [depth, raiser, open, callers, hero] of GRID)
      for (const cls of SAMPLE.slice(0, 12)) {
        const spec = reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls));
        const a = run(spec, { [OPT]: true }, 1);
        if (!a.pend) continue;
        for (const seed of [7, 42]) {
          const b = run(spec, { [OPT]: true }, seed);
          if (b.pend) expect(b.pend.shape).toBe(a.pend.shape);
        }
        const rnd = Math.random;
        Math.random = () => 0.999;
        try {
          const c = run(spec, { [OPT]: true }, 1);
          if (c.pend) expect(c.pend.shape).toBe(a.pend.shape);
        } finally {
          Math.random = rnd;
        }
      }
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
