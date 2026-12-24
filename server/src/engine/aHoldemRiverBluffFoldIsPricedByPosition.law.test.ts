/**
 * LAW: THE NLH CASH RIVER BLUFF READS THE RECENT CROWD'S FOLD BY POSITION, AND A HAND THAT PLAYS THE BOARD NEVER
 * BLUFFS UNLESS MAKING A TIE FOLD PAYS (holdemRiverBluffFoldIsPricedByPosition; default OFF, read `=== true`; PLO lead-24
 * worker rivbluff24 2026-12-22; docs/horse-option-authority.d/holdemRiverBluffFoldIsPricedByPosition.md).
 *
 *  1. THE TABLE: a rolling 14 days, people only, each person once, on top of the live multiplier; a cell that fails the
 *     mix-of-people test (10 people, nobody over 0.30, beyond one standard error with and without the most frequent
 *     person) is its parent, and the last parent is the live average (ratio 1).
 *  2. REAL RECORDED BETS: off (absent, false, truthy non-boolean) is the live option exactly; on, the bluff after a
 *     checked turn from out of position stops, the in-position bluff stays, a hand that beats no holding checks; the
 *     option alone, without the live option, does nothing; an over-folder's own record keeps the bluff.
 *  3. COST: bounded against the same decision with the option off.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import recentTable from './HorseHoldemPeopleRiverFoldRecentTables.json' with { type: 'json' };
import liveTable from './HorseHoldemPeopleRiverFoldTables.json' with { type: 'json' };
import {
  holdemPeopleRiverFoldMultiplier,
  HOLDEM_PEOPLE_RIVER_FOLD_PRIOR_OPPS,
} from './HorseHoldemPeopleRiverFold.js';
import {
  holdemPeopleRiverRecentRatio,
  holdemRiverRecentCellReadable,
  type HoldemRiverRecentCell,
} from './HorseHoldemPeopleRiverFoldRecent.js';
import {
  HOLDEM_RIVER_CR_TIE_FOLD,
  HOLDEM_RIVER_CR_TIE_RAISE,
  holdemRiverCrBeatsAny,
  holdemRiverCrChopBetGain,
} from './HorseHoldemRiverChopAndRaise.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import { fastRandom, restoreFastRandom, saveFastRandom } from './HorseEval.js';
import { pinnedRawSeeds } from './harnessStreamSeed.js';
import { HorseMind } from './HorseMind.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
// @ts-expect-error: the repository fit is a plain module
import * as fit from '../../../scripts/ops/holdem-people-river-fold-recent-fit.mjs';

const OPTION = 'holdemRiverBluffFoldIsPricedByPosition';
const LIVE = 'holdemRiverBluffIsPricedOnPeople';
const BET = 'holdem_river_people_bluff_bet';
const CHANGED = 'holdem_river_bluff_by_position_changed';
const TIE = 'holdem_river_bluff_by_position_tie_check';
const RATIO_DECISION = 1.5;
interface Node {
  hand: ExtractedHand;
  ord: number;
  expect: 'tie' | 'stops' | 'keeps';
}
const read = (f: string) => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'));
const NODES = read('./HorseHoldemRiverBluffFoldIsPricedByPosition.fixture.json').nodes as Node[];
const PROD = {
  ...(read('./HorseHoldemRiverBluffIsPricedOnPeople.fixture.json').productionOpts as object),
  [LIVE]: true,
};
const DECL = read(`./horseOptions/declared/${OPTION}.json`);
const T = recentTable as unknown as {
  source: { from: string; to: string };
  cells: Record<string, HoldemRiverRecentCell>;
};
const prof = replayProfiles('cash')[0]!;
// Pinned raw stream (docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md P25): a code path, not a measurement.
const SEEDS = pinnedRawSeeds([1, 7, 42]);
const stateOf = (n: Node) =>
  stateAt(n.hand, n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction);

describe('the table and the mix-of-people test', () => {
  it('every cell says why it is read or not, and a cell that is not read is its parent', () => {
    let refused = 0;
    for (const [key, c] of Object.entries(T.cells)) {
      expect(holdemRiverRecentCellReadable(c), key).toBe(c.read);
      expect(fit.mixTest(c), key).toBe(c.read);
      const [, position, line] = key.split('|');
      const parent = line
        ? T.cells[`river|${position}`]!.read
          ? T.cells[`river|${position}`]!.rho
          : 1
        : 1;
      if (!c.read) {
        refused++;
        expect(c.rho, key).toBeCloseTo(parent, 6);
      }
      const asked = holdemPeopleRiverRecentRatio(
        position === 'ip',
        (line ?? null) as 'agg' | 'chk' | 'vsAgg' | null
      );
      expect(asked, key).toBeCloseTo(c.read ? c.rho : parent, 6);
    }
    expect(refused).toBeGreaterThan(0);
  });

  it('a cell with 9 people, one person over 0.30, one that needs its top person, or inside one error is refused', () => {
    const ok: HoldemRiverRecentCell = {
      people: 12,
      answers: 30,
      topShare: 0.2,
      actual: 0.2,
      expected: 0.5,
      diff: -0.3,
      se: 0.1,
      diffNoTop: -0.28,
      seNoTop: 0.1,
      read: true,
      rho: 0.6,
    };
    const ratio = (c: HoldemRiverRecentCell | undefined, coarse?: HoldemRiverRecentCell) =>
      holdemPeopleRiverRecentRatio(false, 'chk', {
        ...(c ? { 'river|oop|chk': c } : {}),
        ...(coarse ? { 'river|oop': coarse } : {}),
      });
    expect(ratio(ok)).toBe(0.6);
    for (const bad of [
      { people: 9 },
      { topShare: 0.31 },
      { diffNoTop: -0.05 },
      { diffNoTop: 0.28 },
      { diff: -0.09 },
      { rho: Number.NaN },
    ]) {
      expect(ratio({ ...ok, ...bad }), JSON.stringify(bad)).toBe(1);
      expect(ratio({ ...ok, ...bad }, { ...ok, rho: 0.8 }), JSON.stringify(bad)).toBe(0.8);
    }
    expect(ratio(undefined)).toBe(1);
  });

  it('the fit counts each person once, never a Horse, and expects exactly what the live module prices', () => {
    for (const line of ['agg', 'chk', 'vsAgg'] as const)
      for (const ratio of [0.2, 0.39, 0.4, 0.5, 0.69, 0.7, 1, 1.1, 1.3])
        expect(
          fit.liveMultiplierOf(liveTable, 'river', line, ratio, HOLDEM_PEOPLE_RIVER_FOLD_PRIOR_OPPS)
        ).toBeCloseTo(holdemPeopleRiverFoldMultiplier(line, ratio).m, 12);
    // one person with 20 folds and two who never fold: a third, not twenty of twenty-two
    const c = fit.crowdOf([
      ...Array.from({ length: 20 }, () => ({ user: 'a', fold: 1, expected: 0.5 })),
      { user: 'b', fold: 0, expected: 0.5 },
      { user: 'c', fold: 0, expected: 0.5 },
    ]);
    expect(c.actual).toBeCloseTo(1 / 3, 12);
    expect(c.diffNoTop).toBeCloseTo(-0.5, 12);
    const hand = (horse: boolean, t = false) => ({
      t,
      pl: [
        ['x', true],
        ['y', horse],
      ],
      ac: [
        ['x', 'river', 'check', 0, 10, 0, 2],
        ['y', 'river', 'check', 0, 10, 0, 2],
      ],
    });
    const bet = (h: ReturnType<typeof hand>, first: string) => ({
      ...h,
      ac: [
        ...(first === 'x' ? [] : [['x', 'river', 'check', 0, 10, 0, 2]]),
        [first, 'river', 'bet', 5, 10, 0, 2],
        [first === 'x' ? 'y' : 'x', 'river', 'fold', 0, 15, 5, 2],
      ],
    });
    expect(fit.recentAnswerOf(bet(hand(false), 'x'))).toMatchObject({ position: 'oop', fold: 1 });
    expect(fit.recentAnswerOf(bet(hand(true), 'x'))).toBeNull();
    expect(fit.recentAnswerOf(bet(hand(false, true), 'x'))).toBeNull();
    expect(fit.bettorPositionOf(bet(hand(false), 'y'), 'river')).toBe('ip');
  });

  it('its window is the declared one and it was fitted on the live table that is shipped', () => {
    const rec = DECL.measuredTables['src/engine/HorseHoldemPeopleRiverFoldRecentTables.json'];
    expect(T.source.from.slice(0, 10) >= rec.fitWindow.from).toBe(true);
    expect(T.source.to.slice(0, 10) <= rec.fitWindow.to).toBe(true);
    expect((recentTable as { source: { liveTable: string } }).source.liveTable).toBe(
      liveTable.version
    );
  });
});

describe('real recorded bets of the live option', () => {
  it('the fixture holds only the deciding Horse own cards and all three outcomes', () => {
    expect(new Set(NODES.map((n) => n.expect))).toEqual(new Set(['tie', 'stops', 'keeps']));
    for (const n of NODES)
      expect(
        Object.keys((n.hand as unknown as { horseHoleCards: object }).horseHoleCards)
      ).toHaveLength(1);
  });

  for (const n of NODES) {
    it(`${n.hand.handId}: ${n.expect}`, () => {
      const rng = saveFastRandom();
      try {
        const st = stateOf(n);
        const brain = replayAt(st, prof, SEEDS, { ...PROD, [LIVE]: false });
        const live = replayAt(st, prof, SEEDS, PROD);
        const bets = live.receipts[BET] ?? 0;
        expect(bets).toBeGreaterThan(0);
        for (const v of [false, 1, 'true'])
          expect(replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: v })).toEqual(live);
        // alone, without the live option, it decides nothing
        expect(replayAt(st, prof, SEEDS, { ...PROD, [LIVE]: false, [OPTION]: true })).toEqual(
          brain
        );
        const on = replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: true });
        expect(replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: true })).toEqual(on);
        if (n.expect === 'keeps') {
          expect(on.kinds).toEqual(live.kinds);
          expect(on.receipts[BET]).toBe(bets);
        } else {
          expect(on.kinds).toEqual(brain.kinds);
          expect(on.receipts[BET] ?? 0).toBe(0);
          expect(on.receipts[CHANGED]).toBe(bets);
          expect(on.receipts[TIE] ?? 0).toBe(n.expect === 'tie' ? bets : 0);
        }
        const beats = holdemRiverCrBeatsAny(st.hero.cards ?? [], st.gs.communityCards);
        expect(beats).toBe(n.expect !== 'tie');
        const t = stateOf(n);
        (t.gs as unknown as { gameMode: string }).gameMode = 'tournament';
        const tOn = replayAt(t, prof, SEEDS, { ...PROD, [OPTION]: true });
        expect((tOn.receipts[BET] ?? 0) + (tOn.receipts[CHANGED] ?? 0)).toBe(0);
      } finally {
        restoreFastRandom(rng);
      }
    });
  }

  it('his own record still decides: an over-folder is bluffed out of position too, a station never', () => {
    const rng = saveFastRandom();
    let record = { folds: 0, opps: 0 };
    HorseMind.setOmahaLifetimeStreetRecordProvider({
      unopenedWagerRecord: () => null,
      stabSizeRecord: () => null,
      firstWagerFoldRecord: () => record,
    });
    try {
      for (const n of NODES.filter((x) => x.expect !== 'tie')) {
        const opts = { ...PROD, [OPTION]: true, mind: true, observeMind: false };
        record = { folds: 90, opps: 100 };
        expect(replayAt(stateOf(n), prof, SEEDS, opts).receipts[BET] ?? 0).toBeGreaterThan(0);
        record = { folds: 0, opps: 100 };
        expect(replayAt(stateOf(n), prof, SEEDS, opts).receipts[BET] ?? 0).toBe(0);
      }
    } finally {
      HorseMind.setOmahaLifetimeStreetRecordProvider(null);
      restoreFastRandom(rng);
    }
  });

  it('the price of making a tie fold: a pure chop never gains without a tie that folds, and does when ties fold', () => {
    const pure = { holdings: 990, ties: 990 };
    expect(
      holdemRiverCrChopBetGain(
        pure,
        100,
        50,
        0.6,
        HOLDEM_RIVER_CR_TIE_FOLD,
        HOLDEM_RIVER_CR_TIE_RAISE,
        0
      )
    ).toBeLessThanOrEqual(0);
    expect(holdemRiverCrChopBetGain(pure, 100, 50, 0.6, 0.6, 0.1, 0)).toBeGreaterThan(0);
  });

  it('reading the ratio draws nothing from fastRandom', () => {
    const rng = saveFastRandom();
    const next = fastRandom();
    restoreFastRandom(rng);
    holdemPeopleRiverRecentRatio(false, 'chk');
    expect(fastRandom()).toBe(next);
    restoreFastRandom(rng);
  });
});

describe('LAW: the position price is cheap where it applies', () => {
  it('an applicable decision with the option on costs at most 1.5 times the same decision with it off', () => {
    const spots = NODES.map(stateOf);
    const run = (o: object) => () => {
      for (const st of spots) replayAt(st, prof, [1, 7], { ...PROD, ...o });
    };
    const cost = measureRelativeCost(run({ [OPTION]: true }), run({}), {
      warmupRounds: 2,
      rounds: 9,
    });
    console.info(
      `[holdem river bluff by position] on/off ratio ${cost.ratio.toFixed(2)} (limit ${RATIO_DECISION}, fastest of ${cost.rounds})`
    );
    expect(cost.ratio).toBeLessThan(RATIO_DECISION);
  }, 300_000);
});
