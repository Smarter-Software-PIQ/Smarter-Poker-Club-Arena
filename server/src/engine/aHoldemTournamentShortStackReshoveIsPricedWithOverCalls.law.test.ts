/**
 * LAW: THE SHORT-STACK RE-SHOVE IS PRICED WITH OVER-CALLS (holdemTournamentShortStackReshoveIsPricedWithOverCalls, default
 * OFF; PLO lead-24 worker reshove22, 2026-12-21; HorseHoldemTournamentShortStackReshoveOverCalls.ts, wired as the last step
 * of HorseLogic.decide's captured run in holdemShortStackReshoveFinal, ahead of both predecessors).
 *
 * Why: the predecessor (#13603) was graded NOT MET (B3, B4, B6a). On seen hands (to 2026-12-20) its changes were worth
 * -0.078 +/- 0.201 bb under a valuation checked against 30,204 played re-shoves: it priced the first caller only (short jams
 * are over-called) and its response table pooled the opener's seat. Bars: lane reshove22/BARS.md (sha256 669374423d793b31...,
 * hashed before this code).
 * B1: fold / call / all in equal an independent calculation (lane job/indep22.py: subsets of callers, its own multiway
 * interpolation) to 1e-9 bb; the multiway table is the generated one (hash). B8: one answer per state for every handed answer
 * and seed. B9 SELF-CALIBRATION: every own cell of every measured table, read through the pricing path, is within 2 SE + 0.003
 * of its own fit sample, and the first-answer table pooled by role x opener seat x size class is too; the predecessor's
 * table FAILS the pooled check (the defect this law guards). B10: each own cell has 10 players or more and no player over 30%.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES, holdemClassComboCount } from './HorseHoldemTournamentAllInCall.js';
import {
  RESHOVE_EVERY_ANSWER_OPTION,
  RESHOVE_MAX_BB,
  RESHOVE_OPTION,
  reshoveBest,
  reshoveFold,
  type ReshoveHost,
  type ReshoveRole,
} from './HorseHoldemTournamentShortStackReshove.js';
import {
  OC_CLASS_PLACE,
  RESHOVE_OVERCALL_OPTION,
  holdemShortStackReshoveOverCallsReference,
  ocEvs,
  ocFirstFold,
  ocMultiwayShare,
  ocRangeOfClassShares,
  reshoveOcOfLastDecision,
  reshoveOcUnpricedOfLastDecision,
  type OcAnswerer,
  type ReshoveOpenerGroup,
  type ReshoveStackShare,
} from './HorseHoldemTournamentShortStackReshoveOverCalls.js';
import * as OC from './HorseHoldemTournamentShortStackReshoveOverCalls.data.js';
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

const OPT = RESHOVE_OVERCALL_OPTION;
const RECEIPT = 'holdem_tournament_reshove_oc';
const BB = 100;
const DECISION_TIME_MS = 1795000000000;
let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

interface IndepSpot {
  name: string;
  hero: string;
  potBB: number;
  callBB: number;
  equityCall: number;
  realisation: number;
  bubbleCall: number;
  heroAllInBB: number;
  heroBetBB: number;
  answerers: Array<OcAnswerer> | null;
  callEv: number;
  allIn: number | null;
}
/** The independent calculation (lane reshove22/job/indep22.py on the generated multiway table; hardcoded). */
const INDEP: IndepSpot[] = [
  {
    name: '9bb ep open, 3 behind, small adds',
    hero: 'A5s',
    potBB: 4.7,
    callBB: 2.0,
    equityCall: 0.48,
    realisation: 0.8,
    bubbleCall: 1.0,
    heroAllInBB: 9.0,
    heroBetBB: 0.0,
    answerers: [
      {
        fold: 0.62,
        overCall: 0.35,
        equityFirst: 0.41,
        equityOver: 0.36,
        bandFirst: 0.42,
        bandOver: 0.3,
        capBB: 9.0,
        betBB: 0.0,
        bubble: 1.0,
      },
      {
        fold: 0.55,
        overCall: 0.4,
        equityFirst: 0.44,
        equityOver: 0.39,
        bandFirst: 0.4,
        bandOver: 0.33,
        capBB: 9.0,
        betBB: 0.5,
        bubble: 1.0,
      },
      {
        fold: 0.35,
        overCall: 0.55,
        equityFirst: 0.47,
        equityOver: 0.43,
        bandFirst: 0.55,
        bandOver: 0.45,
        capBB: 9.0,
        betBB: 1.0,
        bubble: 1.0,
      },
      {
        fold: 0.3,
        overCall: 0.7,
        equityFirst: 0.52,
        equityOver: 0.47,
        bandFirst: 0.62,
        bandOver: 0.5,
        capBB: 9.0,
        betBB: 2.0,
        bubble: 1.0,
      },
    ],
    callEv: 0.5728000000000002,
    allIn: 0.9567383131513467,
  },
  {
    name: '6bb, short callers, side pots',
    hero: 'KTo',
    potBB: 5.1,
    callBB: 2.2,
    equityCall: 0.45,
    realisation: 0.85,
    bubbleCall: 1.0,
    heroAllInBB: 6.0,
    heroBetBB: 0.0,
    answerers: [
      {
        fold: 0.4,
        overCall: 0.5,
        equityFirst: 0.46,
        equityOver: 0.44,
        bandFirst: 0.5,
        bandOver: 0.4,
        capBB: 3.5,
        betBB: 0.0,
        bubble: 1.0,
      },
      {
        fold: 0.3,
        overCall: 0.6,
        equityFirst: 0.48,
        equityOver: 0.45,
        bandFirst: 0.7,
        bandOver: 0.55,
        capBB: 6.0,
        betBB: 0.5,
        bubble: 1.0,
      },
      {
        fold: 0.05,
        overCall: 0.8,
        equityFirst: 0.5,
        equityOver: 0.49,
        bandFirst: 1.0,
        bandOver: 0.8,
        capBB: 4.2,
        betBB: 1.0,
        bubble: 1.0,
      },
      {
        fold: 0.25,
        overCall: 0.65,
        equityFirst: 0.4,
        equityOver: 0.38,
        bandFirst: 0.3,
        bandOver: 0.25,
        capBB: 6.0,
        betBB: 2.2,
        bubble: 1.0,
      },
    ],
    callEv: 0.5922499999999999,
    allIn: 0.8130122523703701,
  },
  {
    name: '18bb hj open, deep',
    hero: '99',
    potBB: 5.6,
    callBB: 2.3,
    equityCall: 0.55,
    realisation: 0.76,
    bubbleCall: 1.0,
    heroAllInBB: 18.0,
    heroBetBB: 0.0,
    answerers: [
      {
        fold: 0.93,
        overCall: 0.12,
        equityFirst: 0.38,
        equityOver: 0.33,
        bandFirst: 0.08,
        bandOver: 0.05,
        capBB: 18.0,
        betBB: 0.0,
        bubble: 1.0,
      },
      {
        fold: 0.9,
        overCall: 0.15,
        equityFirst: 0.4,
        equityOver: 0.35,
        bandFirst: 0.1,
        bandOver: 0.06,
        capBB: 18.0,
        betBB: 0.5,
        bubble: 1.0,
      },
      {
        fold: 0.82,
        overCall: 0.25,
        equityFirst: 0.45,
        equityOver: 0.4,
        bandFirst: 0.15,
        bandOver: 0.08,
        capBB: 18.0,
        betBB: 1.0,
        bubble: 1.0,
      },
      {
        fold: 0.55,
        overCall: 0.3,
        equityFirst: 0.5,
        equityOver: 0.42,
        bandFirst: 0.22,
        bandOver: 0.12,
        capBB: 18.0,
        betBB: 2.3,
        bubble: 1.0,
      },
    ],
    callEv: 1.0022000000000004,
    allIn: 2.7092162281750007,
  },
  {
    name: '22bb, a flat caller, prize zone',
    hero: 'AQo',
    potBB: 8.2,
    callBB: 2.4,
    equityCall: 0.58,
    realisation: 0.81,
    bubbleCall: 1.3,
    heroAllInBB: 22.0,
    heroBetBB: 0.0,
    answerers: [
      {
        fold: 0.95,
        overCall: 0.1,
        equityFirst: 0.36,
        equityOver: 0.32,
        bandFirst: 0.06,
        bandOver: 0.04,
        capBB: 22.0,
        betBB: 1.0,
        bubble: 1.4,
      },
      {
        fold: 0.72,
        overCall: 0.2,
        equityFirst: 0.47,
        equityOver: 0.41,
        bandFirst: 0.14,
        bandOver: 0.09,
        capBB: 20.0,
        betBB: 2.4,
        bubble: 1.2,
      },
      {
        fold: 0.8,
        overCall: 0.18,
        equityFirst: 0.49,
        equityOver: 0.44,
        bandFirst: 0.12,
        bandOver: 0.07,
        capBB: 22.0,
        betBB: 2.4,
        bubble: 1.1,
      },
    ],
    callEv: 2.198136,
    allIn: 3.713306980466664,
  },
  {
    name: '12bb, one answerer (heads-up only)',
    hero: '76s',
    potBB: 4.4,
    callBB: 1.8,
    equityCall: 0.4,
    realisation: 0.7,
    bubbleCall: 1.0,
    heroAllInBB: 12.0,
    heroBetBB: 0.0,
    answerers: [
      {
        fold: 0.6,
        overCall: 0.0,
        equityFirst: 0.37,
        equityOver: 0.3,
        bandFirst: 0.2,
        bandOver: 0.1,
        capBB: 12.0,
        betBB: 2.3,
        bubble: 1.0,
      },
    ],
    callEv: -0.06400000000000006,
    allIn: 1.7028,
  },
  {
    name: 'no all in offered',
    hero: 'JTs',
    potBB: 5.0,
    callBB: 2.0,
    equityCall: 0.45,
    realisation: 0.88,
    bubbleCall: 1.0,
    heroAllInBB: 10.0,
    heroBetBB: 0.0,
    answerers: null,
    callEv: 0.772,
    allIn: null,
  },
];
/** sha256 of the multiway table (RESHOVE_OC_MULTIWAY_T, RESHOVE_OC_E3, RESHOVE_OC_E4 as JSON) generated by emgen.py
 *  (lane reshove22/e3/em.json, N3 4000 / N4 2500 deals, a fixed seed per cell). */
