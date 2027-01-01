/**
 * LAW (PLO lead-28 worker item13v2-28, 2026-12-27; bar B0c (c) of lane item13b28/v2/BARS.md d9eedfe86aa9): WITH THE OLD
 * TABLE IN BOTH KINDS OF EVENT, holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent IS
 * holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead, ON EVERY DECISION AND SEED.
 *
 * The new option's one change is the table the players behind are read from. Here the by-kind data module is replaced
 * by one that holds the v1 table (COLD_CALL_ANSWERS) for bounty events and for other events; the reader takes its table
 * as an argument, so the decision then prices on v1's numbers. The new option on must decide, draw and count exactly
 * as the one-owner option on (unscoped), receipt for receipt under its own receipt names, and its note must be the
 * one-owner note plus the name of the table. So every difference between the two options on real play is the table's.
 *
 * Inputs: see the test support beside this file (recorded real nodes; the one-owner law's builder).
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  KO,
  NEW,
  OLD,
  OPT,
  PRIZE,
  SEEDS,
  allStates,
  baseOpts,
  bountyEvent,
  decide,
} from './aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.test-support.js';

vi.mock('./HorseHoldemTournamentColdCallBehindByEventKind.data.js', async () => {
  const v1 = await import('./HorseHoldemTournamentColdCallBehind.data.js');
  return {
    COLD_CALL_BY_EVENT_KIND_VERSION: 'the v1 table in both kinds (law only)',
    COLD_CALL_BY_EVENT_KIND_FIT_FROM: v1.COLD_CALL_FIT_FROM,
    COLD_CALL_BY_EVENT_KIND_FIT_TO: v1.COLD_CALL_FIT_TO,
    COLD_CALL_ANSWERS_BY_EVENT_KIND: { bounty: v1.COLD_CALL_ANSWERS, other: v1.COLD_CALL_ANSWERS },
  };
});

let BASE: Record<string, unknown> = {};
beforeAll(async () => {
  BASE = await baseOpts();
});
/** A receipt of the new option under the one-owner option's name for the same thing. */
const asOneOwner = (f: string): string =>
  f.replace(/^holdem_tournament_cold_call_keyed_/, 'holdem_tournament_cold_call_one_owner_');

describe('LAW: with the old table in both kinds of event the keyed cold-call price is the one-owner price', () => {
  it('every recorded decision and built first call, every seed, beside the knockout head, the predecessor and the prize price', () => {
    const states = allStates();
    const acts = { bounty: 0, other: 0 };
    let notes = 0;
    let compared = 0;
    for (const st of states)
      for (const seed of SEEDS)
        for (const arm of [
          { [KO]: true },
          {},
          { [KO]: true, [OLD]: true },
          { [KO]: true, [PRIZE]: true },
        ]) {
          const v1 = decide(st, { ...arm, [OPT]: true }, seed, BASE);
          const on = decide(st, { ...arm, [NEW]: true }, seed, BASE);
          expect(on.answer).toBe(v1.answer);
          expect(on.next).toBe(v1.next);
          expect(on.fires.map(asOneOwner)).toEqual(v1.fires);
          const note = JSON.parse(on.note) as Record<string, unknown> | null;
          if (note !== null) {
            expect(note.table).toBe(bountyEvent(st) ? 'bounty' : 'other');
            delete note.table;
            notes++;
          }
          expect(note).toEqual(JSON.parse(v1.note));
          compared++;
          // not vacuous: the one-owner option changes answers on this set, in both kinds of event
          if (KO in arm && !(OLD in arm) && !(PRIZE in arm))
            if (v1.answer !== decide(st, arm, seed, BASE).answer)
              acts[bountyEvent(st) ? 'bounty' : 'other']++;
        }
    console.info(
      `${states.length} decisions, ${compared} compared, ${notes} priced notes; the one-owner option changes ` +
        `${acts.bounty} answers in bounty events and ${acts.other} in other events, and the keyed option with the old table changes the same`
    );
    expect(compared).toBe(states.length * SEEDS.length * 4);
    expect(notes).toBeGreaterThan(0);
    expect(acts.bounty).toBeGreaterThan(0);
    expect(acts.other).toBeGreaterThan(0);
  }, 1_500_000);
});
