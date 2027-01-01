/**
 * LAW (cost) aTurnCallAgainstAnAllInIsFinalHasNoSlowTail (option omahaTurnCallAgainstAnAllInIsFinal, default OFF; split
 * from aTurnCallAgainstAnAllInIsFinalIsFast on 2026-12-31). On the same real PLO4/PLO5 nodes, and the same turn nodes
 * with the bettor all in, telemetry on:
 *  1. worst case: no decision's ON time (best of 3) exceeds 3 x its OFF time (best of 3) + 5 ms;
 *     (2026-12-31: the best of 3 is taken over three ROUNDS of every node on the shared meter, as in
 *     theFacingBetTablesPerPlayerAreFast. The three runs of a node used to run back to back on the wall clock, so one
 *     stall covered all three, and the split left the file outside the set that is measured alone.)
 *  2. slow tail: p99 of the ON times <= 3 x p99 of the OFF times.
 */
import { describe, expect, it } from 'vitest';
import { measureOnce } from '../testing/tailCost.js';
import {
  ALL_IN,
  BASE,
  NODES,
  ON,
  REAL,
} from './aTurnCallAgainstAnAllInIsFinalCost.test-support.js';
import { turnPotDecide } from './HorseOmahaTurnPotPrior.test-support.js';

const RATIO = 3;
const p99 = (xs: number[]): number =>
  [...xs].sort((a, b) => a - b)[Math.floor(0.99 * (xs.length - 1))];

describe('LAW aTurnCallAgainstAnAllInIsFinalHasNoSlowTail', () => {
  it('measures real PLO4/PLO5 nodes and the all-in turn spots made from them', () => {
    expect(REAL.length).toBeGreaterThanOrEqual(300);
    expect(ALL_IN.length).toBeGreaterThanOrEqual(20);
  });

  it('worst case and slow tail (telemetry on)', () => {
    const on: number[] = NODES.map(() => Number.POSITIVE_INFINITY);
    const off = [...on];
    for (let round = 0; round < 3; round++)
      NODES.forEach((n, i) => {
        // The second decide on a node reuses work of the first, whichever arm that was. One untimed decide before
        // the pair means neither arm is the first; without it the option read half its true cost.
        turnPotDecide(n, BASE, false, 1, true);
        on[i] = Math.min(on[i]!, measureOnce(() => turnPotDecide(n, ON, false, 1, true)).ms);
        off[i] = Math.min(off[i]!, measureOnce(() => turnPotDecide(n, BASE, false, 1, true)).ms);
      });
    const worst: string[] = [];
    on.forEach((a, i) => {
      const b = off[i]!;
      if (a > RATIO * b + 5) worst.push(`${i}: on ${a.toFixed(2)} ms off ${b.toFixed(2)} ms`);
    });
    console.info(
      `[omahaTurnCallAgainstAnAllInIsFinal] median per-decision on/off ${[...on.map((x, k) => x / Math.max(1e-9, off[k]))].sort((x, y) => x - y)[Math.floor(on.length / 2)].toFixed(2)}, p99 on ${p99(on).toFixed(2)} ms, off ${p99(off).toFixed(2)} ms`
    );
    expect(worst).toEqual([]);
    expect(p99(on)).toBeLessThanOrEqual(RATIO * p99(off));
  }, 900_000);
});