const MULTIWAY_SHA256 = '4e398c9e9ded03ba4a6e24d412e2899acaf3916dd0387c9a85b856672257c30e';

interface Calib {
  own: Array<{
    table: string;
    key: string;
    raw: number;
    se: number | null;
    players: number;
    top: number;
  }>;
  cells: Array<{
    role: ReshoveRole;
    opener: ReshoveOpenerGroup;
    addBin: number;
    share: ReshoveStackShare;
    priceBin: number;
    n: number;
    folds: number;
    meanAdd: number;
    meanPrice: number;
  }>;
  strata: Array<{
    role: ReshoveRole;
    opener: ReshoveOpenerGroup;
    size: string;
    n: number;
    fold: number;
    se: number;
  }>;
}
const CALIB = JSON.parse(
  readFileSync(
    new URL('./HorseHoldemTournamentShortStackReshoveOverCalls.calib.json', import.meta.url),
    'utf8'
  )
) as Calib;
const sizeOf = (addBin: number): string => (addBin <= 1 ? 's' : addBin <= 3 ? 'm' : 'd');
/** The pooled check: each stratum's realised fold against the table read through `fold` over its fine cells. */
function pooledMisses(fold: (c: Calib['cells'][number]) => number): string[] {
  const out: string[] = [];
  for (const st of CALIB.strata) {
    const cs = CALIB.cells.filter(
      (c) => c.role === st.role && c.opener === st.opener && sizeOf(c.addBin) === st.size
    );
    const n = cs.reduce((x, c) => x + c.n, 0);
    expect(n).toBe(st.n);
    const pred = cs.reduce((x, c) => x + c.n * fold(c), 0) / n;
    if (Math.abs(pred - st.fold) > 2 * st.se + 0.003)
      out.push(`${st.role}|${st.opener}|${st.size}: realised ${st.fold} table ${pred.toFixed(4)}`);
  }
  return out;
}
const meanPlaceOf = (shares: readonly number[]): number => {
  const r = ocRangeOfClassShares(shares) as Float64Array;
  let w = 0;
  let s = 0;
  for (let i = 0; i < 169; i++) {
    const n = r[i] * holdemClassComboCount(HOLDEM_CLASSES[i]);
    w += n;
    s += n * OC_CLASS_PLACE[i];
  }
  return s / w;
};

