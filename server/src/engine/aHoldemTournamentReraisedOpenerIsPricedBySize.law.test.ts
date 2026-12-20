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
 * calculation (reraise22b/job/indep.py, which imports no engine code); a stand-aside node returns every handed answer
 * untouched; every other priced node gives one answer for every handed answer; seeds; off is off; cost.
 *
 * Bars: reraise22/BARS.md (sha256 596514fa25bc2a0197dbc17c61375ef45b075b604bf8d16fed80725edbc1bf61), reraise22/BARS-AMEND-1.md (8435d939), reraise22b/BARS-AMEND-2.md (sha256 9b9808f9f34472dee48592b52ea4aafbb9fc114ac706ff3c0d20e8038fe29698),
 * rangefix24/BARS-AMEND-3.md (proposed follow-up: the opener's position level; sha256 6d5612b6fc578fb6b148aaab41a62fc55c1980669a39ac2e82382b92f69c7c6b).
 */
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

/** The independent calculation (reraise22/job/indep.py output, generated into this file by reraise22/build/mklaw.py). */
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
const INDEP_SPOTS: IndepSpot[] = [
  {
    spot: {
      pot: 13.5,
      call: 4.5,
      e: 0.42,
      R: 0.81,
      bfc: 1.0,
      bfj: 1.0,
      jam: { f: 0.55, e: 0.38, v: 19.0, h: 23.5 },
      depth: 30,
      place: 0.3,
    },
    evs: { fold: 0.0, call: 1.6236000000000002, all_in: 6.426 },
    best: 'all_in',
    bestEv: 6.426,
    lineLow: null,
    lineValue: null,
    standsAside: false,
  },
  {
    spot: {
      pot: 12.0,
      call: 6.0,
      e: 0.8,
      R: 0.78,
      bfc: 1.0,
      bfj: 1.0,
      jam: null,
      depth: 55,
      place: 0.005,
    },
    evs: { fold: 0.0, call: 5.232000000000002, all_in: null },
    best: 'call',
    bestEv: 5.232000000000002,
    lineLow: 0.53685,
    lineValue: 6.442200000000001,
    standsAside: true,
  },
  {
    spot: {
      pot: 12.0,
      call: 6.0,
      e: 0.62,
      R: 0.78,
      bfc: 1.0,
      bfj: 1.0,
      jam: null,
      depth: 55,
      place: 0.03,
    },
    evs: { fold: 0.0, call: 2.7048000000000005, all_in: null },
    best: 'call',
    bestEv: 2.7048000000000005,
    lineLow: 0.16324,
    lineValue: 1.95888,
    standsAside: false,
  },
  {
    spot: {
      pot: 10.0,
      call: 5.0,
      e: 0.84,
      R: 0.8,
      bfc: 1.0,
      bfj: 1.0,
      jam: { f: 0.25, e: 0.82, v: 13.0, h: 18.0 },
      depth: 20,
      place: 0.005,
    },
    evs: { fold: 0.0, call: 5.080000000000001, all_in: 14.214999999999998 },
    best: 'all_in',
    bestEv: 14.214999999999998,
    lineLow: 0.76875,
    lineValue: 7.6875,
    standsAside: false,
  },
  {
    spot: {
      pot: 30.0,
      call: 12.0,
      e: 0.48,
      R: 1.0,
      bfc: 1.35,
      bfj: 1.0,
      jam: null,
      depth: 90,
      place: 0.2,
    },
    evs: { fold: 0.0, call: 5.975999999999997, all_in: null },
    best: 'call',
    bestEv: 5.975999999999997,
    lineLow: null,
    lineValue: null,
    standsAside: false,
  },
  {
    spot: {
      pot: 9.0,
      call: 3.0,
      e: 0.55,
      R: 0.9,
      bfc: 1.6,
      bfj: 1.9,
      jam: { f: 0.6, e: 0.45, v: 20.0, h: 24.0 },
      depth: 30,
      place: 0.01,
    },
    evs: { fold: 0.0, call: 2.0310000000000006, all_in: 0.5880000000000001 },
    best: 'call',
    bestEv: 2.0310000000000006,
    lineLow: 0.71284,
    lineValue: 6.41556,
    standsAside: true,
  },
];
const INDEP_CELLS: IndepCell[] = [
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|0|sb',
    firstShare: 0.20399,
    foldCell: '0|sb',
    fold: 0.01049,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|0|sb',
    firstShare: 0.20399,
    foldCell: '0|sb',
    fold: 0.01049,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|0|sb',
    firstShare: 0.20399,
    foldCell: '0|sb',
    fold: 0.01049,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|0|sb',
    firstShare: 0.20399,
    foldCell: '0|sb',
    fold: 0.01049,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|0|sb|1',
    firstShare: 0.17215,
    foldCell: '0|sb|1',
    fold: 0.01,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|0|sb|1',
    firstShare: 0.17215,
    foldCell: '0|sb|1',
    fold: 0.01,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|0|sb|1|0',
    firstShare: 0.05738,
    foldCell: '0|sb|1',
    fold: 0.01,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|0|sb|1|1',
    firstShare: 0.13948,
    foldCell: '0|sb|1',
    fold: 0.01,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|0|sb|1|2',
    firstShare: 0.1861,
    foldCell: '0|sb|1',
    fold: 0.01,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|0|sb|2',
    firstShare: 0.25073,
    foldCell: '0|sb|2',
    fold: 0.00356,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|0|sb|2',
    firstShare: 0.25073,
    foldCell: '0|sb|2',
    fold: 0.00356,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|0|sb|2',
    firstShare: 0.25073,
    foldCell: '0|sb|2',
    fold: 0.00356,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|0|sb|2|1',
    firstShare: 0.23845,
    foldCell: '0|sb|2',
    fold: 0.00356,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|0|sb|2|2',
    firstShare: 0.22588,
    foldCell: '0|sb|2',
    fold: 0.00356,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|0|bb|0',
    firstShare: 0.18332,
    foldCell: '0|bb',
    fold: 0.00256,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|0|bb|0|0',
    firstShare: 0.19607,
    foldCell: '0|bb',
    fold: 0.00256,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|0|bb|0',
    firstShare: 0.18332,
    foldCell: '0|bb',
    fold: 0.00256,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|0|bb|0',
    firstShare: 0.18332,
    foldCell: '0|bb',
    fold: 0.00256,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|0|bb|1',
    firstShare: 0.18896,
    foldCell: '0|bb|1',
    fold: 0.00023,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|0|bb|1',
    firstShare: 0.18896,
    foldCell: '0|bb|1',
    fold: 0.00023,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|0|bb|1|0',
    firstShare: 0.11948,
    foldCell: '0|bb|1',
    fold: 0.00023,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|0|bb|1|1',
    firstShare: 0.14206,
    foldCell: '0|bb|1',
    fold: 0.00023,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|0|bb|1|2',
    firstShare: 0.22978,
    foldCell: '0|bb|1',
    fold: 0.00023,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|0|bb|2',
    firstShare: 0.22137,
    foldCell: '0|bb|2',
    fold: 0.00104,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|0|bb|2',
    firstShare: 0.22137,
    foldCell: '0|bb|2',
    fold: 0.00104,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|0|bb|2|0',
    firstShare: 0.18091,
    foldCell: '0|bb|2',
    fold: 0.00104,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|0|bb|2|1',
    firstShare: 0.21516,
    foldCell: '0|bb|2',
    fold: 0.00104,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|0|bb|2|2',
    firstShare: 0.2303,
    foldCell: '0|bb|2',
    fold: 0.00104,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|0|other|0',
    firstShare: 0.20555,
    foldCell: '0|other|0',
    fold: 0.07182,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|0|other|0|0',
    firstShare: 0.13703,
    foldCell: '0|other|0',
    fold: 0.07182,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|0|other|0|1',
    firstShare: 0.16988,
    foldCell: '0|other|0',
    fold: 0.07182,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|0|other|0|2',
    firstShare: 0.22026,
    foldCell: '0|other|0',
    fold: 0.07182,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|0|other|1',
    firstShare: 0.31221,
    foldCell: '0|other|1',
    fold: 0.0091,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|0|other|1',
    firstShare: 0.31221,
    foldCell: '0|other|1',
    fold: 0.0091,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|0|other|1',
    firstShare: 0.31221,
    foldCell: '0|other|1',
    fold: 0.0091,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|0|other|1|1',
    firstShare: 0.34864,
    foldCell: '0|other|1',
    fold: 0.0091,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|0|other|1|2',
    firstShare: 0.29764,
    foldCell: '0|other|1',
    fold: 0.0091,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|0|other|2',
    firstShare: 0.28608,
    foldCell: '0|other|2',
    fold: 0.01006,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|0|other|2',
    firstShare: 0.28608,
    foldCell: '0|other|2',
    fold: 0.01006,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|0|other|2',
    firstShare: 0.28608,
    foldCell: '0|other|2',
    fold: 0.01006,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|0|other|2|1',
    firstShare: 0.23433,
    foldCell: '0|other|2',
    fold: 0.01006,
  },
  {
    kind: 'raise',
    depth: 9,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|0|other|2|2',
    firstShare: 0.36938,
    foldCell: '0|other|2',
    fold: 0.01006,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|1|sb',
    firstShare: 0.16324,
    foldCell: '1|sb',
    fold: 0.30427,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|1|sb',
    firstShare: 0.16324,
    foldCell: '1|sb',
    fold: 0.30427,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|1|sb',
    firstShare: 0.16324,
    foldCell: '1|sb',
    fold: 0.30427,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|1|sb',
    firstShare: 0.16324,
    foldCell: '1|sb',
    fold: 0.30427,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|1|sb|1',
    firstShare: 0.12972,
    foldCell: '1|sb|1',
    fold: 0.33949,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|1|sb|1',
    firstShare: 0.12972,
    foldCell: '1|sb|1',
    fold: 0.33949,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|1|sb|1|0',
    firstShare: 0.01619,
    foldCell: '1|sb|1',
    fold: 0.33949,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|1|sb|1|1',
    firstShare: 0.15408,
    foldCell: '1|sb|1',
    fold: 0.33949,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|1|sb|1|2',
    firstShare: 0.25588,
    foldCell: '1|sb|1',
    fold: 0.33949,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|1|sb|2',
    firstShare: 0.23594,
    foldCell: '1|sb|2',
    fold: 0.21529,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|1|sb|2',
    firstShare: 0.23594,
    foldCell: '1|sb|2',
    fold: 0.21529,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|1|sb|2|0',
    firstShare: 0.19527,
    foldCell: '1|sb|2',
    fold: 0.21529,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|1|sb|2|1',
    firstShare: 0.27816,
    foldCell: '1|sb|2',
    fold: 0.21529,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|1|sb|2|2',
    firstShare: 0.33579,
    foldCell: '1|sb|2',
    fold: 0.21529,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|1|bb|0',
    firstShare: 0.13655,
    foldCell: '1|bb',
    fold: 0.3118,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|1|bb|0|0',
    firstShare: 0.12975,
    foldCell: '1|bb',
    fold: 0.3118,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|1|bb|0',
    firstShare: 0.13655,
    foldCell: '1|bb',
    fold: 0.3118,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|1|bb|0',
    firstShare: 0.13655,
    foldCell: '1|bb',
    fold: 0.3118,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|1|bb|1',
    firstShare: 0.14037,
    foldCell: '1|bb|1',
    fold: 0.32837,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|1|bb|1',
    firstShare: 0.14037,
    foldCell: '1|bb|1',
    fold: 0.32837,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|1|bb|1|0',
    firstShare: 0.02711,
    foldCell: '1|bb|1',
    fold: 0.32837,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|1|bb|1|1',
    firstShare: 0.11176,
    foldCell: '1|bb|1',
    fold: 0.32837,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|1|bb|1|2',
    firstShare: 0.22641,
    foldCell: '1|bb|1',
    fold: 0.32837,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|1|bb|2',
    firstShare: 0.23049,
    foldCell: '1|bb|2',
    fold: 0.23955,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|1|bb|2',
    firstShare: 0.23049,
    foldCell: '1|bb|2',
    fold: 0.23955,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|1|bb|2|0',
    firstShare: 0.20437,
    foldCell: '1|bb|2',
    fold: 0.23955,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|1|bb|2|1',
    firstShare: 0.25859,
    foldCell: '1|bb|2',
    fold: 0.23955,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|1|bb|2|2',
    firstShare: 0.30126,
    foldCell: '1|bb|2',
    fold: 0.23955,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|1|other|0',
    firstShare: 0.19867,
    foldCell: '1|other|0',
    fold: 0.44495,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|1|other|0|0',
    firstShare: 0.03046,
    foldCell: '1|other|0',
    fold: 0.44495,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|1|other|0|1',
    firstShare: 0.15982,
    foldCell: '1|other|0',
    fold: 0.44495,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|1|other|0|2',
    firstShare: 0.23755,
    foldCell: '1|other|0',
    fold: 0.44495,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|1|other|1',
    firstShare: 0.30126,
    foldCell: '1|other|1',
    fold: 0.16846,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|1|other|1',
    firstShare: 0.30126,
    foldCell: '1|other|1',
    fold: 0.16846,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|1|other|1|0',
    firstShare: 0.20405,
    foldCell: '1|other|1',
    fold: 0.16846,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|1|other|1|1',
    firstShare: 0.31084,
    foldCell: '1|other|1',
    fold: 0.16846,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|1|other|1|2',
    firstShare: 0.29911,
    foldCell: '1|other|1',
    fold: 0.16846,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|1|other|2',
    firstShare: 0.3356,
    foldCell: '1|other|2',
    fold: 0.13607,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|1|other|2',
    firstShare: 0.3356,
    foldCell: '1|other|2',
    fold: 0.13607,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|1|other|2|0',
    firstShare: 0.21332,
    foldCell: '1|other|2',
    fold: 0.13607,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|1|other|2|1',
    firstShare: 0.30207,
    foldCell: '1|other|2',
    fold: 0.13607,
  },
  {
    kind: 'raise',
    depth: 20,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|1|other|2|2',
    firstShare: 0.47849,
    foldCell: '1|other|2',
    fold: 0.13607,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|2|sb',
    firstShare: 0.19034,
    foldCell: '2|sb',
    fold: 0.67305,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|2|sb',
    firstShare: 0.19034,
    foldCell: '2|sb',
    fold: 0.67305,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|2|sb',
    firstShare: 0.19034,
    foldCell: '2|sb',
    fold: 0.67305,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|2|sb',
    firstShare: 0.19034,
    foldCell: '2|sb',
    fold: 0.67305,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|2|sb|1',
    firstShare: 0.1331,
    foldCell: '2|sb|1',
    fold: 0.71881,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|2|sb|1',
    firstShare: 0.1331,
    foldCell: '2|sb|1',
    fold: 0.71881,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|2|sb|1|0',
    firstShare: 0.03014,
    foldCell: '2|sb|1',
    fold: 0.71881,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|2|sb|1|1',
    firstShare: 0.18969,
    foldCell: '2|sb|1',
    fold: 0.71881,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|2|sb|1|2',
    firstShare: 0.3905,
    foldCell: '2|sb|1',
    fold: 0.71881,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|2|sb|2',
    firstShare: 0.27229,
    foldCell: '2|sb|2',
    fold: 0.60959,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|2|sb|2',
    firstShare: 0.27229,
    foldCell: '2|sb|2',
    fold: 0.60959,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|2|sb|2|0',
    firstShare: 0.2386,
    foldCell: '2|sb|2',
    fold: 0.60959,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|2|sb|2|1',
    firstShare: 0.33698,
    foldCell: '2|sb|2',
    fold: 0.60959,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|2|sb|2|2',
    firstShare: 0.37381,
    foldCell: '2|sb|2',
    fold: 0.60959,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|2|bb|0',
    firstShare: 0.18158,
    foldCell: '2|bb|0',
    fold: 0.76102,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|2|bb|0|0',
    firstShare: 0.18122,
    foldCell: '2|bb|0',
    fold: 0.76102,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|2|bb|0',
    firstShare: 0.18158,
    foldCell: '2|bb|0',
    fold: 0.76102,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|2|bb|0',
    firstShare: 0.18158,
    foldCell: '2|bb|0',
    fold: 0.76102,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|2|bb|1',
    firstShare: 0.17298,
    foldCell: '2|bb|1',
    fold: 0.70737,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|2|bb|1',
    firstShare: 0.17298,
    foldCell: '2|bb|1',
    fold: 0.70737,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|2|bb|1|0',
    firstShare: 0.05738,
    foldCell: '2|bb|1',
    fold: 0.70737,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|2|bb|1|1',
    firstShare: 0.24966,
    foldCell: '2|bb|1',
    fold: 0.70737,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|2|bb|1|2',
    firstShare: 0.37277,
    foldCell: '2|bb|1',
    fold: 0.70737,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|2|bb|2',
    firstShare: 0.26197,
    foldCell: '2|bb|2',
    fold: 0.63281,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|2|bb|2',
    firstShare: 0.26197,
    foldCell: '2|bb|2',
    fold: 0.63281,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|2|bb|2|0',
    firstShare: 0.2339,
    foldCell: '2|bb|2',
    fold: 0.63281,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|2|bb|2|1',
    firstShare: 0.30264,
    foldCell: '2|bb|2',
    fold: 0.63281,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|2|bb|2|2',
    firstShare: 0.34508,
    foldCell: '2|bb|2',
    fold: 0.63281,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|2|other|0',
    firstShare: 0.30849,
    foldCell: '2|other|0',
    fold: 0.52544,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|2|other|0|0',
    firstShare: 0.07185,
    foldCell: '2|other|0',
    fold: 0.52544,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|2|other|0|1',
    firstShare: 0.24256,
    foldCell: '2|other|0',
    fold: 0.52544,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|2|other|0|2',
    firstShare: 0.48534,
    foldCell: '2|other|0',
    fold: 0.52544,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|2|other|1',
    firstShare: 0.42699,
    foldCell: '2|other|1',
    fold: 0.46857,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|2|other|1',
    firstShare: 0.42699,
    foldCell: '2|other|1',
    fold: 0.46857,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|2|other|1|0',
    firstShare: 0.27586,
    foldCell: '2|other|1',
    fold: 0.46857,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|2|other|1|1',
    firstShare: 0.33816,
    foldCell: '2|other|1',
    fold: 0.46857,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|2|other|1|2',
    firstShare: 0.53808,
    foldCell: '2|other|1',
    fold: 0.46857,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|2|other|2',
    firstShare: 0.46804,
    foldCell: '2|other|2',
    fold: 0.36683,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|2|other|2',
    firstShare: 0.46804,
    foldCell: '2|other|2',
    fold: 0.36683,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|2|other|2',
    firstShare: 0.46804,
    foldCell: '2|other|2',
    fold: 0.36683,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|2|other|2|1',
    firstShare: 0.40616,
    foldCell: '2|other|2',
    fold: 0.36683,
  },
  {
    kind: 'raise',
    depth: 32,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|2|other|2|2',
    firstShare: 0.49132,
    foldCell: '2|other|2',
    fold: 0.36683,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|3|sb',
    firstShare: 0.17906,
    foldCell: '3|sb',
    fold: 0.86798,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|3|sb',
    firstShare: 0.17906,
    foldCell: '3|sb',
    fold: 0.86798,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|3|sb',
    firstShare: 0.17906,
    foldCell: '3|sb',
    fold: 0.86798,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|3|sb',
    firstShare: 0.17906,
    foldCell: '3|sb',
    fold: 0.86798,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|3|sb|1',
    firstShare: 0.20094,
    foldCell: '3|sb',
    fold: 0.86798,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|3|sb|1',
    firstShare: 0.20094,
    foldCell: '3|sb',
    fold: 0.86798,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|3|sb|1|0',
    firstShare: 0.07871,
    foldCell: '3|sb',
    fold: 0.86798,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|3|sb|1|1',
    firstShare: 0.17342,
    foldCell: '3|sb',
    fold: 0.86798,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|3|sb|1|2',
    firstShare: 0.36999,
    foldCell: '3|sb',
    fold: 0.86798,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|3|sb|2',
    firstShare: 0.1718,
    foldCell: '3|sb|2',
    fold: 0.92086,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|3|sb|2',
    firstShare: 0.1718,
    foldCell: '3|sb|2',
    fold: 0.92086,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|3|sb|2|0',
    firstShare: 0.11789,
    foldCell: '3|sb|2',
    fold: 0.92086,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|3|sb|2|1',
    firstShare: 0.23678,
    foldCell: '3|sb|2',
    fold: 0.92086,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'sb',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|3|sb|2|2',
    firstShare: 0.33178,
    foldCell: '3|sb|2',
    fold: 0.92086,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|3|bb|0',
    firstShare: 0.2545,
    foldCell: '3|bb',
    fold: 0.84909,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|3|bb|0|0',
    firstShare: 0.26552,
    foldCell: '3|bb',
    fold: 0.84909,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|3|bb|0',
    firstShare: 0.2545,
    foldCell: '3|bb',
    fold: 0.84909,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|3|bb|0',
    firstShare: 0.2545,
    foldCell: '3|bb',
    fold: 0.84909,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|3|bb|1',
    firstShare: 0.18374,
    foldCell: '3|bb|1',
    fold: 0.84793,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|3|bb|1',
    firstShare: 0.18374,
    foldCell: '3|bb|1',
    fold: 0.84793,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|3|bb|1|0',
    firstShare: 0.14522,
    foldCell: '3|bb|1',
    fold: 0.84793,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|3|bb|1|1',
    firstShare: 0.20026,
    foldCell: '3|bb|1',
    fold: 0.84793,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|3|bb|1|2',
    firstShare: 0.32928,
    foldCell: '3|bb|1',
    fold: 0.84793,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|3|bb|2',
    firstShare: 0.19515,
    foldCell: '3|bb|2',
    fold: 0.88105,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|3|bb|2',
    firstShare: 0.19515,
    foldCell: '3|bb|2',
    fold: 0.88105,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|3|bb|2|0',
    firstShare: 0.11523,
    foldCell: '3|bb|2',
    fold: 0.88105,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|3|bb|2|1',
    firstShare: 0.26958,
    foldCell: '3|bb|2',
    fold: 0.88105,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'bb',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|3|bb|2|2',
    firstShare: 0.34624,
    foldCell: '3|bb|2',
    fold: 0.88105,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: null,
    position: null,
    rangeCell: 'raise|3|other|0',
    firstShare: 0.26769,
    foldCell: '3|other',
    fold: 0.68658,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 2,
    position: 0,
    rangeCell: 'raise|3|other|0|0',
    firstShare: 0.2059,
    foldCell: '3|other',
    fold: 0.68658,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 5,
    position: 1,
    rangeCell: 'raise|3|other|0|1',
    firstShare: 0.27648,
    foldCell: '3|other',
    fold: 0.68658,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 2.2,
    size: 0,
    acted: 7,
    position: 2,
    rangeCell: 'raise|3|other|0|2',
    firstShare: 0.33989,
    foldCell: '3|other',
    fold: 0.68658,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 2.6,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|3|other|1',
    firstShare: 0.34081,
    foldCell: '3|other',
    fold: 0.68658,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: null,
    position: null,
    rangeCell: 'raise|3|other|1',
    firstShare: 0.34081,
    foldCell: '3|other',
    fold: 0.68658,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 2,
    position: 0,
    rangeCell: 'raise|3|other|1|0',
    firstShare: 0.1715,
    foldCell: '3|other',
    fold: 0.68658,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 5,
    position: 1,
    rangeCell: 'raise|3|other|1|1',
    firstShare: 0.3121,
    foldCell: '3|other',
    fold: 0.68658,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 3.0,
    size: 1,
    acted: 7,
    position: 2,
    rangeCell: 'raise|3|other|1|2',
    firstShare: 0.47246,
    foldCell: '3|other',
    fold: 0.68658,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 3.4,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|3|other|2',
    firstShare: 0.4782,
    foldCell: '3|other|2',
    fold: 0.68191,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: null,
    position: null,
    rangeCell: 'raise|3|other|2',
    firstShare: 0.4782,
    foldCell: '3|other|2',
    fold: 0.68191,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 2,
    position: 0,
    rangeCell: 'raise|3|other|2',
    firstShare: 0.4782,
    foldCell: '3|other|2',
    fold: 0.68191,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 5,
    position: 1,
    rangeCell: 'raise|3|other|2|1',
    firstShare: 0.38802,
    foldCell: '3|other|2',
    fold: 0.68191,
  },
  {
    kind: 'raise',
    depth: 60,
    seat: 'other',
    ratio: 5.0,
    size: 2,
    acted: 7,
    position: 2,
    rangeCell: 'raise|3|other|2|2',
    firstShare: 0.48822,
    foldCell: '3|other|2',
    fold: 0.68191,
  },
  {
    kind: 'jam',
    depth: 9,
    seat: 'sb',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam|0|sb',
    firstShare: 0.21655,
  },
  {
    kind: 'jam',
    depth: 9,
    seat: 'bb',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam|0|bb',
    firstShare: 0.20412,
  },
  {
    kind: 'jam',
    depth: 9,
    seat: 'other',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam|0|other',
    firstShare: 0.25907,
  },
  {
    kind: 'jam',
    depth: 20,
    seat: 'sb',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam|1|sb',
    firstShare: 0.19203,
  },
  {
    kind: 'jam',
    depth: 20,
    seat: 'bb',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam|1|bb',
    firstShare: 0.18959,
  },
  {
    kind: 'jam',
    depth: 20,
    seat: 'other',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam|1|other',
    firstShare: 0.22695,
  },
  {
    kind: 'jam',
    depth: 32,
    seat: 'sb',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam|2',
    firstShare: 0.31845,
  },
  {
    kind: 'jam',
    depth: 32,
    seat: 'bb',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam|2',
    firstShare: 0.31845,
  },
  {
    kind: 'jam',
    depth: 32,
    seat: 'other',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam|2|other',
    firstShare: 0.36373,
  },
  {
    kind: 'jam',
    depth: 60,
    seat: 'sb',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam',
    firstShare: 0.22365,
  },
  {
    kind: 'jam',
    depth: 60,
    seat: 'bb',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam',
    firstShare: 0.22365,
  },
  {
    kind: 'jam',
    depth: 60,
    seat: 'other',
    ratio: null,
    size: null,
    acted: null,
    position: null,
    rangeCell: 'jam',
    firstShare: 0.22365,
  },
];
const INDEP_REALISATION: Array<{ ip: boolean; spr: number; cell: string; r: number }> = [
  { ip: true, spr: 0.4, cell: 'ip|0', r: 0.82438 },
  { ip: true, spr: 1.5, cell: 'ip|1', r: 0.83434 },
  { ip: true, spr: 2.0, cell: 'ip|1', r: 0.83434 },
  { ip: true, spr: 4.0, cell: 'ip|2', r: 0.8063 },
  { ip: true, spr: 9.0, cell: 'ip', r: 0.87156 },
  { ip: false, spr: 0.4, cell: 'oop|0', r: 0.74217 },
  { ip: false, spr: 1.5, cell: 'oop|1', r: 0.65897 },
  { ip: false, spr: 2.0, cell: 'oop|1', r: 0.65897 },
  { ip: false, spr: 4.0, cell: 'oop|2', r: 0.81192 },
  { ip: false, spr: 9.0, cell: 'oop', r: 0.73231 },
];
const INDEP_LINES: Array<{ depth: number; place: number; low: number | null }> = [
  { depth: 10, place: 0.005, low: null },
  { depth: 10, place: 0.03, low: null },
  { depth: 10, place: 0.07, low: null },
  { depth: 10, place: 0.3, low: null },
  { depth: 20, place: 0.005, low: 0.76875 },
  { depth: 20, place: 0.03, low: 0.63937 },
  { depth: 20, place: 0.07, low: null },
  { depth: 20, place: 0.3, low: null },
  { depth: 30, place: 0.005, low: 0.71284 },
  { depth: 30, place: 0.03, low: 0.19808 },
  { depth: 30, place: 0.07, low: null },
  { depth: 30, place: 0.3, low: null },
  { depth: 55, place: 0.005, low: 0.53685 },
  { depth: 55, place: 0.03, low: 0.16324 },
  { depth: 55, place: 0.07, low: null },
  { depth: 55, place: 0.3, low: null },
  { depth: 69.9, place: 0.005, low: 0.53685 },
  { depth: 69.9, place: 0.03, low: 0.16324 },
  { depth: 69.9, place: 0.07, low: null },
  { depth: 69.9, place: 0.3, low: null },
  { depth: 70, place: 0.005, low: 0.54042 },
  { depth: 70, place: 0.03, low: null },
  { depth: 70, place: 0.07, low: null },
  { depth: 70, place: 0.3, low: null },
  { depth: 120, place: 0.005, low: 0.54042 },
  { depth: 120, place: 0.03, low: null },
  { depth: 120, place: 0.07, low: null },
  { depth: 120, place: 0.3, low: null },
];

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
  it('B1: fold / call / all in, the best action and the stand-aside test equal the independent calculation (reraise22b/job/indep.py)', () => {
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
