/**
 * LAW: THE RE-RAISED OPENER IS PRICED BY THE RE-RAISE SIZE ON THE EXACT LINE (holdemTournamentReraisedOpenerIsPricedBySize,
 * default OFF; lead-23 worker reraise22, 2026-12-18, finished by lead-24 worker reraise22b, 2026-12-20;
 * HorseHoldemTournamentOpenerReraise.ts with
 * HorseHoldemTournamentReraisedOpener.data.ts, wired in HorseLogic.holdemOpenerReraiseFinal).
 *
 * Why: the predecessor holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer was graded once (Dec 17 hands): chips
 * +1.287 +/- 0.216 bb per changed decision (n 3,074), Evidence NOT MET on scope (hand 721d1ef3 seat 3: a limper's
 * re-raise of the Horse's isolation raise was priced, because preflopRoles keys roles by seat and the limp was
 * overwritten) and on the realisation bar (-0.849 +/- 0.617 bb; the range was not keyed on the re-raise size and the low
 * stack-to-pot realisation cells counted calls that end the betting). It also replaced the engine's deep 4-bets with a
 * call at -6.1 +/- 2.2 bb each (n 182, two days): this option never touches aces, kings, queens or ace-king (no priced
 * verdict, the handed answer stands for every handed answer).
 *
 * The law: the exact public line (reraisedOpenerExactLine) and the 721d1ef3 node passing through untouched while the
 * predecessor prices it; the size class, the cell every table reads and the stand-aside test equal an independent
 * calculation (rangefix24/job/indep.py, which imports no engine code); a stand-aside node returns every handed answer
 * untouched; every other priced node gives one answer for every handed answer; seeds; off is off; cost.
 *
 * Bars: reraise22/BARS.md (sha256 596514fa25bc2a0197dbc17c61375ef45b075b604bf8d16fed80725edbc1bf61), reraise22/BARS-AMEND-1.md (8435d939), reraise22b/BARS-AMEND-2.md (sha256 9b9808f9f34472dee48592b52ea4aafbb9fc114ac706ff3c0d20e8038fe29698),
 * rangefix24/BARS-AMEND-3.md (proposed follow-up: the opener's position level; sha256 6d5612b6fc578fb6b148aaab41a62fc55c1980669a39ac2e82382b92f69c7c6b).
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
import {
  OPENER_RERAISE_JAM_MAX_BB,
  RERAISED_OPENER_BY_SIZE_OPTION,
  holdemOpenerReraiseReference,
  openerReraiseBest,
  openerReraiseEvs,
  openerReraiseOfLastDecision,
  openerReraiseUnpricedOfLastDecision,
  RERAISED_OPENER_STRONG_HANDS,
  reraisedOpenerIsStrongHand,
  reraisedOpenerExactLine,
  reraisedOpenerFoldToJam,
  reraisedOpenerFourBetLine,
  reraisedOpenerPositionClass,
  reraisedOpenerRangeCell,
  reraisedOpenerRealisation,
  reraisedOpenerSizeClass,
} from './HorseHoldemTournamentOpenerReraise.js';
import { RERAISED_OPENER_RANGES } from './HorseHoldemTournamentReraisedOpener.data.js';
import INDEP from './aHoldemTournamentReraisedOpenerIsPricedBySize.indep.json';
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
import type { SeatPlayer } from '../types.js';

const OPT = 'holdemTournamentReraisedOpenerIsPricedBySize';
const EVERY = 'holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer';
const PRED = 'holdemTournamentOpenerFacingReraiseIsPriced';
const OWN = 'holdem_tournament_reraised_opener_';
const BB = 100;
const DECISION_TIME_MS = 1795000000000;
let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

/** The independent calculation (rangefix24/job/indep.py output, held in the sibling .indep.json; not real hands). */
interface IndepSpot {
  spot: {
    pot: number;
    call: number;
    e: number;
    R: number;
    bfc: number;
    bfj: number;
    jam: { f: number; e: number; v: number; h: number } | null;
    depth: number;
    place: number;
  };
  evs: { fold: number; call: number; all_in: number | null };
  best: 'fold' | 'call' | 'all_in';
  bestEv: number;
  lineLow: number | null;
  lineValue: number | null;
  standsAside: boolean;
}
interface IndepCell {
  kind: 'raise' | 'jam';
  depth: number;
  seat: 'sb' | 'bb' | 'other';
  ratio: number | null;
  size: number | null;
  /** Players who acted after the open (folds and the re-raise); null: not given (the size cell or above). */
  acted: number | null;
  position: number | null;
  rangeCell: string;
  firstShare: number;
  foldCell?: string;
  fold?: number;
}
const INDEP_SPOTS = INDEP.spots as IndepSpot[];
const INDEP_CELLS = INDEP.cells as IndepCell[];
const INDEP_REALISATION = INDEP.realisation as Array<{
  ip: boolean;
  spr: number;
  cell: string;
  r: number;
}>;
const INDEP_LINES = INDEP.lines as Array<{ depth: number; place: number; low: number | null }>;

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