const SUIT: Record<string, string> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;
void SUIT;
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
    pend: reshoveOcOfLastDecision(),
  };
}
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const stacksOf = (depth: number) => Object.fromEntries(NINE.map((s) => [s, depth * BB]));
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
function probe(spec: RaiseDefenceSpotSpec, opts: HorseDecideOpts, h: ReshoveHost) {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  const handed = possibleOffAnswers(gs, player);
  const answers: HorseDecision[] = [];
  const why: Array<string | null> = [];
  for (const d of handed) {
    answers.push(
      holdemShortStackReshoveOverCallsReference(
        structuredClone(d),
        structuredClone(player),
        structuredClone(gs),
        opts,
        h
      )
    );
    why.push(reshoveOcUnpricedOfLastDecision());
  }
  return { handed, answers, why, verdict: classifyFinalStep(handed, answers), player };
}
const key = (d: { action: string; amount?: number | null }) => `${d.action}|${d.amount ?? ''}`;

describe('the short-stack re-shove is priced with over-calls (holdemTournamentShortStackReshoveIsPricedWithOverCalls)', () => {
  it('B1: fold / call / all in equal the independent calculation (reshove22/job/indep22.py) to 1e-9 bb', () => {
    for (const s of INDEP) {
      const evs = ocEvs({
        potBB: s.potBB,
        callBB: s.callBB,
        equityCall: s.equityCall,
        realisation: s.realisation,
        bubbleCall: s.bubbleCall,
        heroClass: HOLDEM_CLASSES.indexOf(s.hero),
        heroAllInBB: s.heroAllInBB,
        heroBetBB: s.heroBetBB,
        answerers: s.answerers,
      });
      expect(evs.fold).toBe(0);
      expect(Math.abs(evs.call - s.callEv), s.name).toBeLessThan(1e-9);
      if (s.allIn === null) expect(evs.all_in).toBeNull();
      else expect(Math.abs((evs.all_in as number) - s.allIn), s.name).toBeLessThan(1e-9);
    }
  });
  it('B1: the multiway table is the generated one, in HOLDEM_CLASSES order, and reads sensibly', () => {
    const sha = createHash('sha256')
      .update(JSON.stringify([OC.RESHOVE_OC_MULTIWAY_T, OC.RESHOVE_OC_E3, OC.RESHOVE_OC_E4]))
      .digest('hex');
    expect(sha).toBe(MULTIWAY_SHA256);
    expect(OC.RESHOVE_OC_CLASSES).toEqual(HOLDEM_CLASSES);
    const aa = HOLDEM_CLASSES.indexOf('AA');
    const s72 = HOLDEM_CLASSES.indexOf('72o');
    // aces win the most of a three-way pot, seven-deuce the least; a wider field is never better for the field's best hand
    expect(ocMultiwayShare(aa, [1, 1])).toBeGreaterThan(0.6);
    expect(ocMultiwayShare(s72, [0.1, 0.1])).toBeLessThan(0.2);
    expect(ocMultiwayShare(aa, [1, 1, 1])).toBeGreaterThan(ocMultiwayShare(s72, [1, 1, 1]));
    // symmetric in the opponents' bands
    expect(ocMultiwayShare(aa, [0.1, 0.5])).toBeCloseTo(ocMultiwayShare(aa, [0.5, 0.1]), 12);
    expect(ocMultiwayShare(s72, [0.1, 0.3, 0.6])).toBeCloseTo(
      ocMultiwayShare(s72, [0.6, 0.1, 0.3]),
      12
    );
  });
  it('B9: every own cell of every measured table is within 2 SE + 0.003 of its own fit sample', () => {
    const miss: string[] = [];
    for (const c of CALIB.own) {
      const se = c.se ?? 0;
      let got: number;
      if (c.table === 'response') got = OC.RESHOVE_OC_RESPONSE[c.key].fold;
      else if (c.table === 'overcall') got = OC.RESHOVE_OC_OVERCALL[c.key].call;
      else if (c.table === 'realisation') got = OC.RESHOVE_OC_REALISATION[c.key].r;
      else if (c.table === 'open_ranges')
        got = meanPlaceOf(OC.RESHOVE_OC_OPEN_RANGES[c.key].shares);
      else got = meanPlaceOf(OC.RESHOVE_OC_CALL_RANGES[c.key].shares);
      if (Math.abs(got - c.raw) > 2 * se + 0.003)
        miss.push(`${c.table} ${c.key}: ${got} vs ${c.raw}`);
    }
    expect(miss).toEqual([]);
    expect(CALIB.own.length).toBeGreaterThan(200);
  });
  it('B9: the first answer read through the pricing path matches its fit sample by role x opener seat x size; the predecessor table does not', () => {
    expect(CALIB.strata.length).toBeGreaterThan(20);
    expect(pooledMisses((c) => ocFirstFold(c.role, c.opener, c.meanAdd, c.share).fold)).toEqual([]);
    // the guard catches the defect it was written for: the predecessor's table (no opener seat, no stack share) misses
    const old = pooledMisses((c) => reshoveFold(c.role, c.meanAdd, c.meanPrice).fold);
    expect(old.length).toBeGreaterThan(5);
    expect(old.some((m) => m.startsWith('raiser|btn'))).toBe(true);
    expect(old.some((m) => m.startsWith('raiser|ep'))).toBe(true);
  });
  it('B10: every own cell has 10 players or more and no player over 30% of its events', () => {
    for (const c of CALIB.own) {
      expect(c.players, `${c.table} ${c.key}`).toBeGreaterThanOrEqual(10);
      expect(c.top, `${c.table} ${c.key}`).toBeLessThanOrEqual(0.3);
    }
    for (const t of [OC.RESHOVE_OC_RESPONSE, OC.RESHOVE_OC_OVERCALL] as const)
      for (const [k, c] of Object.entries(t))
        if (c.own && k !== 'all') expect(c.players).toBeGreaterThanOrEqual(10);
  });
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const k of [`${RECEIPT}_fold`, `${RECEIPT}_call`, `${RECEIPT}_all_in`])
      expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[k]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentShortStackReshoveIsPricedWithOverCalls.law.test.ts'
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
          expect(['fold', 'call', 'all_in']).toContain(shapeOf(r.answers[0], r.player));
          expect(['fold', 'call', 'all_in']).toContain(r.answers[0].action);
        }
      }
    expect(one).toBeGreaterThan(0);
  }, 300_000);
  it('precedence: every switch of the family on decides exactly as this option alone', () => {
    for (const [depth, raiser, open, callers, hero] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 10)) {
        const spec = reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls));
        const a = run(spec, { [OPT]: true });
        const b = run(spec, {
          [OPT]: true,
          [RESHOVE_OPTION]: true,
          [RESHOVE_EVERY_ANSWER_OPTION]: true,
        });
        expect([b.action, b.amount]).toEqual([a.action, a.amount]);
        expect(
          b.fires.some((f) => f.startsWith('holdem_tournament_reshove_') && !f.startsWith(RECEIPT))
        ).toBe(false);
      }
  }, 300_000);
  it('bounty: covering a live player, or a bounty price option on, every handed answer passes through untouched', () => {
    for (const [depth, raiser, open, callers, hero] of GRID)
      for (const cls of SAMPLE.slice(0, 12)) {
        const r = probe(
          reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls)),
          { [OPT]: true },
          host({ bountyEvent: true })
        );
        expect(r.verdict).toBe('pass_through');
        expect(r.why.every((w) => w === 'bounty_stand_down')).toBe(true);
        const short = reshoveSpot(depth, raiser, open, callers, hero, comboOf(cls), depth * 0.6);
        const s = probe(
          short,
          { [OPT]: true },
          host({ bountyEvent: true, bountyPricedElsewhere: true })
        );
        expect(s.verdict).toBe('pass_through');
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
  it('bounty through HorseLogic: a PKO hand stands down where the Horse covers', () => {
    for (const cls of SAMPLE.slice(0, 8)) {
      const cover = reshoveSpot(12, 5, 2.2, [], 7, comboOf(cls));
      const off = run(cover, {}, 1, true);
      const on = run(cover, { [OPT]: true }, 1, true);
      expect([on.action, on.amount]).toEqual([off.action, off.amount]);
      expect(on.fires).toContain(`${RECEIPT}_bounty_stand_down_seen`);
    }
  }, 300_000);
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
        if (on.fires.includes(`${RECEIPT}_priced_seen`)) {
          priced++;
          expect(['fold', 'call', 'all_in']).toContain(on.shape);
          expect(on.shape).toBe(on.pend!.shape);
        }
        if (on.action !== off.action || on.amount !== off.amount) {
          changed++;
          expect(['fold', 'call', 'all_in']).toContain(on.shape);
          expect(on.pend).not.toBeNull();
          expect(on.pend!.effBB).toBeLessThanOrEqual(RESHOVE_MAX_BB);
          const rule = [`${RECEIPT}_fold`, `${RECEIPT}_call`, `${RECEIPT}_all_in`].filter((k) =>
            on.fires.includes(k)
          );
          expect(rule.length).toBe(1);
        }
        expect(on.shape === 'raise' && on.amount !== off.amount).toBe(false);
      }
    expect(priced).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0);
  }, 300_000);
  it('leaves every other node alone: a blind facing an open, the opener facing a re-raise, deeper than 25bb, cash', () => {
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
        expect(probe(spec, { [OPT]: true }, host()).verdict).toBe('pass_through');
      }
    }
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
  it('reshoveBest never reads the option-off answer (shared with the predecessors)', () => {
    expect(reshoveBest({ fold: 0, call: 0, all_in: 0 })).toBe('fold');
    expect(reshoveBest({ fold: 0, call: 1, all_in: 1.05 })).toBe('all_in');
  });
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
