/**
 * Part 6 of LAW aStagedOmahaOptionHasNoSlowTail: the same nodes, bars and measurement for this part's staged options.
 * Read aStagedOmahaOptionHasNoSlowTail.law.test.ts first; it proves that no option is missing from the parts.
 */
import { describe } from 'vitest';
import {
  HOLDEM_NODES,
  HOLDEM_STAGED,
  NODES,
  STAGED,
  tailCases,
} from './aStagedOmahaOptionHasNoSlowTail.test-support.js';
import { measureTailCost } from '../testing/tailCost.js';

describe('LAW: every staged Omaha option has no slow tail and no allocation burst on real worst-case nodes', () => {
  tailCases(6, STAGED, NODES, 'nodes', (off, on) => measureTailCost(NODES, off, on));
});

describe("LAW: every staged hold'em option has no slow tail and no allocation burst on real nodes", () => {
  tailCases(6, HOLDEM_STAGED, HOLDEM_NODES, "hold'em nodes", (off, on) =>
    measureTailCost(HOLDEM_NODES, off, on)
  );
});