describe('the re-raised opener is priced by the re-raise size on the exact line (holdemTournamentReraisedOpenerIsPricedBySize)', () => {
  it('ships dark, with its own receipts and its cost law', () => {
    expect(RERAISED_OPENER_BY_SIZE_OPTION).toBe(OPT);
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const k of [`${OWN}fold`, `${OWN}call`, `${OWN}all_in`])
      expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[k]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentReraisedOpenerIsPricedBySize.law.test.ts'
    );
  });
  it('B2: the node is the exact public line (folds, the one raise, folds, one re-raise, folds)', () => {
    const f = (seat: number) => ({ seat, action: 'fold', amount: 0 });
    const clean = [
      { seat: 1, action: 'small_blind', amount: 50 },
      { seat: 2, action: 'big_blind', amount: 100 },
      f(3),
      { seat: 4, action: 'raise', amount: 220 },
      f(5),
      { seat: 6, action: 'raise', amount: 700 },
      f(1),
      f(2),
    ];
    expect(reraisedOpenerExactLine(clean, 4, 100)).toEqual({
      openTo: 220,
      reraiseTo: 700,
      reraiserSeat: 6,
      actedAfterOpen: 4,
    });
    const jam = [
      f(3),
      { seat: 4, action: 'raise', amount: 220 },
      { seat: 6, action: 'all_in', amount: 1500 },
    ];
    expect(reraisedOpenerExactLine(jam, 4, 100)?.reraiseTo).toBe(1500);
    // the limper re-raises (hand 721d1ef3): his limp is a voluntary action before the Horse's raise
    const limpReraise = [
      { seat: 6, action: 'call', amount: 100 },
      f(7),
      { seat: 4, action: 'raise', amount: 380 },
      f(5),
      { seat: 6, action: 'raise', amount: 1200 },
    ];
    expect(reraisedOpenerExactLine(limpReraise, 4, 100)).toBeNull();
    // a limper who folds, a cold call of the re-raise, a call of the open, a third raise, an all in that is a call,
    // somebody else's open, no re-raise at all
    const others = [
      [
        { seat: 3, action: 'call', amount: 100 },
        { seat: 4, action: 'raise', amount: 380 },
        f(3),
        { seat: 6, action: 'raise', amount: 1200 },
      ],
      [
        { seat: 4, action: 'raise', amount: 220 },
        { seat: 6, action: 'raise', amount: 700 },
        { seat: 7, action: 'call', amount: 700 },
      ],
      [
        { seat: 4, action: 'raise', amount: 220 },
        { seat: 5, action: 'call', amount: 220 },
        { seat: 6, action: 'raise', amount: 900 },
      ],
      [
        { seat: 4, action: 'raise', amount: 220 },
        { seat: 6, action: 'raise', amount: 700 },
        { seat: 7, action: 'raise', amount: 1800 },
      ],
      [
        { seat: 4, action: 'raise', amount: 220 },
        { seat: 6, action: 'all_in', amount: 180 },
      ],
      [
        { seat: 3, action: 'raise', amount: 220 },
        { seat: 6, action: 'raise', amount: 700 },
      ],
      [{ seat: 4, action: 'raise', amount: 220 }, f(5)],
    ];
    for (const h of others)
      expect(reraisedOpenerExactLine(h, 4, 100), JSON.stringify(h)).toBeNull();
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
  it('B1: fold / call / all in, the best action and the stand-aside test equal the independent calculation (rangefix24/job/indep.py)', () => {
    let aside = 0;
    for (const s of INDEP_SPOTS) {
      const evs = openerReraiseEvs({
        potBB: s.spot.pot,
        callBB: s.spot.call,
        equityCall: s.spot.e,
        realisation: s.spot.R,
        bubbleCall: s.spot.bfc,
        bubbleJam: s.spot.bfj,
        jam: s.spot.jam
          ? {
              fold: s.spot.jam.f,
              equity: s.spot.jam.e,
              villainAddBB: s.spot.jam.v,
              heroAddBB: s.spot.jam.h,
            }
          : null,
      });
      expect(Math.abs(evs.call - s.evs.call)).toBeLessThan(1e-9);
      if (s.evs.all_in === null) expect(evs.all_in).toBeNull();
      else expect(Math.abs((evs.all_in as number) - s.evs.all_in)).toBeLessThan(1e-9);
      const best = openerReraiseBest(evs);
      expect(best).toBe(s.best);
      const bestEv = best === 'fold' ? 0 : best === 'call' ? evs.call : (evs.all_in as number);
      const line = reraisedOpenerFourBetLine(s.spot.depth, s.spot.place);
      expect(line === null ? null : line.low).toBe(s.lineLow);
      const stands = line !== null && line.low * s.spot.pot > bestEv + 1e-12;
      expect(stands).toBe(s.standsAside);
      if (stands) aside++;
    }
    expect(aside).toBeGreaterThan(0);
    expect(aside).toBeLessThan(INDEP_SPOTS.length);
  });
  it('B1: the size class and the cell every table reads equal the independent calculation', () => {
    expect(reraisedOpenerSizeClass(220, 220 * 2.59)).toBe(0);
    expect(reraisedOpenerSizeClass(100, 260)).toBe(1);
    expect(reraisedOpenerSizeClass(100, 339)).toBe(1);
    expect(reraisedOpenerSizeClass(100, 340)).toBe(2);
    expect(reraisedOpenerSizeClass(0, 340)).toBeNull();
    expect(reraisedOpenerPositionClass(1)).toBe(0);
    expect(reraisedOpenerPositionClass(3)).toBe(0);
    expect(reraisedOpenerPositionClass(4)).toBe(1);
    expect(reraisedOpenerPositionClass(5)).toBe(1);
    expect(reraisedOpenerPositionClass(6)).toBe(2);
    expect(reraisedOpenerPositionClass(8)).toBe(2);
    expect(reraisedOpenerPositionClass(0)).toBeNull();
    let sized = 0;
    let positioned = 0;
    for (const c of INDEP_CELLS) {
      const size = c.ratio === null ? null : reraisedOpenerSizeClass(100, 100 * c.ratio);
      expect(size).toBe(c.size);
      const position = c.acted === null ? null : reraisedOpenerPositionClass(c.acted);
      expect(position).toBe(c.position);
      const cell = reraisedOpenerRangeCell(c.kind, c.depth, c.seat, size, position);
      expect(cell, JSON.stringify(c)).toBe(c.rangeCell);
      expect(Math.abs(RERAISED_OPENER_RANGES[cell].shares[0] - c.firstShare)).toBeLessThan(2e-5);
      if (cell.split('|').length >= 4) sized++;
      if (cell.split('|').length === 5) positioned++;
      if (c.kind === 'raise') {
        const fj = reraisedOpenerFoldToJam(c.depth, c.seat, size);
        expect(fj.cell).toBe(c.foldCell);
        expect(fj.fold).toBe(c.fold);
      }
    }
    expect(sized).toBeGreaterThan(20);
    expect(positioned).toBeGreaterThan(20);
    for (const r of INDEP_REALISATION) {
      const got = reraisedOpenerRealisation(r.ip, r.spr);
      expect(got.cell).toBe(r.cell);
      expect(got.r).toBe(r.r);
    }
    for (const l of INDEP_LINES) {
      const got = reraisedOpenerFourBetLine(l.depth, l.place);
      expect(got === null ? null : got.low, JSON.stringify(l)).toBe(l.low);
    }
  });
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
          expect(p?.bySize, `${cls} ${depth}`).toBe(true);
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
        if (on.fires.includes(`${OWN}priced_seen`)) {
          priced++;
          expect(on.pend?.bySize).toBe(true);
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
    expect(e.rangeCell.endsWith('|2')).toBe(true);
    expect(l.rangeCell.endsWith('|0')).toBe(true);
    // re-raisers re-raise tighter against an early open: the same hand has less equity there
    expect(e.equityCall as number).toBeLessThan(l.equityCall as number);
  });
  it('takes precedence over both predecessors; with only a predecessor on, that predecessor answers from its own tables', () => {
    for (const [depth, opener, open, reraiser, to] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 10)) {
        const spec = reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls));
        const a = run(spec, { [OPT]: true });
        const b = run(spec, { [OPT]: true, [EVERY]: true, [PRED]: true });
        expect([b.action, b.amount]).toEqual([a.action, a.amount]);
        expect(b.fires.some((f) => f.startsWith('holdem_tournament_opener_reraise'))).toBe(false);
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
    // eslint-disable-next-line no-console
    console.log(`reraise22 cost ratio ${cost.ratio.toFixed(3)}`);
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});
