/**
 * LAW: THE BOMB-POT FACING-BET PRICE IS BOUNDED IN COST WHERE IT APPLIES (PLO-OWNER lead-14 BOMBPOT 2026-12-03,
 * omahaBombPotFacingBetIsPriced). Only a PLO5 two-board bomb-pot decision facing a wager reaches it; there it makes at
 * most three joint two-board equity reads. On the real in-scope nodes of its fixture, the engine's own decide, on
 * against off, telemetry off and on, measured with src/testing/relativeCost.ts: on costs less than RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import FIXTURE from './anOmahaBombPotFacingBetIsPriced.fixture.json';

const RATIO = 3;
const FX = FIXTURE as unknown as ComplaintFixture;
const OPTION = 'omahaBombPotFacingBetIsPriced';

describe('LAW: the bomb-pot facing-bet price is bounded in cost where it applies', () => {
  const states = [12, 20].map((ord) => stateAt(FX, FX.actions.find((a) => a.ord === ord)!));
  const prof = replayProfiles('cash').find((p) => p.live)!;
  for (const telemetry of [false, true])
    it(`two-board bomb pot, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const st of states) replayAt(st, prof, [1, 2, 3], { [OPTION]: true, telemetry });
        },
        () => {
          for (const st of states) replayAt(st, prof, [1, 2, 3], { telemetry });
        },
        { warmupRounds: 1, rounds: 5 }
      );
      console.info(
        `[bomb-pot price telemetry ${telemetry ? 'on' : 'off'}] ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
