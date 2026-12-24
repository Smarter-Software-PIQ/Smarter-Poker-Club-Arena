/**
 * THE HEADS-UP SMALL BLIND'S FIRST-IN DECISION IS PRICED (two options, both default OFF; PLO lane worker spins27, 2026-12-23;
 * root cause: docs/horse-root-causes.d/a-test-grid-edge-became-a-fold-line.md).
 *
 * omahaTournamentHeadsUpFirstInFoldIsPriced. Under 20 big blinds HorseOmahaTournamentFirstIn plays every folded hand of the
 * heads-up small blind; from 20 the engine's fold stands, so the fold share jumps from 1-9% to 44-57%. 20 was the last depth
 * of the grid that rule was tested on, with one size (the pot), not a depth where playing stops paying. On 1,156 stored
 * folds at 20 to 60 big blinds, the same hand raised to TWO big blinds and played out is worth +0.39 +/- 0.05 bb against
 * the answers people give, +0.76 +/- 0.04 against the engine's own and +0.06 +/- 0.05 against a big blind that folds one
 * hand in ten and re-raises its top 40%; it does not fall with depth. The pot raise loses to that last one (-0.23).
 *
 * holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate. The shove chart's caller is the equilibrium one. People
 * call a first-in shove heads-up in Spins at 10 to 15 big blinds 45% +/- 4% of the time. A shove whose exact price against
 * that caller is below the fold becomes the small open; every other shove stands.
 *
 * Pure: no clock, no random draw, no identity, no card but the deciding Horse's own.
 */
import type { Card } from '../types.js';
import { holdemTopRange } from './HorseHoldemTournamentAllInCall.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';

export const OMAHA_HU_FIRST_IN_OPTION = 'omahaTournamentHeadsUpFirstInFoldIsPriced' as const;
export const HOLDEM_HU_OPEN_SHOVE_OPTION =
  'holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate' as const;

/**
 * The value of the raise to two big blinds over the fold, in big blinds, against people's measured answers: the value of
 * each game at the 30th percentile of its hands, its standard error, and the slope in the hand's percentile. The price
 * reads the value one standard error down. Evaluated from 20 to 60 big blinds effective: nothing is said outside.
 */
export const OMAHA_HU_FIRST_IN_PRICE = {
  raiseToBB: 2,
  overBB: 20,
  maxBB: 60,
  atPercentile: 0.3,
  perPercentile: 0.309,
  byHoleCount: {
    4: { value: 0.462, se: 0.079 },
    5: { value: 0.374, se: 0.062 },
    6: { value: 0.296, se: 0.075 },
  } as Readonly<Record<number, { readonly value: number; readonly se: number }>>,
} as const;

/** The price of the raise to two big blinds over the fold (big blinds); null where it was not evaluated. */
export function omahaHeadsUpFirstInRaisePrice(args: {
  holeCount: number;
  percentile: number;
  effectiveBB: number;
}): number | null {
  const p = OMAHA_HU_FIRST_IN_PRICE;
  const game = p.byHoleCount[args.holeCount];
  if (!game || !Number.isFinite(args.percentile)) return null;
  if (!(args.effectiveBB > p.overBB) || !(args.effectiveBB <= p.maxBB)) return null;
  return game.value - game.se + p.perPercentile * (args.percentile - p.atPercentile);
}

/** How often people call a first-in shove of the small blind heads-up: format and effective depth [from, to). */
export interface OpenShoveCallCell {
  readonly format: string;
  readonly fromBB: number;
  readonly toBB: number;
  readonly rate: number;
  readonly se: number;
  /** answers and people behind the rate; a cell needs 30 answers */
  readonly n: number;
  readonly people: number;
}
/** Public answers of people, Nov 1 - Dec 22 2026, nobody weighing more than a third of a cell. */
export const HOLDEM_HU_OPEN_SHOVE_CALL_CELLS: readonly OpenShoveCallCell[] = [
  { format: 'spin', fromBB: 10, toBB: 15, rate: 0.45, se: 0.04, n: 99, people: 14 },
  { format: 'hu_sng', fromBB: 6, toBB: 10, rate: 0.46, se: 0.06, n: 54, people: 18 },
  { format: 'hu_sng', fromBB: 10, toBB: 15, rate: 0.38, se: 0.05, n: 61, people: 12 },
];
/** The small open a losing shove becomes: the size the Horses open heads-up and people's answers were measured at. */
export const HOLDEM_HU_SMALL_OPEN_BB = 2.1;

export function holdemHeadsUpOpenShoveCallCell(
  format: string | null | undefined,
  effectiveBB: number
): OpenShoveCallCell | null {
  return (
    HOLDEM_HU_OPEN_SHOVE_CALL_CELLS.find(
      (c) => c.format === format && effectiveBB >= c.fromBB && effectiveBB < c.toBB
    ) ?? null
  );
}

/**
 * The first-in shove over the fold, in chips: the pot when he folds; when he calls, the equity against the hands he calls
 * with (the top `rate - se` of hands, exact class equities) times the final pot, less what the Horse still puts in.
 * Null where no rate is measured or the hand cannot be priced.
 */
export function holdemHeadsUpOpenShovePrice(args: {
  cards: readonly Card[];
  format: string | null | undefined;
  bigBlind: number;
  /** the smaller of the two players' chips of this hand (stack and bet) */
  effectiveChips: number;
  heroBet: number;
  villainBet: number;
  /** the pot as it stands: both blinds and any dead ante */
  pot: number;
}): { price: number; callRate: number; equity: number } | null {
  const cell = holdemHeadsUpOpenShoveCallCell(args.format, args.effectiveChips / args.bigBlind);
  if (cell === null) return null;
  const more = args.effectiveChips - args.heroBet;
  const his = args.effectiveChips - args.villainBet;
  if (!(more > 0) || !(his >= 0) || !(args.pot > 0)) return null;
  const callRate = cell.rate - cell.se;
  const equity = equityVsRange(args.cards, holdemTopRange(callRate));
  if (equity === null) return null;
  const called = equity * (args.pot + more + his) - more;
  return { price: (1 - callRate) * args.pot + callRate * called, callRate, equity };
}
