/**
 * LAW: holdemTournamentColdCallOneOwnerStandsAsideInBountyEvents is the option off in a bounty event and the option on in every other.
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
  OPT,
  OLD,
  KO,
  ASIDE,
  ONE_OWNER_RECEIPT,
  SEEDS,
  loadBase,
  decide,
  bountyEvent,
  built,
  JAMS,
  CLASSES,
  allStates,
  same,
  withoutAside,
} from './aHoldemTournamentColdCallOneOwnerStandsAsideInBountyEvents.test-support.js';

beforeAll(loadBase);

describe('LAW: with its scope on, the one-owner cold-call price acts only in events that are not bounty events', () => {
  it('in a bounty event scope + option is the option off: answer, draw, note and every receipt but the scope counter; and the option alone does act there', () => {
    const states = allStates().filter(bountyEvent);
    let optionActs = 0;
    let handOffs = 0;
    let asides = 0;
    let compared = 0;
    for (const st of states)
      for (const seed of SEEDS)
        for (const arm of [{}, { [KO]: true }, { [KO]: true, [OLD]: true }, { [OLD]: true }]) {
          const off = decide(st, arm, seed);
          const scoped = decide(st, { ...arm, [OPT]: true, [SCOPE]: true }, seed);
          same(withoutAside(scoped), off);
          // no receipt of the one-owner option but the scope's own counter
          expect(scoped.fires.filter((f) => ONE_OWNER_RECEIPT.test(f) && f !== ASIDE)).toEqual([]);
          if (scoped.fires.includes(ASIDE)) asides++;
          compared++;
          if (!(KO in arm) || OLD in arm) continue;
          // not vacuous: unscoped, the option changes answers in this set, at the table's call and at the hand-off
          const on = decide(st, { ...arm, [OPT]: true }, seed);
          if (on.answer !== off.answer) optionActs++;
          if (on.fires.includes('holdem_tournament_cold_call_one_owner_head_call_fold')) handOffs++;
        }
    console.info(
      `bounty events: ${states.length} decisions, ${compared} compared; the unscoped option changes ${optionActs} answers ` +
        `(${handOffs} at the hand-off); the scope stood aside ${asides} times`
    );
    expect(compared).toBe(states.length * SEEDS.length * 4);
    expect(optionActs).toBeGreaterThanOrEqual(30);
    expect(handOffs).toBeGreaterThanOrEqual(30);
    expect(asides).toBeGreaterThanOrEqual(optionActs);
  }, 1_500_000);

  it('in every other event scope + option is the option on, receipt for receipt; and the option does act there', () => {
    const states = allStates().filter((s) => !bountyEvent(s));
    let optionActs = 0;
    let compared = 0;
    for (const st of states)
      for (const seed of SEEDS)
        for (const arm of [{}, { [KO]: true }, { [KO]: true, [OLD]: true }]) {
          const on = decide(st, { ...arm, [OPT]: true }, seed);
          const scoped = decide(st, { ...arm, [OPT]: true, [SCOPE]: true }, seed);
          same(scoped, on);
          expect(scoped.fires).not.toContain(ASIDE);
          compared++;
          if (!(OLD in arm) && on.answer !== decide(st, arm, seed).answer) {
            optionActs++;
            expect(on.answer.startsWith('fold')).toBe(true);
          }
        }
    console.info(
      `other events: ${states.length} decisions, ${compared} compared; the option changes ${optionActs} answers, scoped or not`
    );
    expect(compared).toBe(states.length * SEEDS.length * 3);
    expect(optionActs).toBeGreaterThan(0);
  }, 1_500_000);

  it('each of the three flags alone makes a bounty event, and nothing else does (a bounty factor or a head figure without a flag is not one)', () => {
    const none = { isPko: false, isBounty: false, isMysteryBounty: false };
    const kinds: [string, Record<string, unknown>, boolean][] = [
      ['isPko', { ...none, isPko: true }, true],
      ['isBounty', { ...none, isBounty: true }, true],
      ['isMysteryBounty', { ...none, isMysteryBounty: true, mysteryBountyStage: 'active' }, true],
      ['no flag, the bounty figures left in', none, false],
      [
        'flags absent',
        { isPko: undefined, isBounty: undefined, isMysteryBounty: undefined },
        false,
      ],
    ];
    for (const [name, flags, bounty] of kinds) {
      let optionActs = 0;
      for (const jam of JAMS)
        for (const h of CLASSES) {
          const st = built(h, jam, flags);
          expect(bountyEvent(st), name).toBe(bounty);
          for (const seed of SEEDS) {
            const off = decide(st, { [KO]: true }, seed);
            const on = decide(st, { [KO]: true, [OPT]: true }, seed);
            const scoped = decide(st, { [KO]: true, [OPT]: true, [SCOPE]: true }, seed);
            if (on.answer !== off.answer) optionActs++;
            if (bounty) same(withoutAside(scoped), off);
            else same(scoped, on);
          }
        }
      console.info(`${name}: the unscoped option changes ${optionActs} answers`);
      // not vacuous: the unscoped option changes answers there (a mystery event's head may be unreadable in a built
      // state, where the call stands for both arms: its equality is still held above)
      if (name !== 'isMysteryBounty') expect(optionActs, name).toBeGreaterThan(0);
    }
  }, 1_500_000);
});
