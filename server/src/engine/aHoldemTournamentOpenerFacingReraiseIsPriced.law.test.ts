/**
 * LAW: THE OPENER FACING A RE-RAISE IS PRICED (holdemTournamentOpenerFacingReraiseIsPriced, default OFF;
 * HorseHoldemTournamentOpenerReraise.ts, HorseHoldemTournamentOpenerReraise.data.ts, wired at the end of the reference in
 * HorseLogic).
 *
 * Why (lane audit nlh7-trn-pre, Dec 6-13 2026): in No Limit Hold'em tournaments the opener folded 54.2% (333 of 614) to a
 * re-raise that was not all in, and 216 of those folds were wrong on the Horse's own cards (475 bb in the week): the
 * facing-3-bet bars are a fixed share of the opener's own range, not a price against the re-raiser. Here the opener's
 * fold, call and all in are priced on its own cards against the re-raiser's MEASURED range, the call at the MEASURED
 * realisation, the all in at his MEASURED fold to an all-in 4-bet, prize-zone losses weighted by the pairwise bubble
 * factor; the answer is the best of the three, a function of the state alone.
 *
 * B1 (lane bars, reraise20/BARS.md): the EVs equal an independent calculation (reraise20/job/indep.py, which imports no
 * engine code) and the class-range equities the price reads equal an independent 169 x 169 table within 0.02.
 * Decisions go through HorseLogic.decide with the production switch snapshot and the re-dealt production tournament
 * request (HorseHoldemTournamentRaiseDefence.spots.ts).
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
  OPENER_RERAISE_JAM_MAX_BB,
  openerReraiseChoice,
  openerReraiseEvs,
  openerReraiseFoldToJam,
  openerReraiseOfLastDecision,
  openerReraiseRange,
  openerReraiseRealisation,
} from './HorseHoldemTournamentOpenerReraise.js';
import {
  OPENER_RERAISE_FOLD_TO_JAM,
  OPENER_RERAISE_RANGES,
  OPENER_RERAISE_REALISATION,
} from './HorseHoldemTournamentOpenerReraise.data.js';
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

const OPT = 'holdemTournamentOpenerFacingReraiseIsPriced';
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
  bfj: number;
  jam: { f: number; e: number; v: number; h: number } | null;
  fold: number;
  callEv: number;
  allIn: number | null;
}
/** The independent calculation (reraise20/job/indep.py output, hardcoded). */
const INDEP_EVS: IndepSpot[] = [
  {
    pot: 13.5,
    call: 4.5,
    e: 0.42,
    R: 0.81,
    bfc: 1.0,
    bfj: 1.0,
    jam: { f: 0.55, e: 0.38, v: 19.0, h: 23.5 },
    fold: 0.0,
    callEv: 1.6236000000000002,
    allIn: 6.426,
  },
  {
    pot: 10.0,
    call: 5.0,
    e: 0.3,
    R: 0.66,
    bfc: 1.0,
    bfj: 1.0,
    jam: { f: 0.03, e: 0.31, v: 8.0, h: 12.0 },
    fold: 0.0,
    callEv: -2.03,
    allIn: -2.3189999999999995,
  },
  {
    pot: 30.0,
    call: 12.0,
    e: 0.48,
    R: 1.0,
    bfc: 1.35,
    bfj: 1.0,
    jam: null,
    fold: 0.0,
    callEv: 5.975999999999997,
    allIn: null,
  },
  {
    pot: 9.0,
    call: 3.0,
    e: 0.55,
    R: 0.9,
    bfc: 1.6,
    bfj: 1.9,
    jam: { f: 0.6, e: 0.45, v: 20.0, h: 24.0 },
    fold: 0.0,
    callEv: 2.0310000000000006,
    allIn: 0.5880000000000001,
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
    shape: shapeOf(d, gs, player),
    action: d.action,
    amount: d.amount ?? null,
    fires,
    pend: openerReraiseOfLastDecision(),
  };
}
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const stacksOf = (depth: number) => Object.fromEntries(NINE.map((s) => [s, depth * BB]));
/** Nine dealt (dealer 7): `opener` opens to `open`bb, `reraiser` re-raises to `to`bb (0 = all in), everybody else
 *  folds, the opener decides. */
