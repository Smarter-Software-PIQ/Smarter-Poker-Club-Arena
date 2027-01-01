/**
 * LAW: A TOURNAMENT CONTEXT THAT SAYS IT IS NOT COMPLETE, OR NOT CAPTURED, IS NEVER READ AS ONE (2026-12-28, PLO
 * lead-28 bbcall3). Root cause: docs/horse-root-causes.d/a-replayed-tournament-context-carried-no-incomplete-mark.md
 *
 * The guards asked "schema 1 and not complete", so a record that refused itself in other words, without a schema, went
 * through. One question now serves them (HorseTournamentPreflop.tournamentContextRefusesItself).
 *  A  what it refuses, whatever the schema; a bare captured stage says nothing against itself and stays readable.
 *  B  the big-blind call stands aside on a stage that was not captured and acts on the same spot when it was.
 *  C  a live context always states schema 1 and a status, so for live nothing moved: old guard and new guard agree on
 *     every such context. The two receipts live already counts tell a decision without the marks: every tournament
 *     decision fires decide_tournament, one with the marks fires phase6_tournament_context too, so the first less the
 *     second is 0 for live.
 *  D  no engine file asks the old question by hand again.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import { BIG_BLIND_CALL_OPTION } from './HorseHoldemTournamentBigBlindCall.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type Act,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { tournamentContextRefusesItself } from './HorseTournamentPreflop.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

/** Nine dealt, the button opens to 2.2 bb, the big blind holds 11 bb: the option's own node. */
function decide(cls: string, on: boolean, tournament: Record<string, unknown>) {
  const seats = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const preflop: Act[] = seats
    .filter((s) => s !== 9)
    .map((s) => (s === 7 ? [s, 'raise', 220] : [s, 'fold', 0]));
  const { gs, player } = buildRaiseDefenceSpot({
    bb: 100,
    seats,
    dealer: 7,
    hero: 9,
    heroCards:
      cls.length === 2 || cls.endsWith('o') ? `${cls[0]}c${cls[1]}d` : `${cls[0]}c${cls[1]}c`,
    stacks: { ...Object.fromEntries(seats.map((s) => [s, 3000])), 9: 1100 },
    preflop,
    ante: 'bba',
    playersLeft: 60,
    spotsPaid: 6,
  });
  const t = gs.tournament as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(tournament)) {
    if (v === undefined) delete t[k];
    else t[k] = v;
  }
  HorseMind.reset();
  seedFastRandom(1);
  seedHorseBetSizeRandom(2);
  seedHorseTimingRandom(3);
  drainFires();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      player,
      gs,
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        [BIG_BLIND_CALL_OPTION]: on,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: 1795000000000,
      } as never
    )
  );
  return { action: String(d.action), fires: drainFires().map((f) => f.feature) };
}
const SOME = HOLDEM_CLASSES.filter((_, i) => i % 6 === 1);
const LIVE = { schemaVersion: 1, contextStatus: 'complete' };
const STAGE_ONLY = { schemaVersion: undefined, contextStatus: undefined, status: 'captured' };
const NOT_CAPTURED = { ...STAGE_ONLY, status: 'unavailable' };
const changes = (tournament: Record<string, unknown>) =>
  SOME.filter((c) => decide(c, true, tournament).action !== decide(c, false, tournament).action)
    .length;

describe('a tournament context that refuses itself', () => {
  it('A: is refused whatever its schema; a bare captured stage is not', () => {
    for (const contextStatus of ['incomplete', 'warming', 'stale', 'partial', null])
      for (const schemaVersion of [undefined, 1, 2])
        for (const status of [undefined, 'captured', 'unavailable'])
          expect(
            tournamentContextRefusesItself({ schemaVersion, contextStatus, status } as never)
          ).toBe(true);
    expect(tournamentContextRefusesItself({ schemaVersion: 1 })).toBe(true);
    expect(tournamentContextRefusesItself({ status: 'unavailable' } as never)).toBe(true);
    expect(tournamentContextRefusesItself({ status: 'not_applicable' } as never)).toBe(true);
    expect(tournamentContextRefusesItself(LIVE)).toBe(false);
    expect(tournamentContextRefusesItself({ status: 'captured' } as never)).toBe(false);
    expect(tournamentContextRefusesItself({})).toBe(false);
  });

  it('B: the big-blind call stands aside on a stage that was not captured, and acts when it was', () => {
    expect(changes(LIVE)).toBeGreaterThan(3);
    expect(changes(STAGE_ONLY)).toBeGreaterThan(3);
    expect(changes(NOT_CAPTURED)).toBe(0);
    expect(changes({ schemaVersion: undefined, contextStatus: 'incomplete' })).toBe(0);
  }, 120_000);

  it('C: for a context with the live marks the old question and the new one agree, and the two receipts are level', () => {
    const old = (t: { schemaVersion?: unknown; contextStatus?: unknown }) =>
      t.schemaVersion === 1 && t.contextStatus !== 'complete';
    for (const contextStatus of ['complete', 'incomplete', 'warming', 'stale']) {
      const t = { schemaVersion: 1, contextStatus };
      expect(tournamentContextRefusesItself(t)).toBe(old(t));
      const { fires } = decide('K7s', false, t);
      expect(fires).toContain('decide_tournament');
      expect(fires).toContain('phase6_tournament_context');
    }
    const { fires } = decide('K7s', false, STAGE_ONLY);
    expect(fires).toContain('decide_tournament');
    expect(fires).not.toContain('phase6_tournament_context');
  }, 60_000);

  it('D: no engine file asks "schema 1 and not complete" by hand; of the two listed one also asks for a captured stage, one is open', () => {
    const dir = new URL('./', import.meta.url);
    const asks = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) =>
        /schemaVersion === 1 &&\s*\w+\.contextStatus !== 'complete'/.test(
          readFileSync(new URL(f, dir), 'utf8')
        )
      );
    // KNOWN OPEN: HorseHeadsUpStackInPlay.ts came with #14819 beside this repair (its option is OFF) and still asks the
    // old question. Its conditions are listed in theTwoRouteGatesAnswerAlike.census.json, so the two change together.
    expect(asks).toEqual(['HorseHeadsUpStackInPlay.ts', 'HorseOmahaCommitZoneReraisePrice.ts']);
    expect(readFileSync(new URL(asks[1]!, dir), 'utf8')).toContain(
      "if (t.status !== undefined && t.status !== 'captured') return false;"
    );
  });
});
