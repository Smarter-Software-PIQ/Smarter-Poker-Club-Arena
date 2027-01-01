/**
 * LAW: opponentSampleGatesStartFromHisSharedRecord IS CHEAP (default OFF; 2026-12-28). The option replaces the
 * sample gate's raw count comparison with two Beta tail lookups on the three-level shared-record posterior; its
 * decisions on cost under 1.5 times the same decisions off, measured on against off on this machine
 * (src/testing/relativeCost.ts: a ratio, not a hand-timed bound).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import { medianCostLine, medianCostOf } from '../testing/medianCost.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
} from './opponentRecord/OpponentRecordDecision.js';
import { opponentRecordRead, type RecordReadContext } from './opponentRecord/OpponentRecordRead.js';
import { OPPONENT_RECORD_CONSTANTS } from './opponentRecord/OpponentRecordConstants.js';
import {
  RECORD_FIELDS,
  applyRecordHand,
  emptyRecordSections,
} from './opponentRecord/OpponentRecordSections.js';
import { raiser } from './maniacReadGrid.test-support.js';
import {
  decide,
  install,
  preflopJam,
  preflopOpen,
  preflopThreeBet,
  turnPotBet,
  VILLAIN,
} from './HorseOpponentStyle.contexts.test-support.js';

const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);
const ctx: RecordReadContext = { family: 'nlh', mode: 'tournament', size: 'hu', speed: 'table' };
const sec = emptyRecordSections();
for (let i = 0; i < 60; i++) {
  const inc = RECORD_FIELDS.map(() => 0);
  inc[idx('hands')] = 1;
  if (i < 50) inc[idx('pfr')] = 1;
  applyRecordHand(sec, ctx, 1e6 + i, (1e6 + i).toString(16).padStart(12, '0'), inc);
}
const packet = {
  v: 1 as const,
  ctx,
  constants: OPPONENT_RECORD_CONSTANTS.version,
  opponents: { [VILLAIN]: opponentRecordRead({ nlh: sec }, ctx, OPPONENT_RECORD_CONSTANTS) },
};

describe('opponentSampleGatesStartFromHisSharedRecord is cheap', () => {
  afterEach(() => {
    clearDecisionRecord();
    HorseMind.reset();
  });

  it('on costs under 1.5 times the same decisions off (relative cost)', () => {
    const spots = [
      preflopOpen('tournament'),
      preflopThreeBet('tournament'),
      preflopJam('tournament'),
      turnPotBet('tournament'),
    ];
    const run = (on: boolean) => {
      installDecisionRecord(packet);
      for (const s of spots) {
        install(
          {
            stats: { hands: 10, aggr: 10, passive: 0 },
            counters: raiser({ hands: 9, pfr: 1, rfi: 1 }),
          },
          'tournament'
        );
        decide(structuredClone(s), {
          holdemManiacSampleGate: true,
          ...(on ? { opponentSampleGatesStartFromHisSharedRecord: true } : {}),
        });
      }
      clearDecisionRecord();
      HorseMind.reset();
    };
    const cost = medianCostOf(() =>
      measureRelativeCost(
        () => run(true),
        () => run(false),
        { warmupRounds: 1, rounds: 3 }
      )
    );
    console.info(medianCostLine('opponentSampleGatesStartFromHisSharedRecord on / off', cost));
    expect(cost.ratio).toBeLessThan(1.5);
  }, 300_000);
});