const reraiseSpot = (
  depth: number,
  opener: number,
  open: number,
  reraiser: number,
  to: number,
  heroCards: string
): RaiseDefenceSpotSpec => {
  const pre: Act[] = [];
  for (const s of NINE) {
    if (s === opener) pre.push([s, 'raise', open * BB]);
    else if (s === reraiser) pre.push(to > 0 ? [s, 'raise', to * BB] : [s, 'all_in', 0]);
    else pre.push([s, 'fold', 0]);
  }
  return {
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero: opener,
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
const SAMPLE = HOLDEM_CLASSES.filter((_, i) => i % 6 === 0);
/** [depth, opener, open, reraiser, to (0 = all in)] */
const GRID: Array<[number, number, number, number, number]> = [
  [30, 5, 2.2, 9, 7],
  [22, 7, 2.1, 8, 6.5],
  [45, 3, 2.3, 7, 7.5],
  [18, 6, 2.0, 9, 0],
  [60, 7, 2.2, 9, 8.5],
];

describe('the opener facing a re-raise is priced (holdemTournamentOpenerFacingReraiseIsPriced)', () => {
  it('B1: fold / call / all in equal the independent calculation (reraise20/job/indep.py) to 1e-9 bb', () => {
    for (const s of INDEP_EVS) {
      const evs = openerReraiseEvs({
        potBB: s.pot,
        callBB: s.call,
        equityCall: s.e,
        realisation: s.R,
        bubbleCall: s.bfc,
        bubbleJam: s.bfj,
        jam: s.jam
          ? { fold: s.jam.f, equity: s.jam.e, villainAddBB: s.jam.v, heroAddBB: s.jam.h }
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
    for (const [k, c] of Object.entries(OPENER_RERAISE_RANGES)) {
      expect(Math.abs(c.shares.reduce((a, b) => a + b, 0) - 1), k).toBeLessThan(1e-3);
      expect(OPENER_RERAISE_RANGES[k.split('|')[0]]).toBeDefined();
    }
    for (const c of Object.values(OPENER_RERAISE_FOLD_TO_JAM))
      expect(c.fold >= 0 && c.fold <= 1).toBe(true);
    for (const c of Object.values(OPENER_RERAISE_REALISATION))
      expect(c.r > 0 && c.r < 2).toBe(true);
    expect(openerReraiseFoldToJam(20, 'bb').fold).toBeGreaterThanOrEqual(0);
    expect(openerReraiseRealisation(true, 2).r).toBeGreaterThan(0);
    const r = openerReraiseRange('raise', 30, 'bb', null);
    expect(r).not.toBeNull();
    expect(equityVsRange(cardsOf('AcAd'), r!.range)!).toBeGreaterThan(
      equityVsRange(cardsOf('7c2d'), r!.range)!
    );
  });
  it('answers with the best priced action whatever the option-off answer was, two-way', () => {
    expect(openerReraiseChoice({ fold: 0, call: 0.01, all_in: null }, 'fold')).toEqual({
      best: 'call',
      replace: true,
      gain: 0.01,
    });
    expect(openerReraiseChoice({ fold: 0, call: 0.01, all_in: null }, 'call').replace).toBe(false);
    expect(openerReraiseChoice({ fold: 0, call: -0.5, all_in: null }, 'call')).toEqual({
      best: 'fold',
      replace: true,
      gain: 0.5,
    });
    expect(openerReraiseChoice({ fold: 0, call: 1, all_in: 1.05 }, 'call').best).toBe('all_in');
    expect(openerReraiseChoice({ fold: 0, call: 1, all_in: 1.05 }, 'fold').best).toBe('all_in');
    // an equal price keeps the order fold, call, all in
    expect(openerReraiseChoice({ fold: 0, call: 0, all_in: 0 }, 'all_in').best).toBe('fold');
  });
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const k of [
      'holdem_tournament_opener_reraise_fold',
      'holdem_tournament_opener_reraise_call',
      'holdem_tournament_opener_reraise_all_in',
    ])
      expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[k]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentOpenerFacingReraiseIsPriced.law.test.ts'
    );
  });
  it('off is off (absent = false); on, the node changes only to fold / call / all in, never a non-all-in raise', () => {
    let priced = 0;
    let changed = 0;
    for (const [depth, opener, open, reraiser, to] of GRID)
      for (const cls of SAMPLE) {
        const spec = reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls));
        const absent = run(spec, {});
        const off = run(spec, { [OPT]: false });
        expect([off.action, off.amount]).toEqual([absent.action, absent.amount]);
        expect(off.fires.some((f) => f.startsWith('holdem_tournament_opener_reraise'))).toBe(false);
        const on = run(spec, { [OPT]: true });
        if (on.fires.includes('holdem_tournament_opener_reraise_priced_seen')) priced++;
        if (on.action !== off.action || on.amount !== off.amount) {
          changed++;
          expect(['fold', 'call', 'all_in']).toContain(on.shape);
          expect(on.pend).not.toBeNull();
          if (on.shape === 'all_in' && to > 0)
            expect(depth).toBeLessThanOrEqual(OPENER_RERAISE_JAM_MAX_BB);
        }
        if (off.shape === 'raise') expect([on.action, on.amount]).toEqual([off.action, off.amount]);
        if (on.shape === 'raise') expect([on.action, on.amount]).toEqual([off.action, off.amount]);
      }
    expect(priced).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0);
  }, 300_000);
  it('leaves every other node alone: a blind facing one open decides as with the option off', () => {
    for (const depth of [10, 20, 40])
      for (const cls of SAMPLE) {
        const spec = blindSpot(depth, comboOf(cls));
        const off = run(spec, {});
        const on = run(spec, { [OPT]: true });
        expect([on.action, on.amount], `${cls} ${depth}bb`).toEqual([off.action, off.amount]);
        expect(on.fires.some((f) => f.startsWith('holdem_tournament_opener_reraise'))).toBe(false);
      }
  }, 300_000);
  it('leaves cash alone: the same request as a cash hand decides as with the option off', () => {
    for (const [depth, opener, open, reraiser, to] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 10)) {
        const { gs, player } = buildRaiseDefenceSpot(
          reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls))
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
        expect(fires.some((f) => f.startsWith('holdem_tournament_opener_reraise'))).toBe(false);
      }
  }, 300_000);
  it('B8: draws no random number: the same state gives the same answer under any seed', () => {
    for (const [depth, opener, open, reraiser, to] of GRID)
      for (const cls of SAMPLE.slice(0, 12)) {
        const spec = reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls));
        const a = run(spec, { [OPT]: true }, 1);
        if (!a.pend?.changed) continue;
        for (const seed of [7, 42]) {
          const b = run(spec, { [OPT]: true }, seed);
          expect([b.action, b.amount]).toEqual([a.action, a.amount]);
        }
        const rnd = Math.random;
        Math.random = () => 0.999;
        try {
          const c = run(spec, { [OPT]: true }, 1);
          expect([c.action, c.amount]).toEqual([a.action, a.amount]);
        } finally {
          Math.random = rnd;
        }
      }
  }, 300_000);
  it('costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts)', () => {
    const specs = GRID.flatMap(([depth, opener, open, reraiser, to]) =>
      SAMPLE.slice(0, 10).map((cls) => reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls)))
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
