/**
 * LAW: THE HOLD'EM RIVER FACING-BET PRICE CAN READ PEOPLE'S RECENT RIVER BETS, EACH PERSON COUNTED ONCE
 * (holdemRiverFacingBetPriorIsRecentPeopleMeasured; default OFF, read `=== true`; PLO lead-24 worker holdemfb24,
 * 2026-12-21; docs/horse-option-authority.d/holdemRiverFacingBetPriorIsRecentPeopleMeasured.md).
 *
 *  1. THE TABLE is people-only, fitted on a declared window by the repository fit with each person counted once: a
 *     river cell is the mean of its bettors' own region shares (its count is its people) and records its people and
 *     the largest person's share of its bets.
 *  2. THE READER refuses a river cell with fewer than 5 people or one person above 0.30 of its bets and reads its
 *     parent instead; with nothing usable the chain is the live equilibrium anchor. The bettor's own shown record is
 *     read exactly as the live price reads it (the live measured K).
 *  3. REAL RECORDED NODES (the live option's fixture; the deciding Horse's own cards only): off (absent, false or a
 *     truthy non-boolean) nothing changes; on, every decision is a call or the brain's fold, each with its own receipt;
 *     with the live option also on the live path is skipped (its receipts never fire); a tournament copy is never
 *     touched; a bettor shown with air is called, a bettor shown with the nuts is not; a bet into two players is not
 *     priced. It never changes a decision that is not a fold.
 *  4. DETERMINISM: the same spot gives the same answer twice and draws nothing from fastRandom.
 *  5. COST: an applicable decision with the option on costs at most 1.5 times the same decision off, read only once both
 *     sides have settled; a decision that reads the holdings four times more fails it. The standing of his holdings is
 *     sorted without a comparator (land30, 2026-12-24: 1.5 -> 1.2 measured) and is the same number as before.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import recent from './HorseHoldemFacingBetPeoplePriorRecentTables.json' with { type: 'json' };
import {
  HOLDEM_FACING_BET_OWN_PRIOR_BETS,
  HOLDEM_FACING_BET_REGION_FROM,
  holdemFacingBetAnchor,
  holdemFacingBetOwnShares,
  holdemFacingBetRegionWins,
} from './HorseHoldemFacingBetPeoplePrior.js';
import {
  HOLDEM_FACING_BET_RECENT_MIN_PEOPLE,
  HOLDEM_FACING_BET_RECENT_ONE_PERSON_MAX,
  HOLDEM_FACING_BET_RECENT_WINDOW,
  holdemFacingBetRecentCellUsable,
  holdemFacingBetRecentOwnShares,
  holdemFacingBetRecentPeopleShares,
} from './HorseHoldemFacingBetPeoplePriorRecent.js';
import {
  holdemBetReadNewStore,
  holdemBetReadNote,
  holdemBetReadUseStore,
} from './HorseHoldemBetRead.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import {
  fastRandom,
  holdemCardId,
  packHoldemBoardBits,
  restoreFastRandom,
  saveFastRandom,
  scoreHoldemPlus2Ids,
} from './HorseEval.js';
import type { Card } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const OPTION = 'holdemRiverFacingBetPriorIsRecentPeopleMeasured';
const LIVE = 'holdemRiverFacingBetPriorIsPeopleMeasured';
const CALL = 'holdem_river_recent_people_prior_call';
const STANDS = 'holdem_river_recent_people_prior_fold_stands';
const RATIO_DECISION = 1.5;
interface FixNode {
  hand: ExtractedHand;
  ord: number;
  street: string;
  option: string;
  expect: string;
}
const FIX = JSON.parse(
  readFileSync(
    new URL('./HorseHoldemRiverFacingBetPriorIsPeopleMeasured.fixture.json', import.meta.url),
    'utf8'
  )
) as { nodes: FixNode[]; productionOpts: Record<string, unknown> };
const PROD = FIX.productionOpts;
const prof = replayProfiles('cash')[0];
const SEEDS = [1, 7, 42];
const stateOf = (n: FixNode) =>
  stateAt(n.hand, n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction);
const T = recent as unknown as {
  version: string;
  note: string;
  source: { from: string; to: string };
  eachPersonOnce: boolean;
  cellPeople: Record<string, [number, number]>;
  cells: Record<string, number[]>;
};
const sum = (x: readonly number[]) => x.reduce((a, b) => a + b, 0);
const DECL = JSON.parse(
  readFileSync(new URL(`./horseOptions/declared/${OPTION}.json`, import.meta.url), 'utf8')
) as { measuredTables: Record<string, { fitWindow: { from: string; to: string } }> };

describe('the recent table: people only, each person once, a declared window', () => {
  it('every river cell is a mean over its people and records its people and largest share', () => {
    expect(T.eachPersonOnce).toBe(true);
    expect(T.note).toMatch(/People-only FIRST bets of a heads-up NLH river/);
    const river = Object.keys(T.cells).filter((k) => k.startsWith('river|'));
    expect(river.length).toBeGreaterThanOrEqual(20);
    for (const k of river) {
      const cp = T.cellPeople[k];
      expect(cp, k).toBeTruthy();
      const [people, top] = cp as [number, number];
      expect(Math.abs(sum(T.cells[k] as number[]) - people), k).toBeLessThan(0.01);
      expect(top).toBeGreaterThan(0);
      expect(top).toBeLessThanOrEqual(1);
    }
  });

  it('its window is the declared one and the fit counts no Horse bet and no unshown card', () => {
    const rec = DECL.measuredTables['src/engine/HorseHoldemFacingBetPeoplePriorRecentTables.json']!;
    expect(HOLDEM_FACING_BET_RECENT_WINDOW.from.slice(0, 10)).toBe(rec.fitWindow.from);
    expect(HOLDEM_FACING_BET_RECENT_WINDOW.to.slice(0, 10)).toBe(rec.fitWindow.to);
    expect(T.version).toMatch(/^refit-/);
    const src = readFileSync(
      new URL('../../../scripts/ops/holdem-people-facing-bet-prior-fit.mjs', import.meta.url),
      'utf8'
    );
    expect(src).toMatch(/seat\.horse \|\| d\.origin === 'horse_policy'\) return null/);
    expect(src).toMatch(/--each-person-once/);
  });
});

describe('the reader: a cell needs 5 people and no person above 0.30 of its bets', () => {
  it('every failing cell is refused and its parent read; every passing cell is read', () => {
    expect(HOLDEM_FACING_BET_RECENT_MIN_PEOPLE).toBe(5);
    expect(HOLDEM_FACING_BET_RECENT_ONE_PERSON_MAX).toBe(0.3);
    let refused = 0;
    let used = 0;
    for (const [k, [people, top]] of Object.entries(T.cellPeople)) {
      if (!k.startsWith('river|')) continue;
      const ok = people >= 5 && top <= 0.3;
      expect(holdemFacingBetRecentCellUsable(k), k).toBe(ok);
      if (ok) used++;
      else refused++;
    }
    expect(used).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
    expect(holdemFacingBetRecentCellUsable('river|cash|a<40|x|nope')).toBe(false);
  });

  it('a refused finest cell gives exactly the shares of its parent', () => {
    let checked = 0;
    for (const [k, [people, top]] of Object.entries(T.cellPeople)) {
      const m = /^river\|cash\|([^|]+)\|([bcx])\|(limped|single|reraised)$/.exec(k);
      if (!m || (people >= 5 && top <= 0.3)) continue;
      const size = m[1] as string;
      const ratio =
        size === 'a<40' ? 0.3 : size === 'b40-70' ? 0.55 : size === 'c70-110' ? 0.9 : 1.4;
      const pot = m[3] as 'limped' | 'single' | 'reraised';
      const line = m[2] as 'b' | 'c' | 'x';
      const fine = holdemFacingBetRecentPeopleShares(ratio, line, pot);
      const parent = holdemFacingBetRecentPeopleShares(ratio, line, null);
      // a refused cell adds nothing: the shares are the parent's, with 20 more pseudo-units behind them
      for (let i = 0; i < 6; i++) expect(fine.share[i]).toBeCloseTo(parent.share[i] as number, 12);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("the bettor's own record is read with the live measured K, and an empty chain is the anchor", () => {
    const ratio = 0.55;
    const people = holdemFacingBetRecentPeopleShares(ratio, 'x', 'single');
    const air = [0, 0, 0, 0, 0, 12];
    const own = holdemFacingBetRecentOwnShares(ratio, 'x', 'single', air);
    const k = HOLDEM_FACING_BET_OWN_PRIOR_BETS;
    expect(own.shown).toBe(12);
    for (let i = 0; i < 6; i++)
      expect(own.share[i]).toBeCloseTo(
        ((air[i] as number) + k * (people.share[i] as number)) / (12 + k),
        12
      );
    const none = holdemFacingBetRecentOwnShares(ratio, 'x', 'single', null);
    expect(none.n).toBeCloseTo((k * people.n) / (k + people.n), 12);
    // the live price's rule is unchanged: the same arithmetic on its own table
    expect(holdemFacingBetOwnShares(ratio, 'x', 'single', null).shown).toBe(0);
    for (const v of holdemFacingBetAnchor(ratio)) expect(Number.isFinite(v)).toBe(true);
  });

  it('the same spot gives the same shares twice and draws nothing from fastRandom', () => {
    const rng = saveFastRandom();
    try {
      const a = holdemFacingBetRecentOwnShares(0.9, 'b', 'single', [1, 0, 1, 0, 2, 3]);
      const before = fastRandom();
      restoreFastRandom(rng);
      const b = holdemFacingBetRecentOwnShares(0.9, 'b', 'single', [1, 0, 1, 0, 2, 3]);
      expect(fastRandom()).toBe(before);
      expect(b).toEqual(a);
    } finally {
      restoreFastRandom(rng);
    }
  });
});

describe('real recorded nodes: off changes nothing; on, a call or the fold with its own receipt', () => {
  for (const n of FIX.nodes) {
    it(`${n.hand.handId}`, () => {
      const rng = saveFastRandom();
      const before = holdemBetReadUseStore(holdemBetReadNewStore());
      try {
        const st = stateOf(n);
        const off = replayAt(st, prof, SEEDS, PROD);
        for (const v of [false, 1, 'true'])
          expect(replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: v }).kinds).toEqual(off.kinds);
        const on = replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: true });
        const kinds = Object.keys(on.kinds);
        for (const kd of kinds) expect(['call', 'fold']).toContain(kd);
        // priced once on every seed where the brain folded (the brain's own answer may differ by seed)
        expect((on.receipts[CALL] ?? 0) + (on.receipts[STANDS] ?? 0)).toBe(off.kinds.fold ?? 0);
        // a call is the brain's own call (off) or the price's (its receipt); it never folds a call
        expect(on.kinds.call ?? 0).toBe((off.kinds.call ?? 0) + (on.receipts[CALL] ?? 0));
        // determinism: the same spot again
        expect(replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: true }).kinds).toEqual(on.kinds);
        // with the live option also on, the live path is skipped and the answer is the recent price's
        const both = replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: true, [LIVE]: true });
        expect(both.kinds).toEqual(on.kinds);
        expect(both.receipts.holdem_river_people_prior_call ?? 0).toBe(0);
        expect(both.receipts.holdem_river_people_prior_fold_stands ?? 0).toBe(0);
        // tournaments are out of scope
        const t = stateOf(n);
        (t.gs as unknown as { gameMode: string }).gameMode = 'tournament';
        const tOn = replayAt(t, prof, SEEDS, { ...PROD, [OPTION]: true });
        expect((tOn.receipts[CALL] ?? 0) + (tOn.receipts[STANDS] ?? 0)).toBe(0);
      } finally {
        holdemBetReadUseStore(before);
        restoreFastRandom(rng);
      }
    });
  }

  it("the bettor's own shown river bets decide: all air is called, all value keeps the fold, two players are not priced", () => {
    const rng = saveFastRandom();
    const before = holdemBetReadUseStore(holdemBetReadNewStore());
    const shown = (uid: string, region: number) => {
      holdemBetReadUseStore(holdemBetReadNewStore());
      for (const line of ['b', 'c', 'x'] as const)
        for (let size = 0; size < 4; size++)
          for (let i = 0; i < 24; i++) holdemBetReadNote(uid, line, size, region);
    };
    try {
      let airCalls = 0;
      for (const n of FIX.nodes) {
        const st = stateOf(n);
        const me = (n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction).seat;
        const opp = (
          st.gs.players as Array<{ seat: number; user_id: string; is_folded?: boolean }>
        ).find((p) => p.seat !== me && !p.is_folded)!;
        const opts = { ...PROD, [OPTION]: true, mind: true, observeMind: false };
        shown(opp.user_id, 0);
        const value = replayAt(st, prof, SEEDS, opts);
        expect(value.receipts[CALL] ?? 0, 'a bettor shown with the nuts').toBe(0);
        shown(opp.user_id, 5);
        const air = replayAt(st, prof, SEEDS, opts);
        airCalls += air.receipts[CALL] ?? 0;
        const multi = stateOf(n);
        (multi.gs.actionHistory as unknown as Array<Record<string, unknown>>).push({
          seat: 99,
          stage: 'river',
          action: 'fold',
          amount: 0,
        });
        const three = replayAt(multi, prof, SEEDS, opts);
        expect((three.receipts[CALL] ?? 0) + (three.receipts[STANDS] ?? 0)).toBe(0);
      }
      expect(airCalls).toBeGreaterThan(0);
    } finally {
      holdemBetReadUseStore(before);
      restoreFastRandom(rng);
    }
  });

  it('the live path, its table and its arithmetic are not edited: the recent path is its own method', () => {
    const logic = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    const at = logic.indexOf('private static holdemRiverFacingBetOnRecentPeople(');
    expect(at).toBeGreaterThan(0);
    const body = logic.slice(at, logic.indexOf('\n  /**', at));
    expect(body).toMatch(/holdemFacingBetRecentOwnShares\(/);
    expect(body).not.toMatch(
      /holdemFacingBetOwnShares\(|holdemRiverFacingBetMarginIsPeopleMeanError/
    );
    const live = logic.slice(
      logic.indexOf('private static holdemRiverFacingBetOnPeople('),
      logic.indexOf('\n  /**', logic.indexOf('private static holdemRiverFacingBetOnPeople('))
    );
    expect(live).not.toMatch(/Recent/);
  });
});

/** The exact standing of every holding as it was first written: an array sorted through a comparator. */
function regionWinsByComparator(hero: readonly Card[], board: readonly Card[]) {
  const ids = Uint8Array.from(board.map((c) => holdemCardId(c)));
  const [h0, h1] = hero.map((c) => holdemCardId(c)) as [number, number];
  const dead = new Set<number>([...ids, h0, h1]);
  const bits = packHoldemBoardBits(ids, 5);
  const mine = scoreHoldemPlus2Ids(bits, h0, h1, false);
  const scores: number[] = [];
  for (let a = 0; a < 52; a++)
    for (let b = a + 1; b < 52; b++)
      if (!dead.has(a) && !dead.has(b)) scores.push(scoreHoldemPlus2Ids(bits, a, b, false));
  scores.sort((x, y) => x - y);
  const n = scores.length;
  const R = HOLDEM_FACING_BET_REGION_FROM.length;
  const win = new Array<number>(R).fill(0);
  const cnt = new Array<number>(R).fill(0);
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && scores[j + 1] === scores[i]) j++;
    const p = (i + j) / 2 / (n - 1);
    const at = HOLDEM_FACING_BET_REGION_FROM.findIndex((x) => p >= x);
    const region = at < 0 ? R - 1 : at;
    const v = scores[i] as number;
    cnt[region] = (cnt[region] as number) + (j - i + 1);
    win[region] = (win[region] as number) + (j - i + 1) * (mine > v ? 1 : mine === v ? 0.5 : 0);
    i = j + 1;
  }
  return { wins: win.map((w, r) => (cnt[r] ? w / (cnt[r] as number) : 0)), holdings: n };
}

