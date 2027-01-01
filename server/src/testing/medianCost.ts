// THE MEDIAN OF MANY SHORT RELATIVE-COST BLOCKS (2026-12-28, PLO lead-28 worker gate3).
//
// WHY. aPriceThatReadsThePlayerIsNotOverturnedIsFast measured ONE block of nine rounds against a limit of 1.5. On
// 2026-12-28 it read 1.537 on a busy hosted runner and turned the merge check of an unrelated pull request (#14839) red;
// the same file passed before and after in the same run. The fastest of nine rounds is the code's own cost only when one of
// the nine ran undisturbed ON EACH SIDE; a disturbance that lasts longer than the block spoils one side's minimum, and one
// block has nothing to be compared with.
//
// WHAT IT DOES. Many short blocks, each timing both sides in turn and giving one quotient; the MIDDLE quotient is the
// result. A disturbance must spoil more than half of the blocks, all in the same direction, to move it. A real slowdown is
// in every block and moves the middle by its full size. No block is dropped and none is added after looking at a quotient.
// In a file of its own, as settledCost.ts: a change to relativeCost.ts re-runs every cost law.
import type { RelativeCost } from './relativeCost.js';

/** How many blocks a law reads by default. Odd, so the middle one is a measured quotient and not a mean of two. */
export const MEDIAN_COST_BLOCKS = 21;

export interface MedianCost {
  /** The middle quotient: the only figure a test may hold a bound on. */
  ratio: number;
  /** Every block's quotient, smallest first. */
  ratios: readonly number[];
}

/** The middle quotient of `blocks` runs of `block`, each one short measureRelativeCost. */
export function medianCostOf(
  block: () => RelativeCost,
  blocks: number = MEDIAN_COST_BLOCKS
): MedianCost {
  if (!Number.isInteger(blocks) || blocks < 5 || blocks % 2 === 0)
    throw new Error(`medianCostOf needs an odd number of at least 5 blocks, got ${blocks}`);
  const ratios = Array.from({ length: blocks }, () => block().ratio).sort((a, b) => a - b);
  return { ratio: ratios[(blocks - 1) / 2]!, ratios };
}

/** One line a law prints, so a near miss shows its spread. */
export function medianCostLine(name: string, cost: MedianCost): string {
  const f = (x: number | undefined): string => (x ?? Number.NaN).toFixed(3);
  return `[${name}] ratio ${f(cost.ratio)}, the middle of ${cost.ratios.length} blocks (${f(cost.ratios[0])} to ${f(cost.ratios.at(-1))})`;
}
