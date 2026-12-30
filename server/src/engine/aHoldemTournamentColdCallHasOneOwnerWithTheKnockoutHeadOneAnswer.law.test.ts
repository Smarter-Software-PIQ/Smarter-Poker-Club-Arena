/**
 * LAW: with holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead on, the answer never follows the table's seeded draw.
 *
 * Split from aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.law.test.ts on 2026-12-30, assertions unchanged. That file holds the option's
 * cost law, so it is measured alone in one worker (src/testing/timingLaws.ts); this comparison measures no time and
 * runs beside the other files. Law: tests/a-timing-law-holds-only-what-it-measures.law.test.ts
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { beforeAll, describe, expect, it } from 'vitest';
import {
  OPT,
  OLD,
  KO,
  SEEDS,
  loadBase,
  decide,
  answersOf,
  realStates,
  builtStates,
} from './aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.test-support.js';

beforeAll(loadBase);

describe('LAW: the first call of a lone first-in all in has one priced owner beside the knockout head', () => {
  it('B8: with the knockout option on, one answer over 16 seeds wherever the option-off arm has one; the predecessor draws', () => {
    const real = realStates();
    expect(real.length).toBeGreaterThanOrEqual(1500);
    const states = [...real, ...builtStates()];
    let settled = 0;
    let conflict = 0;
    let drawnBefore = 0;
    const drawn: string[] = [];
    states.forEach((st, i) => {
      const off = answersOf(st, { [KO]: true });
      if (off.size !== 1) return;
      settled++;
      const on = SEEDS.map((seed) => decide(st, { [KO]: true, [OPT]: true }, seed));
      const answers = new Set(on.map((r) => r.answer.join(':')));
      if (answers.size !== 1) drawn.push(`state ${i}: ${[...answers].join(' | ')}`);
      // a decision of the conflict set: the hand-off folded a call the exact head would have made
      if (on.some((r) => r.coldAsked === 'head_call' && r.coldChanged)) {
        conflict++;
        // #14025's wiring on the same decision, both options on
        if (answersOf(st, { [KO]: true, [OLD]: true }).size > 1) drawnBefore++;
      }
    });
    console.info(
      `B8: ${states.length} decisions (${real.length} recorded), ${settled} with one option-off answer over ${SEEDS.length} seeds; ` +
        `conflict set ${conflict}; drawn with this option ${drawn.length}; drawn with the predecessor ${drawnBefore}`
    );
    expect(drawn).toEqual([]);
    // not vacuous: decisions of the conflict set are in it
    expect(conflict).toBeGreaterThanOrEqual(30);
    // the law finds the draw: on #14025's wiring, with both options on, the same reading fails
    expect(drawnBefore).toBeGreaterThanOrEqual(5);
  }, 1_500_000);
});
