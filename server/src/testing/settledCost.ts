// What the cost laws near their limit share when they measure with relativeCost.ts `settle` (2026-12-24). In a file of its
// own: relativeCost.ts is imported by every cost law, and a change to it re-runs all of them.
import type { RelativeCost } from './relativeCost.js';

/**
 * The `settle` of a law whose true quotient sits within a fifth of its limit (2026-12-24: every such law read one block
 * before, and two of them refused a merge check or a switch preflight on unchanged code).
 */
export const SETTLE_NEAR_LIMIT = Object.freeze({ tolerance: 0.02, maxBlocks: 20, maxMs: 120_000 });

/** One line a law prints with its settled reading, so a failure and a near miss both show their figures. */
export function settledCostLine(name: string, cost: RelativeCost): string {
  return `[${name}] settled ${cost.settled} after ${cost.blocks} blocks: ratio ${cost.ratio.toFixed(3)} (${cost.subjectMs.toFixed(2)} / ${cost.referenceMs.toFixed(2)} ms)`;
}

/** What a law says when its measurement has not settled at the cap: a failure, never a pass. */
export function unsettledCostMessage(cost: RelativeCost): string {
  return (
    `not settled after ${cost.blocks} blocks (the cap): the minima were still falling (subject ${cost.subjectMs.toFixed(2)} ms, ` +
    `reference ${cost.referenceMs.toFixed(2)} ms), so their quotient ${cost.ratio.toFixed(3)} is a reading of the machine, not of ` +
    `the code. Not a pass: run the file again alone.`
  );
}
