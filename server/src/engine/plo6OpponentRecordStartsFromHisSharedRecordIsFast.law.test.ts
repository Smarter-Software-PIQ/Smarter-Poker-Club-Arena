/**
 * LAW: plo6OpponentRecordStartsFromHisSharedRecord IS CHEAP (default OFF; 2026-12-29). The option replaces the
 * PLO6 Omaha presumption disproof's 15-hand floor with a Beta tail lookup on the three-level shared-record posterior;
 * its decisions on cost under 1.5 times the same decisions off, measured on against off on this machine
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
import { decide, preflopOpen, VILLAIN } from './HorseOpponentStyle.contexts.test-support.js';

const idx = (f: string) => RECORD_FIELDS.indexOf(f as never);
const ctx: RecordReadContext = { family: 'plo6', mode: 'cash', size: 'hu', speed: 'table' };
const sec = emptyRecordSections();
for (let i = 0; i < 60; i++) {
  const inc = RECORD_FIELDS.map(() => 0);
  inc[idx('hands')] = 1;
  if (i < 4) inc[idx('pfr')] = 1;
  applyRecordHand(sec, ctx, 1e6 + i, (1e6 + i).toString(16).padStart(12, '0'), inc);
}
const packet = {
  v: 1 as const,
  ctx,
  constants: `${OPPONENT_RECORD_CONSTANTS.version}|${OPPONENT_RECORD_CONSTANTS.popVersions?.plo6 ?? ''}`,
  opponents: { [VILLAIN]: opponentRecordRead({ plo6: sec }, ctx, OPPONENT_RECORD_CONSTANTS) },
};

function plo6Spot(mode: 'cash' | 'tournament') {
  const s = structuredClone(preflopOpen(mode)) as unknown as Record<string, unknown>;
  s.gameVariant = 'plo6';
  const players = s.players as Array<{ cards?: string[] }>;
  if (players?.[0]) players[0].cards = ['As', 'Ks', 'Qh', 'Jh', 'Ts', '9s'];
  if (players?.[1]) players[1].cards = ['2c', '3d', '4h', '5s', '6c', '7d'];
  return s;
}

describe('plo6OpponentRecordStartsFromHisSharedRecord is cheap', () => {
  afterEach(() => {
    clearDecisionRecord();
    HorseMind.reset();
  });

  it('on costs under 1.5 times the same decisions off (relative cost)', () => {
    const spots = [plo6Spot('cash'), plo6Spot('tournament')];
    const run = (on: boolean) => {
      installDecisionRecord(packet);
      for (const s of spots) {
        decide(structuredClone(s) as never, {
          ...(on ? { plo6OpponentRecordStartsFromHisSharedRecord: true } : {}),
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
    console.info(medianCostLine('plo6OpponentRecordStartsFromHisSharedRecord on / off', cost));
    expect(cost.ratio).toBeLessThan(1.5);
  }, 300_000);
});
