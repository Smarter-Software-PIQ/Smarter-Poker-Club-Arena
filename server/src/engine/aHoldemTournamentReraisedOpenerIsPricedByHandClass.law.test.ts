/**
 * LAW: THE RE-RAISED OPENER IS PRICED AGAINST PER-HAND-CLASS RANGES (holdemTournamentReraisedOpenerIsPricedByHandClass,
 * default OFF; lead-24 worker rangeclass24, 2026-12-20; HorseHoldemTournamentOpenerReraise.ts with
 * HorseHoldemTournamentReraisedOpenerByClass.data.ts, wired in HorseLogic.holdemOpenerReraiseFinal).
 *
 * Why: the predecessor holdemTournamentReraisedOpenerIsPricedBySize priced against ten strength bins keyed on three
 * position groups; on seen data its range-calibration bar read -0.0086 +/- 0.0024 against a limit of 0.0080, a flat
 * offset left after the position fix. Held out (fit to Dec 13, hands of Dec 14-18) that table read -0.0056 +/- 0.0011
 * (n 18,826); this option's table reads +0.0011 +/- 0.0011 on the same rows (rangeclass24/fit/out/heldout.txt).
 * Three measured causes, each a source fix here: a bin spreads its share evenly over its classes (the shape inside a bin
 * was never measured); the three position groups hid a steep trend (4 behind +0.004, 5 behind -0.015); and the opener's
 * own hand is associated with the re-raiser's beyond card removal (stronger opens meet stronger re-raises), which no
 * marginal table carries. Card removal stays applied once (the table is the range before removal; equityVsRange removes).
 *
 * The law: the predecessor's node (exact line, strong hands untouched, stand-aside, one answer per state) under this
 * switch; the classes, scores, cells, tilted equities and realisation equal an independent calculation
 * (rangeclass24/fit/indep6.py, no engine code); THE TABLE IS CALIBRATED BY CONSTRUCTION against its own fit sample at
 * every level it is keyed on, by the very range the pricing path builds (the .calib.json fixture: counts and observed
 * class-level equity only, no hand, no player), and that check fails on the three earlier mistakes (card removal applied
 * twice, the opener-hand association left out, the ten-bin table); seeds; off is off; precedence; cost.
 *
 * Bars: rangeclass24/BARS.md (sha256 93fb2aa8f99ce867c5c6a6474eaad84821fe69094a9e8986d3d351da723c09a0) and
 * rangeclass24/BARS-AMEND-1.md (sha256 2d2cb8339c0cadb2b80095440b10f82d4dfef0ebf2c5f4b85afc0b91a09683c1).
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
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
  OPENER_RERAISE_JAM_MAX_BB,
  RERAISED_OPENER_BY_CLASS_OPTION,
  holdemOpenerReraiseReference,
  openerReraiseOfLastDecision,
  openerReraiseUnpricedOfLastDecision,
  reraisedOpenerClassPositionClass,
  reraisedOpenerClassRangeCell,
  reraisedOpenerClassRangeOfCell,
  reraisedOpenerClassRealisation,
  reraisedOpenerClassScore,
  reraisedOpenerClassSizeClass,
  reraisedOpenerRange,
  RERAISED_OPENER_STRONG_HANDS,
  reraisedOpenerIsStrongHand,
} from './HorseHoldemTournamentOpenerReraise.js';
import {
  RERAISED_OPENER_BY_CLASS_BETA,
  RERAISED_OPENER_BY_CLASS_CLASSES,
  RERAISED_OPENER_BY_CLASS_RANGES,
} from './HorseHoldemTournamentReraisedOpenerByClass.data.js';
import INDEP from './aHoldemTournamentReraisedOpenerIsPricedByHandClass.indep.json';
import CALIB from './aHoldemTournamentReraisedOpenerIsPricedByHandClass.calib.json';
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
import { possibleOffAnswers, classifyFinalStep } from './testing/finalStepOptionProbe.js';
import type { Card, SeatPlayer } from '../types.js';

const OPT = 'holdemTournamentReraisedOpenerIsPricedByHandClass';
const BY_SIZE = 'holdemTournamentReraisedOpenerIsPricedBySize';
const EVERY = 'holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer';
const PRED = 'holdemTournamentOpenerFacingReraiseIsPriced';
const OWN = 'holdem_reraised_opener_class_';
const SIZE_OWN = 'holdem_tournament_reraised_opener_';
const BB = 100;
const DECISION_TIME_MS = 1795000000000;
let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

interface CalibBand {
  n: number;
  obs: number;
  se: number;
  /** Opener-class counts of the sample, in HOLDEM_CLASSES order. */
  hist: number[];
}
interface CalibCell extends CalibBand {
  players: number;
}
const CELLS = CALIB.cells as Record<string, CalibCell>;
const PRICED = CALIB.priced as Record<string, Record<string, CalibBand>>;
/** The tolerance of B4b (2 SE + 0.003): the fit sample's observed equity against the priced table's. */
const TOL = 0.003;

