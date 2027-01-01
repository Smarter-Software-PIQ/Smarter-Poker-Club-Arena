/**
 * LAW: opponentRaiseReferenceCountsEverySeat IS CHEAP ON A DECISION (identity44, 2026-12-25; bar R4). On, a decision enters
 * one frame and a style read takes its reference from another map; with telemetry on, a decision whose raise signal moved is
 * made once more for its receipt. Real recorded Hold'em decisions with learned opponents, the engine's own decide, on
 * against off (src/testing/relativeCost.ts): at most 1.15 times without telemetry, 3 times with it.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind, readScopeOf } from './HorseMind.js';
import {
  loadSeededEstimateNodes,
  seededEstimateLiveOpts,
} from './HorseEstimatesAreSeededPerNode.test-support.js';

const nodes = loadSeededEstimateNodes()
  .filter((n) => n.gv === 'nlh' && n.mode === 'cash')
  .slice(0, 40);
const live = seededEstimateLiveOpts();

function learn(): void {
  HorseMind.reset();
  for (const n of nodes.slice(0, 10)) {
    const ids = n.gs.players.map((p) => p.user_id);
    for (let h = 0; h < 40; h++)
      HorseMind.observeHandComplete(
        `${n.k}:${h}`,
        ids.slice(0, 3).map((userId, j) => ({
          userId,
          stage: h % 2 ? 'flop' : 'turn',
          action: j === 0 ? 'bet' : j === h % 3 ? 'raise' : 'call',
          amount: 4 * (j + 1),
          isFullRaise: true,
          timestamp: h,
          origin: h % 2 ? 'horse_policy' : 'player',
        })) as never,
        2,
        null,
        readScopeOf('nlh', ids.length),
        false,
        { variant: 'nlh', boardCount: 1 } as never,
        undefined,
        'cash',
        true
      );
  }
}
const run = (on: boolean, telemetry: boolean) => (): void => {
  for (const n of nodes)
    HorseLogic.decide(
      structuredClone(n.player),
      structuredClone(n.gs),
      'grinder' as never,
      { aggression: 1, looseness: 1, bluffFreq: 1 } as never,
      {
        ...live,
        ...(on ? { opponentRaiseReferenceCountsEverySeat: true } : {}),
        mind: true,
        observeMind: false,
        telemetry,
      } as never
    );
};

describe('LAW: opponentRaiseReferenceCountsEverySeat is cheap on a decision', () => {
  it('measures real decisions', () => expect(nodes.length).toBeGreaterThanOrEqual(30));
  for (const [telemetry, ratio] of [
    [false, 1.15],
    [true, 3],
  ] as const)
    it(`telemetry ${telemetry ? 'on' : 'off'}: at most ${ratio} times`, () => {
      learn();
      const cost = measureRelativeCost(run(true, telemetry), run(false, telemetry), {
        warmupRounds: 2,
        rounds: 9,
        settle: { tolerance: 0.03, maxBlocks: 12 },
      });
      console.info(
        `[every-seat reference, telemetry ${telemetry ? 'on' : 'off'}] on ${cost.subjectMs.toFixed(1)} ms, off ${cost.referenceMs.toFixed(1)} ms, ratio ${cost.ratio.toFixed(3)}`
      );
      expect(
        cost.settled,
        'the minima were still falling at the cap: run the file again alone'
      ).toBe(true);
      expect(cost.ratio).toBeLessThan(ratio);
    }, 120_000);
});
