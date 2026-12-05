/**
 * LAW: A HEADS-UP NLH CASH TURN OR RIVER CALL OR FOLD FACING HIS FIRST BET OR HIS RAISE IS PRICED BOTH WAYS
 * (holdemFacingWagerIsPricedBothWays; default OFF, read `=== true`; PLO-OWNER lead-14 2026-12-03 lane NLH2SIDE;
 * docs/horse-option-authority.d/holdemFacingWagerIsPricedBothWays.md).
 *
 *  1. THE SHARES: own record -> people's measured cell -> equilibrium. The turn reads people's turn cell of the
 *     bettor's FLOP line (hidden bets counted); a raise reads people's raises (a people-only table fit on shown and
 *     mucked raises); the anchor of a wager laying `toCall` to win `winnable` bluffs toCall / (winnable + toCall).
 *  2. THE RECORD is public only: a turn bet after a flop wager and a raise of a turn/river first bet enter with the
 *     cards shown at the showdown, a showdown muck, or a give-up; a raise nobody called adds nothing.
 *  3. THE VERDICT is two-sided: call when the value clears its error, fold when it is below zero by more than its
 *     error, otherwise the decision stands; it never returns a raise.
 *  4. REAL RECORDED NODES (the deciding Horse's own cards only; tables and Lightning): with a value-only record of the
 *     bettor a call becomes a fold; with an all-air record a fold becomes a call; a raise or bet decision is never
 *     touched; off (absent, false, a truthy non-boolean) nothing changes; a tournament copy is never touched.
 *  5. COST: an applicable decision with the option on costs below 3x the same decision off (the lane's standing
 *     limit; src/testing/relativeCost.ts, repository default rounds).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import raiseTables from './HorseHoldemFacingRaisePeoplePriorTables.json' with { type: 'json' };
import {
  HOLDEM_FACING_RAISE_OWN_PRIOR_BETS,
  holdemFacingRaiseOwnShares,
  holdemFacingRaisePeopleShares,
  holdemFacingWagerAnchorRatio,
  holdemFacingWagerFlopLineOf,
  holdemFacingWagerVerdict,
  holdemTurnFacingWagerOwnShares,
  holdemTurnFacingWagerPeopleShares,
  holdemTurnFacingWagerRegionEquities,
} from './HorseHoldemFacingWagerTwoSided.js';
import {
  holdemFacingBetLineOf,
  holdemFacingBetTopShare,
  holdemTurnFacingBetRegionEquities,
} from './HorseHoldemFacingBetPeoplePrior.js';
import {
  holdemBetReadNewStore,
  holdemBetReadNote,
  holdemBetReadNoteRaise,
  holdemBetReadNoteTurn,
  holdemBetReadNoteTurnLine,
  holdemBetReadRaiseIncrementsOf,
  holdemBetReadRaiseOf,
  holdemBetReadSizeIndex,
  holdemBetReadTurnLineIncrementOf,
  holdemBetReadTurnLineOf,
  holdemBetReadUseStore,
} from './HorseHoldemBetRead.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const OPTION = 'holdemFacingWagerIsPricedBothWays';
const COST_LIMIT = 3;
interface FixNode {
  hand: ExtractedHand;
  ord: number;
  street: 'turn' | 'river';
  kind: 'bet' | 'raise';
  expect: 'value_record_fold' | 'air_record_call' | 'untouched';
  offAction: string;
  lightning: boolean;
  tag: string;
}
const FIX = JSON.parse(
  readFileSync(
    new URL('./HorseHoldemFacingWagerIsPricedBothWays.fixture.json', import.meta.url),
    'utf8'
  )
) as { nodes: FixNode[]; productionOpts: Record<string, unknown> };
const PROD = FIX.productionOpts;
const prof = replayProfiles('cash')[0];
const SEEDS = [1, 7, 42];
const stateOf = (n: FixNode) =>
  stateAt(n.hand, n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction);
const RT = raiseTables as unknown as {
  note: string;
  source: { raisers: number };
  ownShown: { priorStrength: number | null };
  cells: Record<string, number[]>;
};
const sum = (x: readonly number[]) => x.reduce((a, b) => a + b, 0);
const kinds = (r: { kinds: Record<string, unknown> }) => Object.keys(r.kinds);

/** Inject `n` wagers of `region` into the bettor's record cell the option reads at this node; run `fn` with it. */
function withRecord<T>(n: FixNode, region: number, count: number, fn: () => T): T {
  const store = holdemBetReadNewStore();
  const prev = holdemBetReadUseStore(store);
  try {
    const st = stateOf(n);
    const gs = st.gs as unknown as {
      pot: number;
      players: Array<{ seat: number; user_id: string; bet: number; is_folded: boolean }>;
      actionHistory: Array<{ seat: number; stage: string; action: string }>;
    };
    const hero = (n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction).seat;
    const opp = gs.players.find((p) => p.seat !== hero && !p.is_folded)!;
    const ratio = opp.bet / (gs.pot - opp.bet);
    const size = holdemBetReadSizeIndex(ratio);
    for (let i = 0; i < count; i++) {
      if (n.kind === 'raise')
        holdemBetReadNoteRaise(opp.user_id, n.street === 'turn' ? 0 : 1, region);
      else if (n.street === 'river')
        holdemBetReadNote(
          opp.user_id,
          holdemFacingBetLineOf(gs.actionHistory, opp.seat),
          size,
          region
        );
      else {
        const line = holdemFacingWagerFlopLineOf(gs.actionHistory, opp.seat);
        if (line === 'x') holdemBetReadNoteTurn(opp.user_id, size, region);
        else holdemBetReadNoteTurnLine(opp.user_id, line, size, region);
      }
    }
    return fn();
  } finally {
    holdemBetReadUseStore(prev);
  }
}

