/**
 * LAW: THE TINY-BET REPAIR HOLDS WITH OPPONENT MEMORY ON, AS EVERY LIVE HORSE PLAYS (PLO lane worker hetiny3 for
 * lead-28, 2026-12-28).
 *
 * aTinyBetCallIsNotFoldedByStackOffPremiums decides its hands with opponent memory OFF. No live Horse plays that way:
 * with memory on the Horse's estimate is taken against the bettor's range and not against random hands, and on some of
 * those hands it falls under the price (huopen3's gate run, 2026-12-28). This law runs memory ON (empty):
 *  1. recorded nodes where the Horse's own estimate, with memory on, clears the bar on average (200 draws) are calls;
 *  2. with the rule switched off the same nodes are folds, so 1 is not vacuous;
 *  3. a hand whose own memory-on estimate is under the price is still folded: the rule prices a call, it does not
 *     make every cheap call.
 * The estimate is a sample, so a single draw may fall on the wrong side: the counts are over 40 fixed seeds and the bar
 * is nine in ten. The nodes are recorded public snapshots with the deciding Horse's own cards only.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { HorseMind } from './HorseMind.js';

type Recorded = ComplaintFixture & { node: number };
const read = (name: string) =>
  JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')) as Record<string, Recorded>;
const CALLS = read('./aTinyBetCallStandsWithOpponentMemoryOn.fixture.json');
const MEMORY_OFF_LAW = read('./aTinyBetCallIsNotFoldedByStackOffPremiums.fixture.json');
/** Memory on, mean estimate over 300 draws against the price: 2.2% v 3.6%, 4.7% v 6.3%. */
const UNDER_THE_PRICE = ['63041534', '63068973'];

const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);
const NINE_IN_TEN = Math.ceil(SEEDS.length * 0.9);
/** The Omaha rules that are ON in production (switch rows of 2026-12-27). Hold'em: the defaults. */
const OMAHA_LIVE = { omahaStrategyInTournaments: true, omahaFacingBetEv: true };

function run(fixture: Recorded, opts: Record<string, unknown> = {}) {
  const fx = structuredClone(fixture);
  const st = stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  const variant = fx.variant === 'nlh' ? {} : OMAHA_LIVE;
  return replayAt(st, live, SEEDS, { ...variant, mind: true, ...opts });
}

describe('a call at a tiny price stands with opponent memory on', () => {
  afterEach(() => HorseMind.reset());

  it('law 1: where the own estimate with memory on clears the bar the Horse calls, and never wagers more', () => {
    expect(Object.keys(CALLS).length).toBe(7);
    for (const [hand, fx] of Object.entries(CALLS)) {
      const { kinds } = run(fx);
      expect([hand, (kinds.call ?? 0) >= NINE_IN_TEN, kinds]).toEqual([hand, true, kinds]);
      // a fold or the call: nothing else is ever chosen
      expect([hand, (kinds.call ?? 0) + (kinds.fold ?? 0)]).toEqual([hand, SEEDS.length]);
    }
  }, 600_000);

  it('law 2: control: with the rule off the same nodes are folds', () => {
    for (const [hand, fx] of Object.entries(CALLS)) {
      const { kinds } = run(fx, { tokenCallPrice: false });
      expect([hand, (kinds.fold ?? 0) >= NINE_IN_TEN, kinds]).toEqual([hand, true, kinds]);
    }
  }, 600_000);

  it('law 3: a hand whose own estimate with memory on is under the price is still folded', () => {
    for (const hand of UNDER_THE_PRICE) {
      const { kinds } = run(MEMORY_OFF_LAW[hand]);
      expect([hand, (kinds.fold ?? 0) >= NINE_IN_TEN, kinds]).toEqual([hand, true, kinds]);
    }
  }, 600_000);
});
