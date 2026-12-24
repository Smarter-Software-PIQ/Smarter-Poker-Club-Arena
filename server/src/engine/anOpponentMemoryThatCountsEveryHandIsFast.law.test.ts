/**
 * LAW: opponentMemoryCountsEveryHand IS CHEAP ON A DECISION (adapt26, 2026-12-22; bar C2 of BARS-EVERYHAND.md). With the
 * option on a decision enters one frame, a Hold'em cash bet-record read adds one row, and a style read adds one row to
 * its reference. Measured on real recorded river folds that read the record and on a flop raise that reads the style, the
 * engine's own decide, on against off (src/testing/relativeCost.ts). Telemetry off: at most 1.10 times. Telemetry on, a
 * decision that took such a hand is made again with the option off for its per-hand receipt: at most 3 times. The load
 * itself never runs on a decision (HorseEveryHandBoot).
 *
 * MEASURED UNTIL IT HAS SETTLED (2026-12-24, worker fix28). The true quotient with telemetry off is 1.00 (0.98 to 1.03 in
 * 12 runs alone). On a shared runner one block of 41 rounds read it as 1.1017 against 1.10 and failed the merge check of
 * two unrelated pull requests: the off arm read 21.7 ms there and 15.9 ms in the next test of this file, so neither
 * minimum was a floor. The measurement now goes on, block by block, until neither minimum improves (relativeCost.ts
 * `settle`: the stop rule reads each minimum, never the quotient), and a measurement that has not settled at its cap
 * FAILS with both minima. The limits are unchanged, and the last test proves the law still fails a real cost: the same
 * decisions with about a fifth more real work on the option's side read above 1.10 every time.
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
  /** The quotient, measured until both minima have settled; not settled at the cap is a failure, never a pass. */
  const settledCost = (name: string, subject: () => void, reference: () => void): number => {
    const cost = measureRelativeCost(subject, reference, {
      warmupRounds: 5,
      rounds: 41,
      // a block may improve a minimum by up to 2% and still count as settled (at 7 ms, 1% is the clock's own jitter:
      // 1 run in 10 alone went to the eighth block); the cap is 12 blocks, 492 rounds a side
      settle: { tolerance: 0.02, maxBlocks: 12 },
    });
    console.info(
      `[every-hand memory, ${name}] on ${cost.subjectMs.toFixed(2)} ms, off ${cost.referenceMs.toFixed(2)} ms, ratio ${cost.ratio.toFixed(3)}, ${cost.blocks} blocks`
    );
    expect(
      cost.settled,
      `not settled after ${cost.blocks} blocks of 41 rounds (the cap): the minima were still falling (on ${cost.subjectMs.toFixed(2)} ms, off ${cost.referenceMs.toFixed(2)} ms), so their quotient ${cost.ratio.toFixed(3)} is a reading of the machine, not of the code. Not a pass: run the file again alone.`
    ).toBe(true);
    return cost.ratio;
  };
  for (const [telemetry, limit] of [
    [false, 1.1],
    [true, 3],
  ] as const)
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs at most ${limit} times off`, () => {
      const ratio = settledCost(
        `telemetry ${telemetry ? 'on' : 'off'}`,
        () => run(true, telemetry),
        () => run(false, telemetry)
      );
      expect(ratio).toBeLessThan(limit);
    }, 300_000);

  it('the measurement fails a real cost: a fifth more real work on the option\u2019s side reads above 1.1', () => {
    // the same decisions with the option on, and then a fifth of them again: real work of the measured kind
    const extra = nodes.slice(0, Math.ceil(nodes.length / 5));
    const again = () => {
      for (const { st } of extra)
        replayAt(st, prof, [1, 7, 42], {
          ...FIX.productionOpts,
          holdemRiverFacingBetPriorIsPeopleMeasured: true,
          mind: true,
          observeMind: false,
          telemetry: false,
          opponentMemoryCountsEveryHand: true,
        });
    };
    const ratio = settledCost(
      'a fifth more work',
      () => {
        run(true, false);
        again();
      },
      () => run(false, false)
    );
    expect(ratio).toBeGreaterThan(1.1);
  }, 300_000);
});