describe('the shares: own record -> people -> equilibrium', () => {
  it('the raise table holds people-only raises counted on shown and mucked cards, with a measured prior strength', () => {
    expect(RT.note).toMatch(/People-only RAISES of the first bet of a heads-up NLH turn or river/);
    for (const key of Object.keys(RT.cells))
      expect(key).toMatch(/^raise\|(cash|any)\|(turn|river|all)\|/);
    expect(sum(RT.cells['raise|cash|all|all'] as number[])).toBeGreaterThanOrEqual(40);
    expect(RT.source.raisers).toBeGreaterThanOrEqual(10);
    expect(HOLDEM_FACING_RAISE_OWN_PRIOR_BETS).toBe(RT.ownShown.priorStrength ?? 9.5);
    const src = readFileSync(
      new URL('../../../scripts/ops/holdem-people-facing-raise-prior-fit.mjs', import.meta.url),
      'utf8'
    );
    expect(src).toMatch(/seat\.horse \|\| second\.origin === 'horse_policy'\) continue/);
    expect(src).toMatch(/H\.shown\.get\(seat\.uid\)/);
    expect(src).not.toMatch(/hole_cards|holeCards/);
  });

  it('the anchor of a wager is the indifference bluff share of the price it lays', () => {
    // a pot-sized bet: lays 10 to win 20 -> bluffs 10 / 30
    expect(holdemFacingWagerAnchorRatio(10, 20)).toBeCloseTo(1, 9);
    expect(holdemFacingWagerAnchorRatio(0, 20)).toBe(0);
    const s = holdemFacingWagerAnchorRatio(7, 25);
    expect(s / (1 + 2 * s)).toBeCloseTo(7 / 32, 9);
  });

  it("the turn reads people's cell of the bettor's flop line, and his own record of that line dominates as it grows", () => {
    const x = holdemTurnFacingWagerPeopleShares(0.6, 'x', 'single');
    const b = holdemTurnFacingWagerPeopleShares(0.6, 'b', 'single');
    expect(sum(x.share)).toBeCloseTo(1, 9);
    expect(sum(b.share)).toBeCloseTo(1, 9);
    // people's turn bets after a flop wager are more value than their stabs after a checked flop
    expect(holdemFacingBetTopShare(b.share)).toBeGreaterThan(holdemFacingBetTopShare(x.share));
    const none = holdemTurnFacingWagerOwnShares(0.6, 'b', 'single', null);
    expect(none.shown).toBe(0);
    expect(none.share).toEqual(b.share);
    const air = holdemTurnFacingWagerOwnShares(0.6, 'b', 'single', [0, 0, 0, 0, 0, 200]);
    expect(air.shown).toBe(200);
    expect(air.share[5]).toBeGreaterThan(0.85);
  });

  it("a raise reads his own raises, then people's raises, then the anchor", () => {
    const people = holdemFacingRaisePeopleShares('river', 'single', 0.5);
    expect(holdemFacingBetTopShare(people.share)).toBeGreaterThan(0.6);
    const nuts = holdemFacingRaiseOwnShares('river', 'single', 0.5, [30, 0, 0, 0, 0, 0]);
    expect(nuts.share[0]).toBeGreaterThan(people.share[0] as number);
    const air = holdemFacingRaiseOwnShares('river', 'single', 0.5, [0, 0, 0, 0, 0, 30]);
    expect(air.share[5]).toBeGreaterThan(0.7);
  });

  it('the verdict is two-sided with a band where the decision stands, and never names a raise', () => {
    expect(holdemFacingWagerVerdict({ equity: 0.5, value: 5, error: 2, call: true })).toBe('call');
    expect(holdemFacingWagerVerdict({ equity: 0.1, value: -5, error: 2, call: false })).toBe(
      'fold'
    );
    expect(holdemFacingWagerVerdict({ equity: 0.3, value: 1, error: 2, call: false })).toBeNull();
    expect(holdemFacingWagerVerdict({ equity: 0.3, value: -1, error: 2, call: false })).toBeNull();
    expect(holdemFacingWagerVerdict(null)).toBeNull();
  });
});

