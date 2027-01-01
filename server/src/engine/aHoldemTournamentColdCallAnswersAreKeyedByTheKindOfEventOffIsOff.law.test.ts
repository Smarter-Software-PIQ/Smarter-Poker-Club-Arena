/**
 * LAW: with holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent off or absent, every decision is byte-identical.
 *
 * Split from aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.law.test.ts on 2026-12-30, assertions unchanged. That file holds the option's
 * cost law, so it is measured alone in one worker (src/testing/timingLaws.ts); this comparison measures no time and
 * runs beside the other files. Law: tests/a-timing-law-holds-only-what-it-measures.law.test.ts
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { beforeAll, describe, expect, it } from 'vitest';
import {
  KO,
  NEW,
  OLD,
  OPT,
  SCOPE,
  SEEDS,
  allStates,
  baseOpts,
  decide as decideWith,
  type Run,
  type State,
} from './aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.test-support.js';

const KEYED = /^holdem_tournament_cold_call_keyed_/;
let BASE: Record<string, unknown> = {};
beforeAll(async () => {
  BASE = await baseOpts();
});
const decide = (st: State, opts: Record<string, unknown>, seed: number, base = BASE): Run =>
  decideWith(st, opts, seed, base);
const same = (a: Run, b: Run) => {
  expect(a.answer).toBe(b.answer);
  expect(a.fires).toEqual(b.fires);
  expect(a.next).toBe(b.next);
  expect(a.note).toBe(b.note);
};

describe("LAW: the cold-call price reads the players behind from the table of the event's kind", () => {
  it('off is off: absent and false decide, fire and draw alike beside every arm of the older options; every decision of the repository', () => {
    const states = allStates();
    const absent: Record<string, unknown> = { ...BASE };
    delete absent[NEW];
    let compared = 0;
    for (const st of states)
      for (const seed of SEEDS)
        for (const arm of [
          {},
          { [KO]: true },
          { [KO]: true, [OPT]: true },
          { [KO]: true, [OPT]: true, [SCOPE]: true },
          { [KO]: true, [OLD]: true },
        ]) {
          const a = decide(st, arm, seed, absent);
          const off = decide(st, { ...arm, [NEW]: false }, seed);
          same(off, a);
          expect(off.fires.filter((f) => KEYED.test(f))).toEqual([]);
          compared++;
        }
    expect(compared).toBe(states.length * SEEDS.length * 5);
  }, 1_500_000);
});
