/**
 * LAW: omahaObservedManiacBetIsPricedOnHisOwnRecord IS CHEAP WHERE IT APPLIES (PLO lead-21 worker maniac21
 * 2026-12-17). With the option on, a heads-up PLO4/PLO5 cash turn or river decision facing a first wager reads the
 * bettor's opponent memory once, a handful of HUD statistics and the people prior's arithmetic a second time; the
 * exact-hand count is made once, as with the option off. Measured on river decisions against an observed maniac
 * with a full record, the engine's own decide, on against off, telemetry off and on (src/testing/relativeCost.ts):
 * on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { enableBrainTelemetry } from './BrainTelemetry.js';
import {
  BASE,
  BLUFFER,
  ON,
  decideSpot,
  useHud,
} from './anObservedManiacBetIsPricedOnHisOwnRecord.test-support.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

useHud({
  install: installDecisionHud,
  clear: clearDecisionHud,
  packetVersion: HUD_PACKET_VERSION,
  profileVersion: HUD_PROFILE_VERSION,
});

const RATIO = 3;
const NODES = [30, 40, 50, 60].flatMap((bet) =>
  ['QhJd4c5s2d', 'QdJh4s5c2c', 'Kc9d4c5s2d', 'AhKd4c5s2d'].map((hole) => [hole, bet] as const)
);

describe('LAW: omahaObservedManiacBetIsPricedOnHisOwnRecord is cheap where it applies', () => {
  enableBrainTelemetry();
  const decideAll = (opts: Record<string, unknown>, telemetry: boolean) => {
    for (const [hole, bet] of NODES)
      decideSpot(hole, bet, { ...opts, telemetry }, { maniac: true, hud: BLUFFER });
  };
  for (const telemetry of [false, true])
    it(`river decisions against an observed maniac, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => decideAll(ON, telemetry),
        () => decideAll(BASE, telemetry),
        { warmupRounds: 1, rounds: 5 }
      );
      console.info(
        `[observed maniac bet telemetry ${telemetry ? 'on' : 'off'}] ${NODES.length * 3} decisions: on ${(cost.subjectMs / (NODES.length * 3)).toFixed(3)} ms, off ${(cost.referenceMs / (NODES.length * 3)).toFixed(3)} ms, ratio ${cost.ratio.toFixed(2)}`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
