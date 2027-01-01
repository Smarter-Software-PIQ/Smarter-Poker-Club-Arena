/**
 * LAW: holdemTournamentColdCallOneOwnerStandsAsideInBountyEvents alone changes nothing.
 *
 * Split from aHoldemTournamentColdCallOneOwnerStandsAsideInBountyEvents.law.test.ts on 2026-12-30, assertions unchanged. That file holds the option's
 * cost law, so it is measured alone in one worker (src/testing/timingLaws.ts); this comparison measures no time and
 * runs beside the other files. Law: tests/a-timing-law-holds-only-what-it-measures.law.test.ts
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { beforeAll, describe, expect, it } from 'vitest';
import {
  SCOPE,
  OLD,
  KO,
  ASIDE,
  SEEDS,
  BASE,
  loadBase,
  decide,
  allStates,
  same,
} from './aHoldemTournamentColdCallOneOwnerStandsAsideInBountyEvents.test-support.js';

beforeAll(loadBase);

describe('LAW: with its scope on, the one-owner cold-call price acts only in events that are not bounty events', () => {
  it('the scope alone changes nothing: absent, false and true decide, fire and draw alike, beside every arm that has the one-owner option off', () => {
    const states = allStates();
    let compared = 0;
    for (const st of states)
      for (const seed of SEEDS)
        for (const arm of [{}, { [KO]: true }, { [KO]: true, [OLD]: true }]) {
          const absent: Record<string, unknown> = { ...BASE };
          delete absent[SCOPE];
          const a = decide(st, arm, seed, absent);
          same(decide(st, { ...arm, [SCOPE]: false }, seed), a);
          const on = decide(st, { ...arm, [SCOPE]: true }, seed);
          same(on, a);
          expect(on.fires).not.toContain(ASIDE);
          compared++;
        }
    expect(compared).toBe(states.length * SEEDS.length * 3);
  }, 1_500_000);
});