/** Canonical cards of a class (pairs and offsuit clubs-diamonds, suited clubs): card removal depends on the class only. */
const cardsOf = (cls: string): Card[] =>
  [
    { rank: cls[0], suit: 'clubs' },
    { rank: cls[1], suit: cls.endsWith('s') ? 'clubs' : 'diamonds' },
  ] as unknown as Card[];
const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;
/** The pricing path's equity of a class against one cell (the range the engine builds for it, card removal once). */
const cellEquity = (cell: string, cls: string): number => {
  const r = reraisedOpenerClassRangeOfCell(cell, cardsOf(cls));
  if (!r) throw new Error(`no range for ${cell}`);
  return equityVsRange(cardsOf(cls), r) as number;
};
/** Observed minus priced equity over a fit sample, with a range builder (the shipped path unless a variant is given). */
function gap(cell: string, s: CalibBand, eq: (cell: string, cls: string) => number): number {
  let sum = 0;
  s.hist.forEach((n, i) => {
    if (n > 0) sum += n * eq(cell, HOLDEM_CLASSES[i]);
  });
  return s.obs - sum / s.n;
}
type Shape = 'fold' | 'call' | 'all_in' | 'raise';
/** Every combo of a class as a card string (pairs 6, suited 4, offsuit 12). */
const combosOfClass = (cls: string): string[] => {
  const S = ['c', 'd', 'h', 's'];
  const out: string[] = [];
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      if (cls.length === 2 ? j <= i : cls.endsWith('s') ? j !== i : j === i) continue;
      out.push(`${cls[0]}${S[i]}${cls[1]}${S[j]}`);
    }
  return out;
};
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
/**
 * Hand 721d1ef3 seat 3 (Dec 17), rebuilt from its public actions (the Horse's own cards are not used: every sampled
 * hand class is tried): big blind 400 with a big-blind ante, seat 6 LIMPS, five folds, seat 3 (small blind) raises to
 * 1,542, the big blind folds, seat 6 re-raises to 4,800. The every-answer predecessor priced it (a call on 3 of 3 seeds).
 */