describe('the turn equity by region is exact', () => {
  it('equals the reference count bit for bit on 400 turns, flush boards included', () => {
    const R = '23456789TJQKA';
    const S = ['clubs', 'diamonds', 'hearts', 'spades'];
    let seed = 11;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let k = 0; k < 400; k++) {
      const deck: Array<{ rank: string; suit: string }> = [];
      for (const r of R) for (const s2 of S) deck.push({ rank: r, suit: s2 });
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [deck[i], deck[j]] = [deck[j]!, deck[i]!];
      }
      // a quarter of the boards carry three of one suit (a flush possible on the turn)
      const board =
        k % 4 === 0
          ? deck
              .filter((c) => c.suit === 'hearts')
              .slice(0, 3)
              .concat(deck.filter((c) => c.suit !== 'hearts').slice(0, 1))
          : deck.slice(2, 6);
      const used = new Set(board.map((c) => c.rank + c.suit));
      const hero = deck.filter((c) => !used.has(c.rank + c.suit)).slice(0, 2);
      expect(holdemTurnFacingWagerRegionEquities(hero as never, board as never)).toEqual(
        holdemTurnFacingBetRegionEquities(hero as never, board as never)
      );
    }
  });
});

describe('the record: a turn bet after a flop wager and a raise, public only', () => {
  const card = (r: string, s: string) => ({ rank: r, suit: s });
  // A distinct key per hand from a counter: an unseeded random key breaks the server test determinism law.
  let handSeq = 0;
  const hand = (
    acts: Array<[string, string, string, number, number?]>,
    shown: Record<string, unknown[]>,
    mucked: string[] = []
  ) => ({
    handKey: `k${++handSeq}`,
    variant: 'nlh',
    mode: 'cash' as const,
    board: [
      card('K', 'diamonds'),
      card('7', 'clubs'),
      card('2', 'hearts'),
      card('9', 'spades'),
      card('4', 'clubs'),
    ],
    shown: new Map(Object.entries(shown)),
    showdown: [
      ...Object.keys(shown).map((u) => ({ user_id: u, mucked: false })),
      ...mucked.map((u) => ({ user_id: u, mucked: true })),
    ],
    actions: acts.map(([userId, stage, action, amount, pot]) => ({
      userId,
      stage,
      action,
      amount,
      ...(pot !== undefined ? { publicNode: { pot, toCall: action === 'bet' ? 0 : 1 } } : {}),
    })),
    boardCount: 1,
  });
  const pre: Array<[string, string, string, number, number?]> = [
    ['a', 'preflop', 'raise', 5],
    ['b', 'preflop', 'call', 5],
  ];
  it('his turn bet after his own flop c-bet enters on line b with his shown hand', () => {
    const h = hand(
      [
        ...pre,
        ['a', 'flop', 'bet', 5, 10],
        ['b', 'flop', 'call', 5],
        ['a', 'turn', 'bet', 10, 20],
        ['b', 'turn', 'call', 10],
        ['a', 'river', 'check', 0],
        ['b', 'river', 'check', 0],
      ],
      {
        a: [card('K', 'hearts'), card('Q', 'clubs')],
        b: [card('7', 'diamonds'), card('6', 'diamonds')],
      }
    );
    const inc = holdemBetReadTurnLineIncrementOf(h as never);
    expect(inc).not.toBeNull();
    expect(inc!.line).toBe('b');
    expect(inc!.source).toBe('shown');
    expect(inc!.region).toBeLessThan(3);
  });
  it('a called river raise enters with the shown hand; a raise nobody called adds nothing', () => {
    const called = hand(
      [
        ...pre,
        ['a', 'river', 'bet', 10, 20],
        ['b', 'river', 'raise', 30],
        ['a', 'river', 'call', 20],
      ],
      { a: [card('A', 'hearts'), card('2', 'clubs')], b: [card('K', 'hearts'), card('K', 'clubs')] }
    );
    const incs = holdemBetReadRaiseIncrementsOf(called as never);
    expect(incs).toHaveLength(1);
    expect(incs[0]!.userId).toBe('b');
    expect(incs[0]!.street).toBe(1);
    expect(incs[0]!.region).toBe(0);
    const folded = hand(
      [
        ...pre,
        ['a', 'river', 'bet', 10, 20],
        ['b', 'river', 'raise', 30],
        ['a', 'river', 'fold', 0],
      ],
      {}
    );
    expect(holdemBetReadRaiseIncrementsOf(folded as never)).toHaveLength(0);
  });
  it('the readers return his counts in the cell, null without a row', () => {
    const store = holdemBetReadNewStore();
    const prev = holdemBetReadUseStore(store);
    try {
      expect(holdemBetReadRaiseOf('nobody', 'river')).toBeNull();
      holdemBetReadNoteRaise('u', 1, 0);
      holdemBetReadNoteTurnLine('u', 'b', 1, 5);
      expect(holdemBetReadRaiseOf('u', 'river')).toEqual([1, 0, 0, 0, 0, 0]);
      expect(holdemBetReadRaiseOf('u', 'turn')).toEqual([0, 0, 0, 0, 0, 0]);
      expect(holdemBetReadTurnLineOf('u', 'b', 0.5)).toEqual([0, 0, 0, 0, 0, 1]);
      expect(holdemBetReadTurnLineOf('u', 'c', 0.5)).toEqual([0, 0, 0, 0, 0, 0]);
    } finally {
      holdemBetReadUseStore(prev);
    }
  });
});

