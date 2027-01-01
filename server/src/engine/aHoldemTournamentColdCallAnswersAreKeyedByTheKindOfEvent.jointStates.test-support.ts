/**
 * The joint-state comparison of aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent,
 * dealt to four law files so that the longest engine test file no longer sets the length of the gate (2026-12-30).
 */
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
  bountyEvent,
  built,
  decide as decideWith,
  type Run,
  type State,
} from './aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.test-support.js';

const OTHER_COLD_CALL = /^holdem_tournament_cold_call_(one_owner|behind)_/;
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
const kindOf = (st: State): 'bounty' | 'other' => (bountyEvent(st) ? 'bounty' : 'other');

/** The recorded and built decisions are dealt to this many files, every one to exactly one. */
export const PARTS = 4;

export function everyJointStateDecidesAlike(part: number): void {
  describe("LAW: the cold-call price reads the players behind from the table of the event's kind", () => {
    it(`on, it decides alike whatever the one-owner option, its scope and the predecessor say: all 27 joint states of the three (each on, off or absent), with its own receipts only (part ${part + 1} of ${PARTS})`, () => {
      const states = allStates().filter((_, i) => i % PARTS === part);
      const absent: Record<string, unknown> = { ...BASE };
      for (const k of [OPT, SCOPE, OLD]) delete absent[k];
      // every joint state of the three older switches but the one the comparison starts from (all three absent):
      // 3 x 3 x 3 - 1 = 26 (item13job28, 2026-12-27: before, each switch alone and two joint states only)
      const three = [undefined, true, false] as const;
      const others: Record<string, unknown>[] = [];
      for (const a of three)
        for (const b of three)
          for (const c of three) {
            const o: Record<string, unknown> = {};
            if (a !== undefined) o[OPT] = a;
            if (b !== undefined) o[SCOPE] = b;
            if (c !== undefined) o[OLD] = c;
            if (Object.keys(o).length > 0) others.push(o);
          }
      expect(others.length).toBe(26);
      expect(new Set(others.map((o) => JSON.stringify(o))).size).toBe(26);
      const acts = { bounty: 0, other: 0 };
      let compared = 0;
      for (const st of states)
        for (const seed of SEEDS) {
          const on = decide(st, { [KO]: true, [NEW]: true }, seed, absent);
          expect(on.fires.filter((f) => OTHER_COLD_CALL.test(f))).toEqual([]);
          for (const o of others) {
            same(decide(st, { [KO]: true, [NEW]: true, ...o }, seed, absent), on);
            compared++;
          }
          // not vacuous: it changes answers in both kinds of event
          if (on.answer !== decide(st, { [KO]: true }, seed).answer) acts[kindOf(st)]++;
        }
      console.info(
        `${states.length} decisions, ${compared} compared; on, it changes ${acts.bounty} answers in bounty events and ${acts.other} in other events`
      );
      expect(compared).toBe(states.length * SEEDS.length * others.length);
      expect(acts.bounty).toBeGreaterThan(0);
      expect(acts.other).toBeGreaterThan(0);
    }, 5_000_000);
  });
}
