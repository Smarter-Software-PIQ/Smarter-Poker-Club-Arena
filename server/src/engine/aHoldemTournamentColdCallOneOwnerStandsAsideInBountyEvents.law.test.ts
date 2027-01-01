/**
 * LAW (PLO lead-28 worker item13b28, 2026-12-27): WITH ITS SCOPE ON, THE ONE-OWNER COLD-CALL PRICE ACTS ONLY IN EVENTS THAT
 * ARE NOT BOUNTY EVENTS, AND A BOUNTY EVENT IS DECIDED EXACTLY AS WITH THAT OPTION OFF
 * (holdemTournamentColdCallOneOwnerStandsAsideInBountyEvents, default OFF; a scope of
 * holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead; wired in HorseLogic.ts: coldCallOneOwnerIsOn, the one read of
 * the one-owner option by the decision, asked by coldCallGivesWay and coldCallOwnsTheHeadChartCall).
 *
 * Why it exists: the one-owner option's table of how players behind answer an all in has no key for the kind of event.
 * It holds in events that are not bounty events and is too low in bounty events since the knockout-head option went on
 * (docs/horse-root-causes.d/the-cold-call-table-has-no-key-for-the-kind-of-event.md). A switch is all or nothing, so the
 * events where the table holds have this switch of their own.
 *
 * A bounty event is what the grade calls one: tournaments.is_pko or is_bounty or is_mystery_bounty (the grader's
 * pull_bounty.py), which the live context builder copies into the public stage as isPko, isBounty, isMysteryBounty
 * (TournamentBrainContext; held below on its source). Nothing else makes an event a bounty event here: not a bounty
 * factor, not a head figure.
 *
 * Every decision test runs HorseLogic.decide. Inputs: the recorded decisions are the repository's real nodes as recorded
 * (1,019 in bounty events and 647 in others on 2026-12-27), their flags are the recorder's; the built first calls are the
 * one-owner law's own (the regular pool per final chip is computed by the producer finalPoolPerChipOfRow, the bounty
 * block is the repository's test support), built once as a bounty event and once with the three flags false. The live
 * context builder itself (deriveContext) reads the database and cannot be called here.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic } from './HorseLogic.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import { HAND_OPTION_RECEIPT_OPTIONS } from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { functionText } from '../testing/horseOptionDecisionChains.js';
import {
  REPO,
  SCOPE,
  OPT,
  KO,
  loadBase,
  decide,
  bountyEvent,
  realStates,
  built,
  CLASSES,
  PLAIN,
  builtBounty,
  builtPlain,
} from './aHoldemTournamentColdCallOneOwnerStandsAsideInBountyEvents.test-support.js';

beforeAll(loadBase);

describe('LAW: with its scope on, the one-owner cold-call price acts only in events that are not bounty events', () => {
  it('ships dark, as a scope: its cost law, its per-hand rule receipt, and the sets are both there', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(SCOPE);
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(SCOPE);
    expect(OPTION_COST_LAWS[SCOPE]).toBe(
      'engine/aHoldemTournamentColdCallOneOwnerStandsAsideInBountyEvents.law.test.ts'
    );
    const real = realStates();
    expect(real.filter(bountyEvent).length).toBeGreaterThanOrEqual(900);
    expect(real.filter((s) => !bountyEvent(s)).length).toBeGreaterThanOrEqual(600);
    expect(builtBounty().every(bountyEvent)).toBe(true);
    expect(builtPlain().some(bountyEvent)).toBe(false);
  });

  it('the decision reads the one-owner option at one place, the scope gate, and the gate reads the three public flags the context builder copies from the event row', () => {
    const file = 'server/src/engine/HorseLogic.ts';
    const src = readFileSync(join(REPO, file), 'utf8');
    // any other read of the one-owner option by the decision would act in a bounty event with the scope on
    expect(src.split(`opts.${OPT}`).length - 1).toBe(1);
    expect(src.split(`opts.${SCOPE}`).length - 1).toBe(1);
    const flat = (x: string) => x.replace(/\s+/g, ' ');
    const gate = flat(functionText(file, src, 'coldCallOneOwnerIsOn') ?? '');
    expect(gate).toContain(`if (opts.${OPT} !== true) return false;`);
    expect(gate).toContain(`if (opts.${SCOPE} !== true) return true;`);
    expect(gate).toContain(
      'if (!(t?.isPko === true || t?.isBounty === true || t?.isMysteryBounty === true)) return true;'
    );
    for (const fn of ['coldCallGivesWay', 'coldCallOwnsTheHeadChartCall'])
      expect(flat(functionText(file, src, fn) ?? ''), fn).toContain(
        'coldCallOneOwnerIsOn(gs, opts,'
      );
    const builder = flat(
      readFileSync(join(REPO, 'server/src/services/TournamentBrainContext.ts'), 'utf8')
    );
    expect(builder).toContain(
      'isPko: row.is_pko === true, isBounty: row.is_bounty === true, isMysteryBounty: row.is_mystery_bounty === true,'
    );
  });

  it('costs at most 1.5x the decision without it, in bounty events and in others (src/testing/relativeCost.ts)', () => {
    const states = [
      ...CLASSES.map((h) => built(h, 48_000)),
      ...CLASSES.map((h) => built(h, 48_000, PLAIN)),
    ];
    const all = (opts: Record<string, unknown>) => () => {
      for (const st of states) decide(st, opts, 1);
    };
    const cost = measureRelativeCost(
      all({ [KO]: true, [OPT]: true, [SCOPE]: true }),
      all({ [KO]: true, [OPT]: true }),
      { warmupRounds: 3, rounds: 15 }
    );
    console.info(`cost ratio ${cost.ratio.toFixed(3)}`);
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 600_000);
});
