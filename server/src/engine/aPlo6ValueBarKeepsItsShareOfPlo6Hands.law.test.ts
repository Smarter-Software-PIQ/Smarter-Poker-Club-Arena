/**
 * LAW: A PLO6 VALUE BAR KEEPS ITS SHARE OF PLO6 HANDS (option plo6ReadsItsOwnEquityScale, default OFF; sweepF, 2026-12-25;
 * docs/horse-root-causes.d/plo6-value-bars-used-other-games-scale.md).
 *
 * The multiway value bars were written as "the same share of hands clears the bar whatever the number of opponents".
 * PLO6 read that share off an average of Hold'em and PLO4 flops. That a PLO6 decision with the option on no longer reads
 * that table is held by aPlo6DecisionReadsNoPlo45Number (its trace runs with this option on too). Here:
 *  1. PLO6's scale says what the bar claims, measured again on fresh deals; the shared scale misses by more;
 *  2. a multiway bar on it never rises with opponents, and heads-up nothing moves;
 *  3. the option is PLO6 only and `=== true` only; decisions differ with it on, in PLO6, and never in another game.
 */
import { describe, expect, it } from 'vitest';
import { multiwayValueBar, seedFastRandom } from './HorseEval.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { PLO6_EQUITY_SCALE } from './HorsePlo6EquityScale.js';
import { plo6FlopEquities } from '../testing/plo6FlopEquities.js';
import { MULTIWAY_BASE, multiwayFlop, type MultiwayFlop } from '../testing/plo6MultiwayFlops.js';

const BARS = [0.52, 0.62, 0.8];
const decide = (s: MultiwayFlop, option: unknown, seed: number): string => {
  HorseMind.reset();
  seedFastRandom(seed);
  const d = HorseLogic.decide(
    structuredClone(s.player),
    structuredClone(s.gs),
    MULTIWAY_BASE.style,
    MULTIWAY_BASE.mods,
    {
      decisionTimeMs: MULTIWAY_BASE.decisionTimeMs,
      ...(option === undefined ? {} : { plo6ReadsItsOwnEquityScale: option as boolean }),
    }
  );
  return `${d.action} ${d.amount ?? ''}`;
};

describe('a PLO6 value bar keeps its share of PLO6 hands', () => {
  it('1. the same share of PLO6 hands clears a value bar against 1, 2, 3 or 4 opponents', () => {
    const e = plo6FlopEquities(2_500, 99, 200);
    const over = (n: number, bar: number): number =>
      e[n]!.filter((x) => x >= bar).length / e[n]!.length;
    let own = 0;
    let shared = 0;
    for (const bar of BARS)
      for (const n of [2, 3, 4]) {
        const want = over(1, bar);
        const miss = Math.abs(over(n, multiwayValueBar(bar, n, PLO6_EQUITY_SCALE)) - want);
        expect(miss, `bar ${bar} against ${n}`).toBeLessThan(0.03);
        own += miss;
        shared += Math.abs(over(n, multiwayValueBar(bar, n)) - want);
      }
    expect(own).toBeLessThan(shared);
  }, 120_000);

  it('2. the bar never rises with opponents, and heads-up nothing moves', () => {
    for (const n of [1, 2, 3, 4]) {
      const row = PLO6_EQUITY_SCALE[n]!;
      expect(row).toHaveLength(101);
      expect([...row].sort((a, b) => a - b)).toEqual([...row]);
    }
    for (let bar = 0.4; bar <= 0.9; bar += 0.01) {
      expect(multiwayValueBar(bar, 1, PLO6_EQUITY_SCALE)).toBe(bar);
      for (let n = 2; n <= 4; n++)
        expect(multiwayValueBar(bar, n, PLO6_EQUITY_SCALE) + 0.03).toBeLessThanOrEqual(
          multiwayValueBar(bar, n - 1, PLO6_EQUITY_SCALE)
        );
    }
  });

  it('3. only PLO6, only `true`; PLO6 decisions move, no other game does', () => {
    let moved = 0;
    for (let k = 0; k < 400; k++) {
      const s = multiwayFlop('plo6', k);
      const off = decide(s, undefined, k);
      if (k < 40) for (const o of [false, 'yes', 1]) expect(decide(s, o, k)).toBe(off);
      if (decide(s, true, k) !== off) moved++;
    }
    expect(moved, 'the option changes no PLO6 decision').toBeGreaterThan(0);
    for (const g of ['plo4', 'plo5', 'plo8', 'nlh'])
      for (let k = 0; k < 60; k++) {
        const s = multiwayFlop(g, k);
        expect(decide(s, true, k), `${g} ${k}`).toBe(decide(s, undefined, k));
      }
  }, 240_000);
});
