import type { Card } from '../../components/table/CardImage';
import { remainingDeck } from '../../utils/equity';
import {
  bestFive,
  bestLow,
  compareLow,
  compareScore,
  isEightOrBetterVariant,
} from '../../utils/handEvaluator';

export interface RiverField {
  variant: string;
  turn: Card[];
  /** Viewer first. Only fully tabled holdings belong here. */
  hands: Card[][];
  claimantMasks?: number[];
}

const widths: Record<string, number> = {
  nlh: 2,
  holdem: 2,
  flh: 2,
  short_deck: 2,
  shortdeck: 2,
  pineapple: 2,
  crazy_pineapple: 2,
  plo: 4,
  plo4: 4,
  plo5: 5,
  plo6: 6,
  plo8: 4,
  flo8: 4,
};

/**
 * The engine's live pots include dead-blind adjustments missing from the
 * public snapshot. Never guess their membership from stacks or names. Prove
 * the viewer's share fixed against EVERY possible set of co-claimants.
 * This is intentionally conservative when a particular side pot is unknown.
 * Up to 8 opponents, at most 255 masks. Runs only in a dedicated worker.
 */
export function riverOutcomeFixed({ variant, turn, hands, claimantMasks }: RiverField): boolean {
  const width = widths[variant.toLowerCase()];
  if (
    !width ||
    turn.length !== 4 ||
    hands.length < 2 ||
    hands.length > 9 ||
    hands.some((h) => h.length !== width)
  )
    return false;
  const known = turn.concat(...hands);
  if (known.some((c) => !c)) return false;
  const rivers = remainingDeck(known, variant);
  // A duplicate, unknown card, or short-deck deuce invalidates the proof.
  if (!rivers.length || rivers.length + known.length !== remainingDeck([], variant).length)
    return false;

  const split = isEightOrBetterVariant(variant);
  const subsets = 1 << (hands.length - 1);
  const baseline = new Uint16Array(subsets);
  // A complete public field narrows the proof to actual contestable pots.
  // Missing metadata retains the conservative all-subsets behavior.
  const actual =
    claimantMasks?.length && claimantMasks.every((m) => Number.isInteger(m) && m > 0 && m < subsets)
      ? new Set(claimantMasks)
      : null;
  for (const river of rivers) {
    const board = [...turn, river];
    const strengths = hands.map((h) => ({
      high: bestFive(h, board, variant),
      low: split ? bestLow(h, board)?.ranks : undefined,
    }));
    const hero = strengths[0];
    if (!hero.high) return false;
    let highLoss = 0,
      highTie = 0,
      lowLoss = 0,
      lowTie = 0,
      qualifying = 0;
    for (let i = 1; i < strengths.length; i++) {
      const { high, low } = strengths[i];
      if (!high) return false;
      const bit = 1 << (i - 1);
      const cmp = compareScore(hero.high, high);
      if (cmp < 0) highLoss |= bit;
      if (cmp === 0) highTie |= bit;
      if (low) {
        qualifying |= bit;
        if (hero.low) {
          const cmpLow = compareLow(hero.low, low);
          if (cmpLow > 0) lowLoss |= bit;
          if (cmpLow === 0) lowTie |= bit;
        }
      }
    }
    for (let mask = 1; mask < subsets; mask++) {
      if (actual && !actual.has(mask)) continue;
      // Compare exact fractions. 2520 is divisible by each possible
      // winner count 1..9, including odd-way splits in each half.
      const half = hero.low || mask & qualifying ? 2520 : 5040;
      const highShare = mask & highLoss ? 0 : half / (1 + bitCount(mask & highTie));
      const lowShare = !hero.low || mask & lowLoss ? 0 : half / (1 + bitCount(mask & lowTie));
      const share = highShare + lowShare;
      if (river === rivers[0]) baseline[mask] = share;
      else if (baseline[mask] !== share) return false;
    }
  }
  return true;
}

function bitCount(bits: number): number {
  let count = 0;
  for (; bits; bits &= bits - 1) count++;
  return count;
}
