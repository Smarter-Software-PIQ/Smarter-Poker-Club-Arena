/**
 * LAW: THE SIZE OF THE PRICED TURN BARREL IS PRICED (omahaBarrelPlanRollIsPriced v2, lead-14 worker BARREL2,
 * 2026-12-03; record: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md). v1 let the V38 engine size the barrel on its own
 * fold model with no raise branch; graded with amounts, that moved sizes under 0.4 pot, the band people raise most
 * (bar Z3 FAILED). On the real fixture nodes (HorseOmahaBarrelPlanRollIsPriced.states.ndjson.gz), fast and second
 * look, tables and Lightning:
 * - every V38 bet on the yielded turn barrel path carries the v2 tag and is placed at the priced size (a return to the
 *   V38 size fails: the V38 size is what omahaFlopTurnBluffRollIsPriced alone plays at the same nodes);
 * - the price charges people's measured raise of each size and picks deterministically, drawing no random number.
 */
import { describe, expect, it } from 'vitest';
import type { EvSpot } from './HorseEvEngine.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { omahaBarrelPlanSizePrice, omahaBarrelSizeRaiseShare } from './HorseOmahaBarrelPlanSize.js';
import {
  barrelPlanRollDecide,
  isWager,
  loadBarrelPlanRollNodes,
} from './HorseOmahaBarrelPlanRollIsPriced.test-support.js';

const BASE = { omahaNoDrawRaiseOutOfPosition: true };
const B = { ...BASE, omahaBarrelPlanRollIsPriced: true };
const SEEDS = [1, 7, 42];
const TAG = 'omaha_bluff_roll_priced_barrel_size_v2';
const PICK = 'omaha_bluff_roll_priced_barrel_size_pick_';

const spotOf = (equity: number): EvSpot => ({
  equity,
  pot: 100,
  toCall: 0,
  stack: 1000,
  effectiveStack: 1000,
  street: 'turn',
  inPosition: true,
  opponents: 1,
  models: [{ foldMul: 1, canRespond: true }],
  realization: 0.8,
  minBet: 2,
  maxBet: 100,
  sizes: [0.33, 0.5, 0.75, 1],
  normalizeWager: (a) => a,
  rand: () => {
    throw new Error('the size price must not draw');
  },
});
const PEOPLE = {
  variant: 'plo5',
  line: 'agg' as const,
  potType: 'S' as const,
  record: { counters: null },
  inPosition: true,
  rake: 0,
};

describe('LAW: the priced barrel size (omahaBarrelPlanRollIsPriced v2)', () => {
  it("people's raise share of a small turn bet is measured above a big one's, shrunk to the pooled share", () => {
    const small = omahaBarrelSizeRaiseShare('plo5', 'agg', 'S', 0.33)!;
    const big = omahaBarrelSizeRaiseShare('plo5', 'agg', 'S', 0.75)!;
    expect(small.rho).toBeGreaterThan(big.rho);
    expect(small.se).toBeGreaterThan(0);
    expect(omahaBarrelSizeRaiseShare('nlh', 'agg', 'S', 0.33)).toBeNull();
  });

  it('a bluff-class hand: the raise branch is charged on every size, and the pick is deterministic with no draw', () => {
    seedFastRandom(11);
    const ref = fastRandom();
    seedFastRandom(11);
    const v = omahaBarrelPlanSizePrice(spotOf(0.2), { ...PEOPLE, equity: 0.2 })!;
    // the global stream is where it was: the size price drew nothing
    expect(fastRandom()).toBe(ref);
    expect(v).not.toBeNull();
    for (const r of v.rows) {
      expect(r.raiseShare).not.toBeNull();
      expect(r.ev).toBeLessThan(r.evWithoutRaise + 1e-9);
    }
    const again = omahaBarrelPlanSizePrice(spotOf(0.2), { ...PEOPLE, equity: 0.2 })!;
    expect(again.pick).toEqual(v.pick);
    expect(again.kind).toBe(v.kind);
    // the pick is the highest EV minus its error
    for (const r of v.rows)
      expect(v.pick.ev - v.pick.err).toBeGreaterThanOrEqual(r.ev - r.err - 1e-9);
  });

  const nodes = loadBarrelPlanRollNodes().filter(
    (n) => (n.tag === 'r6_cont' || n.tag === 'r6_giveup') && n.street === 'turn'
  );
  for (const second of [false, true])
    it(`${second ? 'second' : 'fast'} look: every V38 bet on the yielded turn barrel path is placed at the priced size`, () => {
      let tagged = 0;
      let moved = 0;
      let lightning = 0;
      for (const n of nodes)
        for (const seed of SEEDS)
          for (const plan of [true, false]) {
            const on = barrelPlanRollDecide(n, B, seed, plan, second);
            if (!on.fired.has(TAG)) continue;
            tagged++;
            if (n.lightning) lightning++;
            const outcome = ['same', 'moved', 'check', 'unpriced_kept'].filter((k) =>
              on.fired.has(`omaha_bluff_roll_priced_barrel_size_${k}`)
            );
            expect(outcome).toHaveLength(1);
            if (outcome[0] === 'check') expect(isWager(on.decision)).toBe(false);
            if (outcome[0] === 'same' || outcome[0] === 'moved')
              expect(isWager(on.decision)).toBe(true);
            if (outcome[0] === 'moved') moved++;
            if (outcome[0] === 'same' || outcome[0] === 'moved') {
              // placed at the priced size: the amount sent is the size the price picked (a return to the V38 size,
              // snapped and scaled by the persona, fails here)
              const picks = [...on.fired].filter((k) => k.startsWith(PICK));
              expect(picks).toHaveLength(1);
              const pct = Number(picks[0]!.slice(PICK.length));
              const pot = n.gs.pot;
              const sent = ((on.decision.amount ?? 0) - (n.player.bet ?? 0)) / pot;
              expect(Math.abs(100 * sent - pct)).toBeLessThanOrEqual(0.5 + 100 / pot);
            }
          }
      expect(tagged).toBeGreaterThan(0);
      expect(moved).toBeGreaterThan(0);
      expect(lightning).toBeGreaterThan(0);
    });
});