const hand721d1ef3 = (heroCards: string): RaiseDefenceSpotSpec => ({
  bb: 400,
  seats: [1, 2, 3, 4, 6, 7, 8, 9],
  dealer: 2,
  hero: 3,
  heroCards,
  stacks: { 1: 10000, 2: 10083, 3: 17754, 4: 14926, 6: 21481, 7: 12076, 8: 10864, 9: 2525 },
  preflop: [
    [6, 'call', 400],
    [7, 'fold', 0],
    [8, 'fold', 0],
    [9, 'fold', 0],
    [1, 'fold', 0],
    [2, 'fold', 0],
    [3, 'raise', 1542],
    [4, 'fold', 0],
    [6, 'raise', 4800],
  ],
  ante: 'bba',
  playersLeft: 60,
  spotsPaid: 9,
});
/** Hand 828881f8 seat 6 (Dec 14), as in the every-answer law: the node whose kept 4-bet failed reraise20's B8. */
const HAND_828881F8: RaiseDefenceSpotSpec = {
  bb: 5000,
  seats: [1, 4, 5, 6, 7, 8, 9],
  dealer: 9,
  hero: 6,
  heroCards: 'AcKd',
  stacks: { 1: 314559, 4: 115106, 5: 266694, 6: 143508, 7: 280848, 8: 106599, 9: 129786 },
  preflop: [
    [5, 'fold', 0],
    [6, 'raise', 11948],
    [7, 'fold', 0],
    [8, 'raise', 35026],
    [9, 'fold', 0],
    [1, 'fold', 0],
    [4, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 144,
  spotsPaid: 133,
};
const SAMPLE = HOLDEM_CLASSES.filter((_, i) => i % 6 === 0);
const STRONG = ['AA', 'KK', 'QQ', 'AKs', 'AKo'];
/** Top hands the option does price (the stand-aside test is reached with them). */
const NEAR = ['JJ', 'TT', 'AQs', 'AQo', 'AJs', 'KQs'];
const NOT_STRONG = SAMPLE.filter((c) => !STRONG.includes(c));
const GRID: Array<[number, number, number, number, number]> = [
  [30, 5, 2.2, 9, 7],
  [22, 7, 2.1, 8, 6.5],
  [45, 3, 2.3, 7, 7.5],
  [18, 6, 2.0, 9, 0],
  [60, 7, 2.2, 9, 8.5],
  [35, 4, 2.2, 6, 5.2],
];
const host = { inScope: true, read: () => null, pairwiseFactor: () => null };
const reference = (
  d: { action: string; amount?: number },
  gs: HorseGameStateV2,
  player: SeatPlayer,
  opts: Record<string, unknown>
) =>
  holdemOpenerReraiseReference(
    structuredClone(d) as never,
    structuredClone(player),
    structuredClone(gs),
    opts as HorseDecideOpts,
    host
  );

describe('the re-raised opener is priced against per-hand-class ranges (holdemTournamentReraisedOpenerIsPricedByHandClass)', () => {
  it('ships dark, with its own receipts and its cost law', () => {
    expect(RERAISED_OPENER_BY_CLASS_OPTION).toBe(OPT);
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const k of [`${OWN}fold`, `${OWN}call`, `${OWN}all_in`])
      expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[k]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentReraisedOpenerIsPricedByHandClass.law.test.ts'
    );
  });
  it('B1: the classes, the association scores and beta, every cell lookup, the tilted equities and the realisation equal the independent calculation (rangeclass24/fit/indep6.py)', () => {
    expect([...RERAISED_OPENER_BY_CLASS_CLASSES]).toEqual([...HOLDEM_CLASSES]);
    expect([...INDEP.classes]).toEqual([...HOLDEM_CLASSES]);
    expect([...CALIB.classes]).toEqual([...HOLDEM_CLASSES]);
    INDEP.g.forEach((g: number, i: number) =>
      expect(reraisedOpenerClassScore(i)).toBeCloseTo(g, 9)
    );
    expect(RERAISED_OPENER_BY_CLASS_BETA).toEqual(INDEP.beta);
    let positioned = 0;
    for (const c of INDEP.cells as Array<{
      kind: 'raise' | 'jam';
      depth: number;
      seat: 'sb' | 'bb' | 'other';
      ratio: number | null;
      acted: number | null;
      cell: string;
    }>) {
      const size = c.ratio === null ? null : reraisedOpenerClassSizeClass(1, c.ratio);
      const pos = c.acted === null ? null : reraisedOpenerClassPositionClass(c.acted);
      const got = reraisedOpenerClassRangeCell(c.kind, c.depth, c.seat, size, pos);
      expect(got, JSON.stringify(c)).toBe(c.cell);
      if (got.split('|').length === 5) positioned++;
    }
    expect(positioned).toBeGreaterThan(60);
    for (const e of INDEP.equities as Array<{ cell: string; hero: string; equity: number }>)
      expect(Math.abs(cellEquity(e.cell, e.hero) - e.equity), `${e.cell} ${e.hero}`).toBeLessThan(
        1e-9
      );
    for (const r of INDEP.realisation as Array<{
      ip: boolean;
      spr: number;
      cell: string;
      r: number;
    }>)
      expect(reraisedOpenerClassRealisation(r.ip, r.spr)).toEqual({ r: r.r, cell: r.cell });
  });
  it('H3: every own cell has 10 players or more and no player over 30% of its hands; a refused cell has no weights', () => {
    let own = 0;
    for (const [k, c] of Object.entries(RERAISED_OPENER_BY_CLASS_RANGES)) {
      if (c.own) {
        own++;
        expect(c.players, k).toBeGreaterThanOrEqual(10);
        expect(c.top, k).toBeLessThanOrEqual(0.3);
        expect(c.w?.length, k).toBe(169);
        expect(Math.max(...(c.w as number[])), k).toBeCloseTo(1, 3);
      } else expect(c.w, k).toBeUndefined();
    }
    expect(own).toBe(Object.keys(CELLS).length);
  });
  it('H4: the table is calibrated by construction against its own fit sample at every level it is keyed on, through the pricing path', () => {
    // every own cell, every level (kind, depth, seat, size, the opener's exact position): the whole fit sample of the cell
    const levels = new Set<number>();
    for (const k of Object.keys(RERAISED_OPENER_BY_CLASS_RANGES).filter(
      (x) => RERAISED_OPENER_BY_CLASS_RANGES[x].own
    )) {
      const c = CELLS[k];
      expect(c, `${k} has no fit sample in the fixture`).toBeDefined();
      expect(Math.abs(gap(k, c, cellEquity)), `${k} n ${c.n}`).toBeLessThanOrEqual(2 * c.se + TOL);
      levels.add(k.split('|').length);
    }
    expect([...levels].sort()).toEqual([1, 2, 3, 4, 5]);
    // and the nodes each cell PRICES, pooled by the opener's strength band (top 5%, 5-20%, the rest): the opener-hand
    // association is part of the price, so every band is calibrated, not only the cell's average
    for (const band of ['0', '1', '2']) {
      let n = 0;
      let d = 0;
      let v = 0;
      for (const [k, bands] of Object.entries(PRICED)) {
        const b = bands[band];
        if (!b) continue;
        n += b.n;
        d += b.n * gap(k, b, cellEquity);
        v += (b.n * b.se) ** 2;
      }
      expect(n, band).toBeGreaterThan(5000);
      expect(Math.abs(d / n), `band ${band}`).toBeLessThanOrEqual((2 * Math.sqrt(v)) / n + TOL);
    }
  });
  it('H4 has teeth: the same check fails on card removal applied twice, on the opener-hand association left out, and on the ten-bin table', () => {
    const fails = (eq: (cell: string, cls: string) => number): number => {
      let bad = 0;
      for (const [k, c] of Object.entries(CELLS))
        if (Math.abs(gap(k, c, eq)) > 2 * c.se + TOL) bad++;
      for (const band of ['0', '1', '2']) {
        let n = 0;
        let d = 0;
        let v = 0;
        for (const [k, bands] of Object.entries(PRICED)) {
          const b = bands[band];
          if (!b) continue;
          n += b.n;
          d += b.n * gap(k, b, eq);
          v += (b.n * b.se) ** 2;
        }
        if (Math.abs(d / n) > (2 * Math.sqrt(v)) / n + TOL) bad++;
      }
      return bad;
    };
    expect(fails(cellEquity)).toBe(0);
    // (1) the Horse's cards removed twice: the table weighted by what is left after its class, then removed again
    const twice = (cell: string, cls: string) => {
      const r = reraisedOpenerClassRangeOfCell(cell, cardsOf(cls)) as Float64Array;
      const k = cardsOf(cls);
      const left = HOLDEM_CLASSES.map((x) => {
        const free = combosOfClass(x).filter(
          (c) => !k.some((h) => c.includes(`${h.rank}${h.suit[0]}`))
        ).length;
        return free / combosOfClass(x).length;
      });
      return equityVsRange(
        k,
        r.map((w, i) => w * left[i])
      ) as number;
    };
    expect(fails(twice)).toBeGreaterThan(0);
    // (2) no opener-hand association: the cell's weights alone
    const flat = (cell: string, cls: string) =>
      equityVsRange(
        cardsOf(cls),
        Float64Array.from(RERAISED_OPENER_BY_CLASS_RANGES[cell].w as number[])
      ) as number;
    expect(fails(flat)).toBeGreaterThan(0);
    // (3) the predecessor's ten strength bins at the same kind / depth / seat / size (no own stretch)
    const DEPTH_AT = [10, 20, 30, 60];
    const bins = (cell: string, cls: string) => {
      const [kind, d, seat, z] = cell.split('|');
      const m = reraisedOpenerRange(
        kind as 'raise' | 'jam',
        d === undefined ? 30 : DEPTH_AT[Number(d)],
        (seat ?? 'other') as 'sb' | 'bb' | 'other',
        z === undefined ? null : Number(z),
        null,
        null
      );
      return equityVsRange(cardsOf(cls), m!.range) as number;
    };
    expect(fails(bins)).toBeGreaterThan(0);
  });
  it('B2 / B8: the 721d1ef3 node (a limp, the raise, the limper re-raises) passes through untouched for every handed answer, unpriced; the predecessor prices it', () => {
    let predecessorPriced = 0;
    for (const cls of SAMPLE) {
      const { gs, player } = buildRaiseDefenceSpot(hand721d1ef3(comboOf(cls)));
      const handed = possibleOffAnswers(gs, player);
      const on = handed.map((d) => {
        const out = reference(d, gs, player, { [OPT]: true });
        expect(openerReraiseOfLastDecision(), cls).toBeNull();
        return out;
      });
      expect(classifyFinalStep(handed, on), cls).toBe('pass_through');
      reference(handed[0], gs, player, { [EVERY]: true });
      if (openerReraiseOfLastDecision() !== null) predecessorPriced++;
    }
    // the graded scope failure, reproduced: the every-answer option prices the limp-re-raise
    expect(predecessorPriced).toBe(SAMPLE.length);
  });
  it('B2: the 721d1ef3 node through HorseLogic.decide answers as with the option off on seeds 1, 7, 42 and fires nothing of its own', () => {
    for (const cls of SAMPLE.slice(0, 12))
      for (const seed of [1, 7, 42]) {
        const spec = hand721d1ef3(comboOf(cls));
        const off = run(spec, {}, seed);
        const on = run(spec, { [OPT]: true }, seed);
        expect([on.action, on.amount], `${cls} seed ${seed}`).toEqual([off.action, off.amount]);
        expect(on.fires.some((x) => x.startsWith(OWN))).toBe(false);
        expect(on.pend).toBeNull();
      }
  }, 300_000);
  it('B3c: aces, kings, queens and ace-king are never touched: every handed answer stands, no priced verdict, at every node', () => {
    expect([...RERAISED_OPENER_STRONG_HANDS].sort()).toEqual([...STRONG].sort());
    let nodes = 0;
    for (const [depth, opener, open, reraiser, to] of GRID)
      for (const cls of STRONG)
        for (const cards of combosOfClass(cls)) {
          const { gs, player } = buildRaiseDefenceSpot(
            reraiseSpot(depth, opener, open, reraiser, to, cards)
          );
          expect(reraisedOpenerIsStrongHand(player.cards as never), cards).toBe(true);
          const handed = possibleOffAnswers(gs, player);
          const on = handed.map((d) => {
            const out = reference(d, gs, player, { [OPT]: true });
            expect(openerReraiseOfLastDecision(), `${cards} ${depth}`).toBeNull();
            expect(openerReraiseUnpricedOfLastDecision(), `${cards} ${depth}`).toBe('strong_hand');
            return out;
          });
          expect(on, `${cards} ${depth}`).toEqual(handed);
          expect(classifyFinalStep(handed, on), `${cards} ${depth}`).toBe('pass_through');
          nodes++;
        }
    expect(nodes).toBe(GRID.length * 34);
    // every other class is not a strong hand
    for (const cls of HOLDEM_CLASSES.filter((c) => !STRONG.includes(c)))
      expect(
        reraisedOpenerIsStrongHand(
          buildRaiseDefenceSpot(reraiseSpot(30, 5, 2.2, 9, 7, comboOf(cls))).player.cards as never
        ),
        cls
      ).toBe(false);
  });
  it('B3c: through HorseLogic.decide a strong hand answers as the option-off engine on seeds 1, 7, 42 and fires only its own strong-hand receipt', () => {
    for (const [depth, opener, open, reraiser, to] of GRID)
      for (const cls of STRONG)
        for (const seed of [1, 7, 42]) {
          const spec = reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls));
          const off = run(spec, {}, seed);
          const on = run(spec, { [OPT]: true }, seed);
          expect([on.action, on.amount], `${cls} ${depth} seed ${seed}`).toEqual([
            off.action,
            off.amount,
          ]);
          expect(on.pend).toBeNull();
          expect(on.fires).toContain(`${OWN}strong_hand_seen`);
          expect(on.fires.filter((x) => x.startsWith(OWN))).toEqual([`${OWN}strong_hand_seen`]);
        }
  }, 600_000);
  it('B8: every priced node hands back ONE answer, or EVERY handed answer untouched where it stands aside; never a mix', () => {
    let one = 0;
    let aside = 0;
    for (const [depth, opener, open, reraiser, to] of GRID)
      for (const cls of [...NEAR, ...NOT_STRONG.slice(0, 14)]) {
        const { gs, player } = buildRaiseDefenceSpot(
          reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls))
        );
        const handed = possibleOffAnswers(gs, player);
        const flags: boolean[] = [];
        const on = handed.map((d) => {
          const out = reference(d, gs, player, { [OPT]: true });
          const p = openerReraiseOfLastDecision();
          expect(p?.byClass, `${cls} ${depth}`).toBe(true);
          flags.push(p?.stoodAside === true);
          // the stand-aside test is the state's: line value against the best priced value, the same for every handed answer
          const best = Math.max(0, p!.evs.call, p!.evs.all_in ?? -Infinity);
          expect(p!.stoodAside).toBe(
            p!.lineValueBB !== null && (p!.lineValueBB as number) > best + 1e-12
          );
          return out;
        });
        expect(new Set(flags).size, `${cls} ${depth}`).toBe(1);
        const verdict = classifyFinalStep(handed, on);
        expect(verdict, `${cls} ${depth}`).not.toBe('mixed');
        if (flags[0]) {
          expect(verdict).toBe('pass_through');
          aside++;
        } else {
          expect(verdict).toBe('one_answer');
          expect(['fold', 'call', 'all_in']).toContain(on[0].action);
          one++;
        }
      }
    expect(one).toBeGreaterThan(20);
    expect(aside).toBeGreaterThan(3);
  });
  it('B8: the 828881f8 node gives one answer, or every handed answer untouched, for every option-off answer it can be handed', () => {
    const { gs, player } = buildRaiseDefenceSpot(HAND_828881F8);
    const handed = possibleOffAnswers(gs, player);
    expect(
      handed.some((d) => d.action === 'raise' && (d.amount as number) < player.stack + player.bet)
    ).toBe(true);
    const on = handed.map((d) => reference(d, gs, player, { [OPT]: true }));
    expect(classifyFinalStep(handed, on)).not.toBe('mixed');
    // the first predecessor, handed the same answers, keeps the 4-bet and prices the rest: the graded B8 failure
    const pred = handed.map((d) => reference(d, gs, player, { [PRED]: true }));
    expect(classifyFinalStep(handed, pred)).toBe('mixed');
  });
  it('B8: through HorseLogic.decide a stand-aside node answers as the option-off engine on every seed; every other priced node gives one answer on seeds 1, 7, 42 and with Math.random replaced', () => {
    let aside = 0;
    let priced = 0;
    for (const [depth, opener, open, reraiser, to] of GRID)
      for (const cls of [...NEAR.slice(0, 4), ...NOT_STRONG.slice(0, 8)]) {
        const spec = reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls));
        const a = run(spec, { [OPT]: true }, 1);
        if (!a.fires.includes(`${OWN}priced_seen`)) continue;
        priced++;
        if (a.fires.includes(`${OWN}stood_aside_seen`)) {
          aside++;
          for (const seed of [1, 7, 42]) {
            const off = run(spec, {}, seed);
            const on = run(spec, { [OPT]: true }, seed);
            expect([on.action, on.amount], `${cls} ${depth} seed ${seed}`).toEqual([
              off.action,
              off.amount,
            ]);
            expect(
              on.fires.some((x) => [`${OWN}fold`, `${OWN}call`, `${OWN}all_in`].includes(x))
            ).toBe(false);
          }
          continue;
        }
        expect(a.shape).not.toBe('raise');
        for (const seed of [7, 42]) {
          const b = run(spec, { [OPT]: true }, seed);
          expect([b.action, b.amount], `${cls} ${depth} seed ${seed}`).toEqual([
            a.action,
            a.amount,
          ]);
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
    expect(priced).toBeGreaterThan(20);
    expect(aside).toBeGreaterThan(0);
  }, 600_000);
  it('off is off (absent = false); on, a changed decision is a fold, a call or an all in with its receipt, never a non-all-in raise made', () => {
    let priced = 0;
    let changed = 0;
    for (const [depth, opener, open, reraiser, to] of GRID)
      for (const cls of SAMPLE) {
        const spec = reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls));
        const absent = run(spec, {});
        const off = run(spec, { [OPT]: false });
        expect([off.action, off.amount]).toEqual([absent.action, absent.amount]);
        expect(off.fires.some((f) => f.startsWith(OWN))).toBe(false);
        expect(off.fires.some((f) => f.startsWith('holdem_tournament_opener_reraise'))).toBe(false);
        const on = run(spec, { [OPT]: true });
        // none of the predecessors' receipts with only this switch on
        expect(on.fires.some((f) => f.startsWith('holdem_tournament_opener_reraise'))).toBe(false);
        expect(on.fires.some((f) => f.startsWith(SIZE_OWN))).toBe(false);
        if (on.fires.includes(`${OWN}priced_seen`)) {
          priced++;
          expect(on.pend?.byClass).toBe(true);
          if (!on.fires.includes(`${OWN}stood_aside_seen`))
            expect(['fold', 'call', 'all_in']).toContain(on.shape);
        }
        if (on.action !== off.action || on.amount !== off.amount) {
          changed++;
          expect(['fold', 'call', 'all_in']).toContain(on.shape);
          expect(on.fires.includes(`${OWN}stood_aside_seen`)).toBe(false);
          if (on.shape === 'all_in' && to > 0)
            expect(depth).toBeLessThanOrEqual(OPENER_RERAISE_JAM_MAX_BB);
          expect(
            on.fires.some((f) => [`${OWN}fold`, `${OWN}call`, `${OWN}all_in`].includes(f))
          ).toBe(true);
        }
      }
    expect(priced).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0);
  }, 600_000);
  it('the re-raise size moves the price: the same node with a larger re-raise reads a different measured cell', () => {
    const cells = new Set<string>();
    for (const to of [5.2, 6.6, 8.4]) {
      const { gs, player } = buildRaiseDefenceSpot(reraiseSpot(35, 4, 2.2, 6, to, 'AcJc'));
      reference({ action: 'fold' }, gs, player, { [OPT]: true });
      cells.add(openerReraiseOfLastDecision()!.rangeCell);
    }
    expect(cells.size).toBe(3);
    for (const c of cells) expect(c.split('|').length).toBeGreaterThanOrEqual(4);
  });
  it("the opener's position moves the price: the same re-raise against an early and a late open reads different position cells and equities", () => {
    // dealer 7: seat 1 opens with eight players behind it, seat 6 (the cutoff) with three; the big blind re-raises both
    const early = buildRaiseDefenceSpot(reraiseSpot(30, 1, 2.2, 9, 7, 'TcTd'));
    const late = buildRaiseDefenceSpot(reraiseSpot(30, 6, 2.2, 9, 7, 'TcTd'));
    reference({ action: 'fold' }, early.gs, early.player, { [OPT]: true });
    const e = openerReraiseOfLastDecision()!;
    reference({ action: 'fold' }, late.gs, late.player, { [OPT]: true });
    const l = openerReraiseOfLastDecision()!;
    expect(e.rangeCell.split('|')).toHaveLength(5);
    expect(l.rangeCell.split('|')).toHaveLength(5);
    // exact counts: eight players behind the early open (class 7, '8 or more'), three behind the cutoff (class 2)
    expect(e.rangeCell.endsWith('|7')).toBe(true);
    expect(l.rangeCell.endsWith('|2')).toBe(true);
    // re-raisers re-raise tighter against an early open: the same hand has less equity there
    expect(e.equityCall as number).toBeLessThan(l.equityCall as number);
  });
  it('takes precedence over all three predecessors; with only a predecessor on, that predecessor answers from its own tables', () => {
    for (const [depth, opener, open, reraiser, to] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 10)) {
        const spec = reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls));
        const a = run(spec, { [OPT]: true });
        const b = run(spec, { [OPT]: true, [BY_SIZE]: true, [EVERY]: true, [PRED]: true });
        expect([b.action, b.amount]).toEqual([a.action, a.amount]);
        expect(b.fires.some((f) => f.startsWith('holdem_tournament_opener_reraise'))).toBe(false);
        expect(b.fires.some((f) => f.startsWith(SIZE_OWN))).toBe(false);
        // the by-size predecessor alone: its own tables, its own receipts, nothing of this option's
        const z = run(spec, { [BY_SIZE]: true });
        expect(z.fires.some((f) => f.startsWith(OWN))).toBe(false);
        if (z.pend) {
          expect(z.pend.bySize).toBe(true);
          expect(z.pend.byClass).toBeUndefined();
        }
        const e = run(spec, { [EVERY]: true });
        expect(e.fires.some((f) => f.startsWith(OWN))).toBe(false);
        if (e.pend) {
          expect(e.pend.bySize).toBeUndefined();
          expect(e.pend.rangeCell.split('|').length).toBeLessThanOrEqual(3);
        }
      }
  }, 300_000);
  it('leaves every other node alone: a blind facing one open decides as with the option off', () => {
    for (const depth of [10, 20, 40])
      for (const cls of SAMPLE) {
        const spec = blindSpot(depth, comboOf(cls));
        const off = run(spec, {});
        const on = run(spec, { [OPT]: true });
        expect([on.action, on.amount], `${cls} ${depth}bb`).toEqual([off.action, off.amount]);
        expect(on.fires.some((f) => f.startsWith(OWN))).toBe(false);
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
        expect(fires.some((f) => f.startsWith(OWN))).toBe(false);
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
    // H5: against the by-size predecessor at the same nodes
    const vsSize = measureRelativeCost(runAll({ [OPT]: true }), runAll({ [BY_SIZE]: true }), {
      warmupRounds: 3,
      rounds: 15,
    });
    // eslint-disable-next-line no-console
    console.log(
      `rangeclass24 cost ratio vs off ${cost.ratio.toFixed(3)}, vs the by-size predecessor ${vsSize.ratio.toFixed(3)}`
    );
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
    expect(vsSize.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});