describe('real recorded nodes: both directions, never a raise', () => {
  it('the fixture covers both directions, the turn, the river, a raise, Lightning, and an untouched raise decision', () => {
    const tags = new Set(FIX.nodes.map((n) => n.expect));
    expect(tags).toEqual(new Set(['value_record_fold', 'air_record_call', 'untouched']));
    expect(FIX.nodes.some((n) => n.street === 'turn' && n.expect !== 'untouched')).toBe(true);
    expect(FIX.nodes.some((n) => n.street === 'river' && n.expect !== 'untouched')).toBe(true);
    expect(FIX.nodes.some((n) => n.kind === 'raise' && n.expect !== 'untouched')).toBe(true);
    for (const n of FIX.nodes) expect(Object.keys(n.hand.horseHoleCards ?? {})).toHaveLength(1);
  });

  for (const n of FIX.nodes)
    it(`${n.tag} ${n.street} ${n.kind}: ${n.expect}`, () => {
      const st = stateOf(n);
      const off = kinds(replayAt(st, prof, SEEDS, PROD));
      expect(off).toEqual([n.offAction]);
      // off in every form: absent, false, a truthy non-boolean
      for (const v of [false, 'true', 1])
        withRecord(n, 0, 12, () =>
          expect(kinds(replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: v }))).toEqual(off)
        );
      const value = withRecord(n, 0, 12, () =>
        kinds(replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: true }))
      );
      const air = withRecord(n, 5, 12, () =>
        kinds(replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: true }))
      );
      if (n.expect === 'value_record_fold') expect(value).toEqual(['fold']);
      if (n.expect === 'air_record_call') expect(air).toEqual(['call']);
      if (n.expect === 'untouched') {
        expect(value).toEqual(off);
        expect(air).toEqual(off);
      }
      // never a raise or a bet from a fold or a call
      for (const k of [...value, ...air])
        if (n.offAction === 'fold' || n.offAction === 'call') expect(['fold', 'call']).toContain(k);
      // the receipt names the change
      if (n.expect !== 'untouched') {
        const r = withRecord(n, n.expect === 'value_record_fold' ? 0 : 5, 12, () =>
          replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: true })
        );
        expect(Object.keys(r.receipts ?? {})).toContain(
          n.expect === 'value_record_fold'
            ? 'holdem_facing_wager_two_sided_fold'
            : 'holdem_facing_wager_two_sided_call'
        );
      }
    });

  it('a tournament state is never touched', () => {
    for (const n of FIX.nodes.filter((x) => x.expect !== 'untouched')) {
      const st = stateOf(n);
      (st.gs as unknown as { gameMode: string }).gameMode = 'tournament';
      const r = withRecord(n, n.expect === 'value_record_fold' ? 0 : 5, 12, () =>
        replayAt(st, prof, SEEDS, { ...PROD, [OPTION]: true })
      );
      expect(r.receipts['holdem_facing_wager_two_sided_call'] ?? 0).toBe(0);
      expect(r.receipts['holdem_facing_wager_two_sided_fold'] ?? 0).toBe(0);
    }
  });
});

describe('COST: the two-sided price is cheap where it applies', () => {
  it(`an applicable decision with the option on costs below ${COST_LIMIT}x the same decision off`, () => {
    const spots = FIX.nodes.map((n) => stateOf(n));
    const costSeeds = [1, 7];
    const cost = measureRelativeCost(
      () => {
        for (const st of spots) replayAt(st, prof, costSeeds, { ...PROD, [OPTION]: true });
      },
      () => {
        for (const st of spots) replayAt(st, prof, costSeeds, PROD);
      }
    );
    const n = spots.length * costSeeds.length;
    console.info(
      `[holdem facing wager both ways] on ${(cost.subjectMs / n).toFixed(2)} ms, off ${(cost.referenceMs / n).toFixed(2)} ms ` +
        `per decision over ${n} decisions, ratio ${cost.ratio.toFixed(2)} (limit ${COST_LIMIT}, fastest of ${cost.rounds})`
    );
    expect(cost.ratio).toBeLessThan(COST_LIMIT);
  });
});
