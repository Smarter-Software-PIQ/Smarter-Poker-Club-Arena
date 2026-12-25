/**
 * LAW: horsePreflopIsPricedNeverRolled IS BOUNDED IN COST WHERE IT APPLIES (lead-20 nocoin3, 2026-12-13).
 * The option adds one node hash, a stream save / seed / restore, a range-EV evaluation of each size function over its
 * own band (eleven candidates) and, at a mix, an exact class-table or seeded Omaha equity. Measured on real people-
 * present preflop decisions (the older preflop option's recorded nodes, read as data), the engine's own decide, on
 * against off, telemetry off and on (src/testing/relativeCost.ts): on costs at most RATIO times off.
 *
 * MEASURED UNTIL SETTLED (land30, 2026-12-24). Three rounds read it at 3.5 to 3.8; settled it was 3.9 to 4.2, over the limit.
 * A third of an option-on decision was scoring Omaha showdowns (scoreOmahaHiOfIdsOnRun, profiled), much of it five cards
 * that cannot beat the hand already found. Those are skipped now, every score is the same, and it settles at about 3.0.
 *
 * THE UNREAD PRICE (nlh31, 2026-12-25). Of that 3.0, 55% was the PLO elite 3-bet price (two seeded Omaha equities), worked
 * out for every Omaha decision facing a raise while only the elite 3-bet mix site reads it. It is priced on its first read
 * now (aHorsePreflopPricedPloThreeBetIsPricedOnlyWhereRead.law.test.ts); settled it reads 1.2 to 1.3. The limit moves from
 * 4 to 2: the code before this change (3.0 to 3.2 settled) does not meet it, so the unread price cannot come back unseen.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  loadPreflopDeterministicNodes,
  preflopDeterministicDecide,
} from './HorsePreflopDecisionIsDeterministic.test-support.js';

const RATIO = 2;
const ON = { horsePreflopIsPricedNeverRolled: true };

describe('LAW: horsePreflopIsPricedNeverRolled is fast where it applies (ratio <= 2)', () => {
  const nodes = loadPreflopDeterministicNodes();
  it('the measured decisions are preflop draw sites', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(240);
  });
  const arm = (on: boolean, telemetry: boolean) => () => {
    for (const n of nodes) preflopDeterministicDecide(n, on ? ON : {}, 1, false, telemetry);
  };
  /** The quotient once both minima have settled; not settled at the cap is a failure, never a pass. */
  const settledRatio = (name: string, subject: () => void, reference: () => void): number => {
    const cost = measureRelativeCost(subject, reference, {
      warmupRounds: 3,
      rounds: 7,
      settle: { tolerance: 0.02, maxBlocks: 20, maxMs: 120_000 },
    });
    console.info(
      `[preflop priced, ${name}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(2)} ms, off ${(cost.referenceMs / nodes.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO}), ${cost.blocks} blocks, settled ${cost.settled}`
    );
    expect(
      cost.settled,
      `not settled after ${cost.blocks} blocks (the cap): the minima were still falling, so ${cost.ratio.toFixed(2)} is a reading of the machine. Not a pass: run the file again alone.`
    ).toBe(true);
    return cost.ratio;
  };
  for (const telemetry of [false, true])
    it(`preflop decisions, telemetry ${telemetry ? 'on' : 'off'}: on costs at most 2x off`, () => {
      const name = `telemetry ${telemetry ? 'on' : 'off'}`;
      expect(settledRatio(name, arm(true, telemetry), arm(false, telemetry))).toBeLessThanOrEqual(
        RATIO
      );
    }, 300_000);

  it('a real cost fails it: the option-off decisions made twice more on the option\u2019s side', () => {
    const [on, off] = [arm(true, false), arm(false, false)];
    const more = () => {
      on();
      off();
      off();
    };
    expect(settledRatio('added cost', more, off)).toBeGreaterThan(RATIO);
  }, 300_000);
});
