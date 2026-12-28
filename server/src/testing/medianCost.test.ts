import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from './relativeCost.js';
import { MEDIAN_COST_BLOCKS, medianCostLine, medianCostOf } from './medianCost.js';

/** A machine on paper: `cost(side, call)` is the milliseconds that call of that side takes on it. */
function machine(cost: (side: 'on' | 'off', call: number) => number) {
  let clock = 0;
  const calls = { on: 0, off: 0 };
  const side = (name: 'on' | 'off') => () => {
    clock += cost(name, calls[name]++);
  };
  return () =>
    measureRelativeCost(side('on'), side('off'), {
      warmupRounds: 1,
      rounds: 3,
      now: () => clock,
    });
}
const CALLS_A_BLOCK = 4;

describe('the median of many short relative-cost blocks', () => {
  it('reads 1 for the same work, and the full size of a real slowdown', () => {
    expect(medianCostOf(machine(() => 10)).ratio).toBe(1);
    expect(medianCostOf(machine((side) => (side === 'on' ? 20 : 10))).ratio).toBe(2);
    expect(medianCostOf(machine((side) => (side === 'on' ? 16 : 10))).ratio).toBeCloseTo(1.6, 9);
  });
  it('a disturbance over up to ten of the twenty-one blocks does not move it; one block alone would fail', () => {
    const busy = (side: 'on' | 'off', call: number): number =>
      side === 'on' && call < 10 * CALLS_A_BLOCK ? 16 : 10;
    expect(machine(busy)().ratio).toBeCloseTo(1.6, 9);
    const cost = medianCostOf(machine(busy));
    expect(cost.ratio).toBe(1);
    expect(cost.ratios.filter((r) => r > 1.5).length).toBe(10);
  });
  it('drops no block, says its spread, and refuses a number of blocks without a middle one', () => {
    const cost = medianCostOf(machine(() => 10));
    expect(cost.ratios.length).toBe(MEDIAN_COST_BLOCKS);
    expect(medianCostLine('x', cost)).toContain('ratio 1.000, the middle of 21 blocks');
    expect(() =>
      medianCostOf(
        machine(() => 10),
        6
      )
    ).toThrow(/odd/);
    expect(() =>
      medianCostOf(
        machine(() => 10),
        3
      )
    ).toThrow(/at least 5/);
  });
});
