/**
 * LAW: opponentRecordSoftTendencyPriorShiftsRareSpots IS CHEAP (default OFF; 2027-01-01).
 * Decisions with opponentRecordSoftTendencyPriorShiftsRareSpots on cost under 1.5 times the same decisions off,
 * measured on against off on this machine (src/testing/relativeCost.ts).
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
import {
  decide,
  preflopJam,
  preflopOpen,
  preflopThreeBet,
  turnPotBet,
  VILLAIN,
} from './HorseOpponentStyle.contexts.test-support.js';

const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);
const ctx: RecordReadContext = { family: 'nlh', mode: 'tournament', size: 'hu', speed: 'table' };
const sec = emptyRecordSections();
for (let i = 0; i < 25; i++) {
  const inc = RECORD_FIELDS.map(() => 0);
  inc[idx('hands')] = 1;
  if (i < 22) inc[idx('vpip')] = 1;
  if (i < 18) inc[idx('pfr')] = 1;
  if (i < 15) {
    inc[idx('rfiOpp')] = 1;
    if (i < 12) inc[idx('rfi')] = 1;
  }
  if (i < 12) {
    inc[idx('betCheckedToOpp')] = 1;
    if (i < 9) inc[idx('betCheckedTo')] = 1;
  }
  if (i < 2) {
    inc[idx('foldTo3BetOpp')] = 1;
    if (i < 1) inc[idx('foldTo3Bet')] = 1;
  }
  applyRecordHand(sec, ctx, 1e6 + i, (1e6 + i).toString(16).padStart(12, '0'), inc);
}
const packet = {
  v: 1 as const,
  ctx,
  constants: OPPONENT_RECORD_CONSTANTS.version,
  opponents: { [VILLAIN]: opponentRecordRead({ nlh: sec }, ctx, OPPONENT_RECORD_CONSTANTS) },
};

describe('opponentRecordSoftTendencyPriorShiftsRareSpots is cheap', () => {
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
        decide(structuredClone(s), {
          ...(on ? { opponentRecordSoftTendencyPriorShiftsRareSpots: true } : {}),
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
    console.info(medianCostLine('opponentRecordSoftTendencyPriorShiftsRareSpots on / off', cost));
    expect(cost.ratio).toBeLessThan(1.5);
  }, 300_000);
});
