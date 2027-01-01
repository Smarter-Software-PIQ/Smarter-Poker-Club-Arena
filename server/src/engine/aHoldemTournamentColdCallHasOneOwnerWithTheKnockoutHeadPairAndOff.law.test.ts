/**
 * LAW: holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead keeps the pair whole, off is off, and without the knockout option it is its predecessor.
 *
 * Split from aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.law.test.ts on 2026-12-30, assertions unchanged. That file holds the option's
 * cost law, so it is measured alone in one worker (src/testing/timingLaws.ts); this comparison measures no time and
 * runs beside the other files. Law: tests/a-timing-law-holds-only-what-it-measures.law.test.ts
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { beforeAll, describe, expect, it } from 'vitest';
import { coldCallBehindOfLastDecision } from './HorseLogic.js';
import { pairViolationsPerSeed, type PairSeedRow } from '../testing/optionPairPerSeed.js';
import {
  OPT,
  OLD,
  KO,
  PAIR_SEEDS,
  BASE,
  loadBase,
  decide,
  priceFolds,
  realStates,
  builtStates,
} from './aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.test-support.js';

beforeAll(loadBase);

describe('LAW: the first call of a lone first-in all in has one priced owner beside the knockout head', () => {
  it('B14L: the pair with the knockout option, one seed at a time: 0 broken seeds; with the hand-off taken out it breaks', () => {
    const real = realStates();
    expect(real.length).toBeGreaterThanOrEqual(1500);
    const states = [...real, ...builtStates()];
    let seeds = 0;
    let conflictSeeds = 0;
    let onTableCall = 0;
    let withoutHandOff = 0;
    let predecessorBroken = 0;
    const broken: string[] = [];
    states.forEach((st, i) => {
      const folds = priceFolds(st);
      const rows: PairSeedRow[] = [];
      const noHandOff: PairSeedRow[] = [];
      const before: PairSeedRow[] = [];
      for (const seed of PAIR_SEEDS) {
        const first = decide(st, { [OPT]: true }, seed);
        const then = decide(st, { [KO]: true }, seed);
        const both = decide(st, { [KO]: true, [OPT]: true }, seed);
        // the conflict holds on this seed: the price folds the call and the exact-head chart would call the table's fold
        const conflict = folds && then.headCalls;
        // this option's own note of this seed says it changed the table's call
        const firstPrices = conflict || first.coldChanged;
        const row = {
          seed,
          first: first.answer,
          then: then.answer,
          both: both.answer,
          firstPrices,
        };
        rows.push(row);
        if (conflict) conflictSeeds++;
        if (first.coldChanged) onTableCall++;
        // the hand-off taken out: on a conflict seed the exact head's call stands
        noHandOff.push({ ...row, both: conflict ? then.answer : both.answer });
        // #14025's wiring, both on, read the same way
        before.push({ ...row, both: decide(st, { [KO]: true, [OLD]: true }, seed).answer });
      }
      seeds += rows.length;
      for (const v of pairViolationsPerSeed(rows))
        broken.push(
          `state ${i} seed ${v.seed}: both ${v.both} first ${v.first} then ${v.then} priced ${v.firstPrices}`
        );
      withoutHandOff += pairViolationsPerSeed(noHandOff).length;
      predecessorBroken += pairViolationsPerSeed(before).length;
    });
    console.info(
      `B14L: ${states.length} decisions (${real.length} recorded), ${seeds} seeds; conflict seeds ${conflictSeeds}; ` +
        `folded at the table's call ${onTableCall}; broken ${broken.length}; broken without the hand-off ${withoutHandOff}; ` +
        `broken on the predecessor ${predecessorBroken}`
    );
    expect(broken).toEqual([]);
    expect(seeds).toBe(states.length * PAIR_SEEDS.length);
    // not vacuous, and the law bites: the hand-off removed, or the predecessor's wiring, breaks the pair
    expect(conflictSeeds).toBeGreaterThanOrEqual(30);
    expect(onTableCall).toBeGreaterThan(0);
    expect(withoutHandOff).toBeGreaterThan(0);
    expect(predecessorBroken).toBeGreaterThan(0);
  }, 1_500_000);

  it('off is off: absent and false decide, fire and draw alike, and nothing is read; every decision of the repository', () => {
    const states = [...realStates(), ...builtStates()];
    let compared = 0;
    for (const st of states)
      for (const seed of PAIR_SEEDS)
        for (const ko of [true, false]) {
          const absent: Record<string, unknown> = { ...BASE };
          delete absent[OPT];
          const a = decide(st, { [KO]: ko }, seed, absent);
          const b = decide(st, { [KO]: ko, [OPT]: false }, seed);
          expect(b.answer).toEqual(a.answer);
          expect(b.fires).toEqual(a.fires);
          expect(b.next).toBe(a.next);
          expect(coldCallBehindOfLastDecision()).toBeNull();
          compared++;
        }
    expect(compared).toBe(states.length * PAIR_SEEDS.length * 2);
  }, 1_500_000);

  it('with the knockout option off it is its predecessor, answer for answer and draw for draw', () => {
    const states = [...realStates(), ...builtStates()];
    let folds = 0;
    for (const st of states)
      for (const seed of PAIR_SEEDS) {
        const a = decide(st, { [OLD]: true }, seed);
        const b = decide(st, { [OPT]: true }, seed);
        expect(b.answer).toEqual(a.answer);
        expect(b.next).toBe(a.next);
        expect(b.coldChanged).toBe(a.coldChanged);
        // the same receipts under this option's names
        expect(b.fires.map((f) => f.replace('cold_call_one_owner', 'cold_call_behind'))).toEqual(
          a.fires
        );
        if (b.coldChanged) {
          folds++;
          expect(b.coldAsked).toBe('table_call');
        }
      }
    expect(folds).toBeGreaterThan(0);
  }, 1_500_000);
});