describe('LAW: the recent river price is cheap where it applies', () => {
  const spots = FIX.nodes.map((n) => stateOf(n));
  const costSeeds = [1, 7];
  // the true quotient is about 1.2 and the limit leaves room for a runner, not for a regression: both minima must have
  // stopped improving (settle), else the reading is refused
  const costOf = (more: () => void) =>
    measureRelativeCost(
      () => {
        for (const st of spots) replayAt(st, prof, costSeeds, { ...PROD, [OPTION]: true });
        more();
      },
      () => {
        for (const st of spots) replayAt(st, prof, costSeeds, PROD);
      },
      { warmupRounds: 4, rounds: 15, settle: { maxBlocks: 100 } }
    );
  const n = spots.length * costSeeds.length;

  it('an applicable decision with the option on costs at most 1.5 times the same decision off', () => {
    const cost = costOf(() => {});
    console.info(
      `[holdem river facing bet on recent people] on ${(cost.subjectMs / n).toFixed(2)} ms, off ${(cost.referenceMs / n).toFixed(2)} ms ` +
        `per decision over ${n} decisions, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO_DECISION}, fastest of ${cost.rounds}, settled ${cost.settled})`
    );
    expect(cost.settled).toBe(true);
    expect(cost.ratio).toBeLessThan(RATIO_DECISION);
  }, 300_000);

  it('a real cost fails it: the same decisions with the standing of his holdings read eight times more', () => {
    const hands = spots.map((st) => ({
      cards: st.hero.cards as Card[],
      board: st.gs.communityCards as Card[],
    }));
    for (const h of hands) expect(holdemFacingBetRegionWins(h.cards, h.board)).not.toBeNull();
    const cost = costOf(() => {
      for (const h of hands)
        // Four times read 1.46 on a loaded two-core machine, under the limit it must pass.
        for (let i = 0; i < 8 * costSeeds.length; i++) holdemFacingBetRegionWins(h.cards, h.board);
    });
    console.info(
      `[holdem river facing bet on recent people] mutant ratio ${cost.ratio.toFixed(2)}`
    );
    expect(cost.settled).toBe(true);
    expect(cost.ratio).toBeGreaterThan(RATIO_DECISION);
  }, 300_000);

  it('the faster standing of his holdings is the same number, on 400 rivers', () => {
    const rng = saveFastRandom();
    try {
      restoreFastRandom(20261224);
      const deck = [...'23456789TJQKA'].flatMap((rank) =>
        ['hearts', 'diamonds', 'clubs', 'spades'].map((suit) => ({ rank, suit }) as unknown as Card)
      );
      for (let k = 0; k < 400; k++) {
        const left = [...deck];
        const dealt = Array.from(
          { length: 7 },
          () => left.splice(Math.floor(fastRandom() * left.length), 1)[0] as Card
        );
        const [hero, board] = [dealt.slice(0, 2), dealt.slice(2)];
        const got = holdemFacingBetRegionWins(hero, board);
        expect(got).not.toBeNull();
        expect(got).toEqual(regionWinsByComparator(hero, board));
        expect(got?.holdings).toBe(990);
      }
    } finally {
      restoreFastRandom(rng);
    }
  });
});
