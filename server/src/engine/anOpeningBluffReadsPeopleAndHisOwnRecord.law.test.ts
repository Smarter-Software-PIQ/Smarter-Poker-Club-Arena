/**
 * LAW: THE HOLD'EM OPENING BLUFF NEVER BETS ON THE BARE EQUILIBRIUM ANCHOR (holdemOpeningBluffIsPriced, default OFF;
 * sweep41 2026-12-25; docs/horse-root-causes.d/the-opening-bluff-read-no-people-and-no-sized-record.md).
 *
 * It read an opponent's fold as the bettor's break-even price: every bluff was then worth a sliver of blockers, an
 * opponent who never folds took 10.5 bb/100 from it, and his lifetime record of turn folds was never asked. Now it is
 * the price of the two live options (people's fold by line and size, his own sized record, the error of both), less
 * the equity a raise takes away. On real nodes after a flop wager:
 *  - an unread opponent: no bluff (people fold a turn bet there at about break-even);
 *  - an opponent who has never folded a turn bet: no bluff;
 *  - an opponent who folds nearly every turn bet: the bluff is made, one size on every seed.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import { restoreFastRandom, saveFastRandom } from './HorseEval.js';
import { holdemPeopleTurnRaiseShare } from './HorseHoldemPeopleTurnFold.js';
import { HorseMind } from './HorseMind.js';
import { HUD_NLH_RIVER_CONSUMERS, HUD_NLH_TURN_CONSUMERS } from '../services/OpponentHudStore.js';

const OPTION = 'holdemOpeningBluffIsPriced';
const BET = 'holdem_opening_bluff_bet';
const read = (f: string) =>
  JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8')) as {
    nodes: Array<{ hand: ExtractedHand; ord: number; expect: string }>;
    productionOpts: Record<string, unknown>;
  };
const TURN = read('./HorseHoldemTurnBluffIsPricedOnPeople.fixture.json');
const nodes = TURN.nodes.filter((n) => n.expect === 'none');
const SEEDS = [1, 7, 42];
const prof = replayProfiles('cash')[0];
const BASE = {
  ...TURN.productionOpts,
  holdemTurnBluffIsPricedOnPeople: true,
  holdemRiverBluffIsPricedOnPeople: true,
  mind: true,
  observeMind: false,
};

function withRecord<X>(record: { folds: number; opps: number } | null, f: () => X): X {
  const rng = saveFastRandom();
  HorseMind.setOmahaLifetimeStreetRecordProvider({
    unopenedWagerRecord: () => null,
    stabSizeRecord: () => null,
    firstWagerFoldRecord: () => record,
  });
  try {
    return f();
  } finally {
    HorseMind.setOmahaLifetimeStreetRecordProvider(null);
    restoreFastRandom(rng);
  }
}

describe('LAW: the opening bluff is priced on people and on his own sized record', () => {
  it('no bluff at an unread opponent or at one who never folds; a bluff at one who nearly always does', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(2);
    let bluffed = 0;
    for (const n of nodes) {
      const st = stateAt(n.hand, n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction);
      const run = (on: boolean) =>
        replayAt(st, prof, SEEDS, on ? { ...BASE, [OPTION]: true } : BASE);
      for (const record of [null, { folds: 0, opps: 60 }]) {
        const [off, on] = withRecord(record, () => [run(false), run(true)]);
        expect(on.receipts[BET] ?? 0, `${n.hand.handId} ${JSON.stringify(record)}`).toBe(0);
        expect(on.kinds).toEqual(off.kinds);
      }
      const folder = withRecord({ folds: 54, opps: 60 }, () => run(true));
      if ((folder.receipts[BET] ?? 0) > 0) {
        bluffed++;
        expect(folder.kinds).toEqual({ raise: SEEDS.length });
      }
    }
    expect(bluffed).toBeGreaterThanOrEqual(2);
  });

  it('his lifetime turn and river records reach the decision while the option is switched', () => {
    expect(HUD_NLH_TURN_CONSUMERS).toContain(OPTION);
    expect(HUD_NLH_RIVER_CONSUMERS).toContain(OPTION);
  });

  it("people's raise share is a probability, and a lead into the flop bettor is raised most", () => {
    for (const ratio of [0.33, 0.5, 0.75, 1.3])
      for (const line of ['agg', 'vsAgg', 'chk'] as const) {
        const p = holdemPeopleTurnRaiseShare(line, ratio);
        expect(p).toBeGreaterThanOrEqual(0);
        expect(p).toBeLessThan(0.3);
      }
    expect(holdemPeopleTurnRaiseShare('vsAgg', 0.5)).toBeGreaterThan(
      holdemPeopleTurnRaiseShare('chk', 0.5)
    );
    expect(holdemPeopleTurnRaiseShare('agg', 0)).toBe(0);
  });
});
