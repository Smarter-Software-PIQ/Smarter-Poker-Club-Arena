/**
 * LAW: omahaBettorRecordCoversRaisesAndEveryHand IS CHEAP WHERE IT APPLIES (PLO lead-20 worker plo-horsebettor
 * 2026-12-13). With the option on, a PLO4/PLO5 cash turn or river decision that faces a bet enters one frame; each read
 * of the per-bettor record adds one row of the every-hand layer to the recent row, and a raise makes one more record
 * read. Measured on real-shaped river decisions that read the record (a bluff catcher facing a bet, and facing a raise
 * of its own bet), the engine's own decide, on against off, telemetry off and on (src/testing/relativeCost.ts): on
 * costs at most RATIO times off. The layer's one-off build is measured by the worker
 * (omaha_bettor_record_load_build_ms_<game> / _slice_ms), never on a decision.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import {
  omahaBetReadEveryHandBuilder,
  omahaBetReadLearn,
  omahaBetReadReset,
} from './HorseOmahaBetRead.js';
import { AIR5, SET5, bettorSpot, shownHandOf } from './HorseBettorRecord.test-support.js';

const VILLAIN = '10000000-0000-4000-8000-00000000cr21';
const BASE = { omahaFacingBetEv: true, omahaFacingBetPriorIsPeopleMeasured: true };
// 3, as theOmahaPeopleTablesPerPlayerAreFast: with telemetry armed a decision that read the layer or a raise cell is
// made again with the option off for its per-hand receipt (the counterfactual); telemetry off it is one frame
const RATIO = 3;
const NOW = Date.UTC(2026, 11, 13, 12);

describe('LAW: omahaBettorRecordCoversRaisesAndEveryHand is cheap where it applies', () => {
  omahaBetReadReset();
  // the recent store: 30 people whose river bets and raises showed value
  for (let i = 0; i < 30; i++) {
    omahaBetReadLearn(shownHandOf(`pop-b-${i}`, 'plo5', `p${i}`, SET5, { atMs: NOW - 1000 * i }));
    omahaBetReadLearn(
      shownHandOf(`pop-r-${i}`, 'plo5', `p${i}`, SET5, { raise: true, atMs: NOW - 1000 * i })
    );
  }
  // the every-hand layer: 200 hands, half of them the villain's bets and raises
  const b = omahaBetReadEveryHandBuilder('plo5', {
    sinceMs: NOW - 72 * 3_600_000,
    throughMs: NOW,
    nowMs: NOW,
  })!;
  b.add(
    Array.from({ length: 200 }, (_, i) =>
      shownHandOf(`c-${i}`, 'plo5', i % 2 ? VILLAIN : `p${i % 30}`, i % 3 ? AIR5 : SET5, {
        raise: i % 4 < 2,
        origin: 'horse_policy',
        atMs: NOW - 60_000 * (i + 1),
      })
    )
  );
  b.commit();
  const nodes = [
    ...[30, 40, 50, 60].flatMap((bet) =>
      ['QhJd4c5s2d', 'QdJh4s5c2c', 'Kc9d4c5s2d'].map((hole) => bettorSpot('plo5', hole, bet))
    ),
    ...[60, 90, 140].flatMap((bet) =>
      ['QhJd4c5s2d', '8h8c4c5s2d', 'KsQd4c5s2d'].map((hole) =>
        bettorSpot('plo5', hole, bet, { raise: true })
      )
    ),
  ];
  const decideAll = (opts: Record<string, unknown>, telemetry: boolean) => {
    for (const n of nodes) {
      seedFastRandom(7);
      HorseMind.reset();
      HorseLogic.decide(n.hero, n.gs as never, 'balanced', {}, {
        telemetry,
        mind: true,
        ...opts,
      } as never);
    }
  };
  for (const telemetry of [false, true])
    it(`record-reading river decisions, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => decideAll({ ...BASE, omahaBettorRecordCoversRaisesAndEveryHand: true }, telemetry),
        () => decideAll(BASE, telemetry),
        { warmupRounds: 1, rounds: 5 }
      );
      console.info(
        `[bettor record telemetry ${telemetry ? 'on' : 'off'}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(3)} ms, off ${(cost.referenceMs / nodes.length).toFixed(3)} ms, ratio ${cost.ratio.toFixed(3)}`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
