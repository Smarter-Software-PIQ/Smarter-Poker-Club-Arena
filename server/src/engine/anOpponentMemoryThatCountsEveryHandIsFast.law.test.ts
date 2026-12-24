/**
 * LAW: opponentMemoryCountsEveryHand IS CHEAP ON A DECISION (adapt26, 2026-12-22; bar C2 of BARS-EVERYHAND.md). With the
 * option on a decision enters one frame, a Hold'em cash bet-record read adds one row, and a style read adds one row to
 * its reference. Measured on real recorded river folds that read the record and on a flop raise that reads the style, the
 * engine's own decide, on against off (src/testing/relativeCost.ts). Telemetry off: at most 1.10 times. Telemetry on, a
 * decision that took such a hand is made again with the option off for its per-hand receipt: at most 3 times. The load
 * itself never runs on a decision (HorseEveryHandBoot).
 */
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { HorseMind } from './HorseMind.js';
import {
  holdemBetReadEveryHandBuilder,
  holdemBetReadLearn,
  holdemBetReadReset,
} from './HorseHoldemBetRead.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';

const FIX = JSON.parse(
  readFileSync(
    new URL('./HorseHoldemRiverFacingBetPriorIsPeopleMeasured.fixture.json', import.meta.url),
    'utf8'
  )
) as {
  nodes: Array<{ hand: ExtractedHand; ord: number }>;
  productionOpts: Record<string, unknown>;
};
const NOW = Date.UTC(2026, 11, 22, 18);
const OTHER = 'cccccccc-0000-4000-8000-000000000003';
const prof = replayProfiles('cash')[0];
const nodes = FIX.nodes.map((n) => {
  const action = n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction;
  const st = stateAt(n.hand, action);
  const opp = (st.gs.players as Array<{ seat: number; user_id: string; is_folded?: boolean }>).find(
    (p) => p.seat !== action.seat && !p.is_folded
  )!;
  return { st, opp: opp.user_id };
});
const act = (userId: string, stage: string, action: string, amount = 0) => ({
  userId,
  stage,
  action,
  amount,
  origin: 'horse_policy',
});
const handOf = (key: string, bettor: string, cards: string[]) => ({
  handKey: key,
  variant: 'nlh',
  mode: 'cash' as const,
  actions: [
    act(bettor, 'preflop', 'call', 2),
    act(OTHER, 'preflop', 'check'),
    act(OTHER, 'river', 'check'),
    act(bettor, 'river', 'bet', 3),
    act(OTHER, 'river', 'call', 3),
  ],
  board: ['Ahearts', 'Kdiamonds', '9clubs', '8spades', '3diamonds'],
  shown: new Map<string, unknown[]>([[bettor, cards]]),
  showdown: [{ user_id: bettor, mucked: false }],
  boardCount: 1,
  handTimestampMs: NOW - 60_000,
});

describe('LAW: opponentMemoryCountsEveryHand is cheap on a decision', () => {
  holdemBetReadReset();
  HorseMind.reset();
  HorseMind.armEveryHandStyleReference();
  for (const { opp } of nodes)
    for (let i = 0; i < 20; i++)
      holdemBetReadLearn(handOf(`a:${opp}:${i}`, opp, ['Aspades', 'Aclubs']) as never);
  const b = holdemBetReadEveryHandBuilder({ sinceMs: NOW - 72 * 3_600_000, throughMs: NOW });
  b.add(
    Array.from({ length: 4000 }, (_, i) =>
      handOf(
        `b:${i}`,
        i % 4 ? `${OTHER.slice(0, -4)}${1000 + (i % 900)}` : nodes[i % nodes.length]!.opp,
        ['7hearts', '6hearts']
      )
    ) as never
  );
  b.commit();
  for (let n = 0; n < 1000; n++)
    HorseMind.learnEveryHandStyleReference(
      `c:${n}`,
      [
        act(OTHER, 'flop', 'bet', 4),
        act(`${OTHER.slice(0, -1)}9`, 'flop', n % 9 ? 'call' : 'raise', 12),
      ] as never,
      'nlh',
      'cash',
      'full',
      false
    );
  afterAll(() => {
    holdemBetReadReset();
    HorseMind.reset();
  });
  const run = (on: boolean, telemetry: boolean) => {
    for (const { st } of nodes)
      replayAt(st, prof, [1, 7, 42], {
        ...FIX.productionOpts,
        holdemRiverFacingBetPriorIsPeopleMeasured: true,
        mind: true,
        observeMind: false,
        telemetry,
        ...(on ? { opponentMemoryCountsEveryHand: true } : {}),
      });
  };
  for (const [telemetry, limit] of [
    [false, 1.1],
    [true, 3],
  ] as const)
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs at most ${limit} times off`, () => {
      const cost = measureRelativeCost(
        () => run(true, telemetry),
        () => run(false, telemetry),
        // 9 rounds read a true 1.00 as 0.93 to 1.06 on a busy machine (and failed once among 182 files): 41 rounds'
        // fastest is the code's own cost. The limits are unchanged.
        { warmupRounds: 3, rounds: 41 }
      );
      console.info(
        `[every-hand memory, telemetry ${telemetry ? 'on' : 'off'}] on ${cost.subjectMs.toFixed(2)} ms, off ${cost.referenceMs.toFixed(2)} ms, ratio ${cost.ratio.toFixed(3)}`
      );
      expect(cost.ratio).toBeLessThan(limit);
    }, 300_000);
});
