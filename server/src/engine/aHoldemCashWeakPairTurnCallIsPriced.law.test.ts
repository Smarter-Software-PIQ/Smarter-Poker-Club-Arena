/**
 * LAW: A WEAK PAIR'S CALL OF A TURN WAGER IN A CASH GAME IS PRICED ON WHAT THAT WAGER HOLDS, AND NOTHING ELSE IS TOUCHED
 * (holdemCashWeakPairTurnCallIsPriced, default OFF; cashtwo25, 2026-12-22;
 * docs/horse-root-causes.d/the-weak-pair-turn-call-never-read-the-wager.md).
 *
 * WHY. A weak pair that called a turn bet of 3/4 pot or more lost 17 +/- 4.5 big blinds a call (n 200, every card
 * known), facing a raise 34 +/- 9, while the same hand calling under 0.4 pot earned: the reference priced the call
 * against a generic range and never read what a wager of that size on that line holds.
 *
 * WHAT IT GUARDS:
 *  A  the weak pair: one pair below the top board card and nothing better; the strong draw is the engine's outs count;
 *  B  the arithmetic: shares, realization and value equal an independent calculation from the table;
 *  C  the regions of the fit are the regions of the decision (one holding's region reproduces the engine's cut);
 *  D  through the whole decision: a call that prices at or under 0 becomes a fold, a call that prices over 0 stays, a
 *     fold and a raise are never changed, a hand that is not a weak pair is never priced;
 *  E  the river, the flop, a third player, a tournament, an All-In-Or-Fold table, a bomb pot and another game pass
 *     through; no name or label changes the answer;
 *  F  no random draw; the same state gives the same answer;
 *  G  the table: the engine's regions, well-formed cells, the fit's rule, every realization cell;
 *  H  registered off, a per-hand receipt, and cheap: at most 2 times the option-off decision on the spots it prices.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { saveFastRandom, seedFastRandom } from './HorseEval.js';
import { holdemTurnDrawOuts } from './HorseHoldemCashAdaptationParity.js';
import {
  CASH_TURN_WAGER_RULE,
  cashTurnCallRealization,
  cashTurnWagerShares,
  turnEquityAgainst,
  turnHoldingRegion,
  weakPairOnTurn,
  weakPairTurnCallPrice,
} from './HorseHoldemCashWeakPairTurnCall.js';
import {
  VILLAIN_ID,
  cards,
  weakPairTurnSpot,
  type TurnSpot,
} from './HorseHoldemCashWeakPairTurnCall.test-support.js';
import {
  HOLDEM_FACING_BET_REGION_FROM,
  holdemFacingBetSizeCell,
  holdemTurnFacingBetRegionEquities,
} from './HorseHoldemFacingBetPeoplePrior.js';
import { HAND_OPTION_RULE_RECEIPTS } from './HorseHandOptionReceipts.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import tables from './HorseHoldemCashTurnWagerRanges.json' with { type: 'json' };
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  SETTLE_NEAR_LIMIT,
  settledCostLine,
  unsettledCostMessage,
} from '../testing/settledCost.js';
import type { Card } from '../types.js';

// the repository fit of the table: the law holds the table's rule and cells to the fit's
const { RULE, REALIZATION_CELLS } = (await import(
  new URL('../../../scripts/ops/holdem-cash-turn-wager-range-fit.mjs', import.meta.url).href
)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const OPT = 'holdemCashWeakPairTurnCallIsPriced';
const SEEDS = [1, 7, 42, 101, 2026, 5, 13, 77, 9, 31];
const CELLS = tables.cells as Record<string, number[]>;

function run(
  spot: TurnSpot,
  on: boolean,
  seed = 1,
  patch: (gs: HorseGameStateV2) => void = () => {}
) {
  const { hero, gs } = weakPairTurnSpot(spot);
  patch(gs);
  HorseMind.reset();
  drainFires();
  seedFastRandom(seed);
  const d = HorseLogic.decide(structuredClone(hero), structuredClone(gs), 'balanced', {}, {
    mind: true,
    telemetry: true,
    ...(on ? { [OPT]: true } : {}),
  } as never);
  const fires = new Set(drainFires().map((f) => f.feature));
  return { d, fires };
}
/** What a decision does (its receipts carry stopwatch readings that differ run to run). */
const untimed = (d: { action: string; amount?: number }) => ({
  action: d.action,
  amount: d.amount ?? null,
});
const priced = (f: ReadonlySet<string>) => f.has('holdem_cash_weak_pair_turn_call_priced_seen');

/** Weak pairs with no strong draw, and the boards they sit on. */
const WEAK: Array<[string, string]> = [
  ['9c8d', 'Kh9h4c2s'],
  ['7s7d', 'AcJh5h3d'],
  ['Td6c', 'QdTs3s2c'],
  ['5h4h', 'Ks8c5d2s'],
  ['JcTd', 'AsJd7c3h'],
];

beforeAll(() => enableBrainTelemetry());
afterEach(() => {
  HorseMind.reset();
  drainFires();
});

describe('LAW A: the weak pair', () => {
  it('is one pair below the top board card and nothing better', () => {
    const is = (hole: string, board: string) => weakPairOnTurn(cards(hole), cards(board));
    for (const [hole, board] of WEAK)
      expect(is(hole, board), `${hole} ${board}`).toEqual({ draw: false });
    // top pair, an overpair, no pair
    expect(is('KcTd', 'Kh9h4c2s')).toBeNull();
    expect(is('AsAd', 'Kh9h4c2s')).toBeNull();
    expect(is('QcJd', 'Kh9h4c2s')).toBeNull();
    // two pair, a set, trips, a straight, a flush with a hole card
    expect(is('9c4d', 'Kh9h4c2s')).toBeNull();
    expect(is('9c9d', 'Kh9h4c2s')).toBeNull();
    expect(is('9c8d', 'Kh9h9s2s')).toBeNull();
    expect(is('6c5d', 'Kh4h3c2s')).toBeNull();
    expect(is('9h3h', 'Kh9c4h2h')).toBeNull();
    // a board that pairs twice or trips: the pair is not the Horse's hand
    expect(is('5c5d', 'KhKs7c7d')).toBeNull();
    expect(is('5c5d', 'KhKsKc7d')).toBeNull();
    // a pocket pair under one board pair is still its own pair
    expect(is('8c8d', 'KhKs7c2d')).toEqual({ draw: false });
    // bad input
    expect(is('9c8d', 'Kh9h4c')).toBeNull();
  });
  it('carries a strong draw when the engine counts eight outs or more', () => {
    for (const [hole, board, draw] of [
      ['9h8h', 'Kh9c4h2s', true], // a flush draw
      ['9c8d', 'Tc7h9s2d', true], // open-ended
      ['9c8d', 'Kh9h4c2s', false],
      ['9c5d', 'Kh9h6c2s', false], // nothing more than the pair
    ] as const) {
      const w = weakPairOnTurn(cards(hole), cards(board));
      expect(w, `${hole} ${board}`).not.toBeNull();
      expect(w!.draw).toBe(draw);
      expect(w!.draw).toBe(
        holdemTurnDrawOuts(cards(hole), cards(board)) >= CASH_TURN_WAGER_RULE.drawOuts
      );
    }
  });
});

describe('LAW B: the price', () => {
  const pooled = (prefix: string): number[] => {
    const out = [0, 0, 0, 0, 0, 0];
    for (const [k, c] of Object.entries(CELLS))
      if (k === prefix || k.startsWith(`${prefix}|`)) c.forEach((x, i) => (out[i] += x));
    return out;
  };
  const sharesByHand = (kind: string, ratio: number, line: string, pot: string): number[] => {
    const size = holdemFacingBetSizeCell(ratio);
    const top = pooled(kind);
    let p = top.map((x) => x / top.reduce((a, b) => a + b, 0));
    for (const key of [
      `${kind}|${size}`,
      `${kind}|${size}|${line}`,
      `${kind}|${size}|${line}|${pot}`,
    ]) {
      const c = pooled(key);
      const n = c.reduce((a, b) => a + b, 0);
      p = c.map((x, i) => (x + 20 * p[i]) / (n + 20));
    }
    return p;
  };
  it('shares, realization and value equal an independent calculation', () => {
    expect(CASH_TURN_WAGER_RULE.shrinkWagers).toBe(20);
    for (const [kind, ratio, line, pot] of [
      ['bet', 0.9, 'b', 'single'],
      ['bet', 0.3, 'x', 'limped'],
      ['bet', 0.55, 'c', 'reraised'],
      ['raise', 0.6, 'c', 'single'],
      ['bet', 1.4, 'b', 'single'],
    ] as const) {
      const { share } = cashTurnWagerShares(kind, ratio, line, pot);
      const want = sharesByHand(kind, ratio, line, pot);
      share.forEach((s, i) => expect(s).toBeCloseTo(want[i], 12));
      expect(share.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    }
    const all = tables.realization.all;
    const base = all.won / all.priced;
    for (const [draw, seat, key] of [
      [false, 'last', 'made|last'],
      [false, 'first', 'made|first'],
      [true, 'last', 'draw|last'],
      [true, 'first', 'draw|first'],
      [false, 'allIn', 'allIn'],
      [true, 'allIn', 'allIn'],
    ] as const) {
      const c = (tables.realization as Record<string, { n: number; won: number; priced: number }>)[
        key
      ];
      const k = CASH_TURN_WAGER_RULE.shrinkCalls;
      expect(cashTurnCallRealization(draw, seat)).toBeCloseTo(
        (c.n * (c.won / c.priced) + k * base) / (c.n + k),
        12
      );
    }
    const hero = cards('9c8d');
    const board = cards('Kh9h4c2s');
    const slow = holdemTurnFacingBetRegionEquities(hero, board)!;
    const p = weakPairTurnCallPrice(hero, board, {
      kind: 'bet',
      ratio: 0.9,
      line: 'b',
      pot: 'single',
      winnable: 190,
      toCall: 90,
      fees: 0,
      seat: 'first',
      draw: false,
    })!;
    const share = sharesByHand('bet', 0.9, 'b', 'single');
    const equity = share.reduce((a, s, i) => a + s * (slow.wins[i] as number), 0);
    expect(p.equity).toBeCloseTo(equity, 9);
    expect(p.value).toBeCloseTo(cashTurnCallRealization(false, 'first') * equity * 280 - 90, 6);
    expect(p.answer).toBe(p.value > 0 ? 'call' : 'fold');
  });
  it('a big barrel is a fold and a small stab a call for the same weak pair; a raise is a fold', () => {
    const hero = cards('9c8d');
    const board = cards('Kh9h4c2s');
    const at = (kind: 'bet' | 'raise', ratio: number, line: 'b' | 'c' | 'x') =>
      weakPairTurnCallPrice(hero, board, {
        kind,
        ratio,
        line,
        pot: 'single',
        winnable: 100 * (1 + ratio),
        toCall: 100 * ratio,
        fees: 0,
        seat: 'first',
        draw: false,
      })!;
    expect(at('bet', 0.9, 'b').answer).toBe('fold');
    expect(at('bet', 1.3, 'b').answer).toBe('fold');
    expect(at('bet', 0.3, 'x').answer).toBe('call');
    expect(at('raise', 0.6, 'c').answer).toBe('fold');
    // the bigger wager is the stronger range: the same hand has less equity against it
    expect(at('bet', 0.9, 'b').equity).toBeLessThan(at('bet', 0.3, 'b').equity);
  });
});

describe('LAW C: the regions of the fit are the regions of the decision', () => {
  it("each holding's region, taken one at a time, reproduces the engine's region equities", () => {
    for (const [hole, boardText] of [WEAK[0], WEAK[2]]) {
      const hero = cards(hole);
      const board = cards(boardText);
      const engine = holdemTurnFacingBetRegionEquities(hero, board)!;
      const dead = new Set([...hero, ...board].map((c) => `${c.rank}${c.suit}`));
      const deck: Card[] = [];
      for (const rank of '23456789TJQKA')
        for (const suit of ['clubs', 'diamonds', 'hearts', 'spades'] as const)
          if (!dead.has(`${rank}${suit}`)) deck.push({ rank, suit } as Card);
      const win = [0, 0, 0, 0, 0, 0];
      const cnt = [0, 0, 0, 0, 0, 0];
      let holdings = 0;
      for (let a = 0; a < deck.length; a++)
        for (let b = a + 1; b < deck.length; b++) {
          const v = [deck[a], deck[b]];
          const r = turnHoldingRegion(hero, board, v)!;
          const eq = turnEquityAgainst(hero, board, v)!;
          // 44 rivers each: weigh by the rivers the holding leaves (the same for every holding)
          win[r] += eq;
          cnt[r] += 1;
          holdings += 1;
        }
      expect(holdings).toBe(engine.holdings);
      for (let r = 0; r < 6; r++)
        if (cnt[r] > 0) expect(win[r] / cnt[r]).toBeCloseTo(engine.wins[r] as number, 9);
    }
    expect(turnHoldingRegion(cards('9c8d'), cards('Kh9h4c2s'), cards('9c2d'))).toBeNull();
  });
});

describe('LAW D: through the whole decision', () => {
  it('a call that prices at or under 0 becomes a fold; a fold or a raise is never changed', () => {
    let calls = 0;
    for (const [hole, board] of WEAK)
      for (const spot of [
        { hole, board, frac: 0.8, line: 'b' as const },
        { hole, board, frac: 0.8, line: 'x' as const },
        { hole, board, frac: 0.6, line: 'c' as const, kind: 'raise' as const },
      ]) {
        const { hero, gs } = weakPairTurnSpot(spot);
        const toCall = gs.currentBet - hero.bet;
        const price = weakPairTurnCallPrice(hero.cards, gs.communityCards, {
          kind: spot.kind ?? 'bet',
          ratio: toCall / (gs.pot - toCall),
          line: spot.line,
          pot: 'single',
          winnable: gs.pot,
          toCall,
          fees: 0,
          seat: 'first',
          draw: false,
        })!;
        expect(price.answer, `${hole} ${board} ${spot.frac}`).toBe('fold');
        for (const seed of SEEDS) {
          const off = run(spot, false, seed);
          const on = run(spot, true, seed);
          if (off.d.action === 'call') {
            calls += 1;
            expect(on.d.action).toBe('fold');
            expect(on.d.amount).toBeUndefined();
            expect(on.fires.has('holdem_cash_weak_pair_turn_call_fold')).toBe(true);
          } else {
            expect(untimed(on.d)).toEqual(untimed(off.d));
            expect(priced(on.fires)).toBe(false);
          }
        }
      }
    // the fixture reaches calls: the law is not vacuous
    expect(calls).toBeGreaterThan(0);
  });
  it('a call that prices over 0 stays, and says it was priced', () => {
    let calls = 0;
    for (const [hole, board] of WEAK) {
      const spot = { hole, board, frac: 0.3, line: 'x' as const };
      for (const seed of SEEDS) {
        const off = run(spot, false, seed);
        const on = run(spot, true, seed);
        expect(untimed(on.d)).toEqual(untimed(off.d));
        if (off.d.action === 'call') {
          calls += 1;
          expect(on.fires.has('holdem_cash_weak_pair_turn_call_kept_seen')).toBe(true);
        }
      }
    }
    expect(calls).toBeGreaterThan(0);
  });
  it('top pair, an overpair, two pair and no pair are never priced: no fold of a better hand is added', () => {
    for (const [hole, board] of [
      ['KcTd', 'Kh9h4c2s'],
      ['AsAd', 'Kh9h4c2s'],
      ['9c4d', 'Kh9h4c2s'],
      ['QcJd', 'Kh9h4c2s'],
      ['9c9d', 'Kh9h4c2s'],
    ])
      for (const frac of [0.5, 0.9, 1.3])
        for (const seed of SEEDS.slice(0, 5)) {
          const off = run({ hole, board, frac, line: 'b' }, false, seed);
          const on = run({ hole, board, frac, line: 'b' }, true, seed);
          expect(untimed(on.d)).toEqual(untimed(off.d));
          expect(priced(on.fires)).toBe(false);
        }
  });
});

describe('LAW E: everybody else passes through', () => {
  const SPOT: TurnSpot = { hole: '9c8d', board: 'Kh9h4c2s', frac: 0.9, line: 'b' };
  const same = (spot: TurnSpot, patch?: (gs: HorseGameStateV2) => void) => {
    for (const seed of SEEDS) {
      const off = run(spot, false, seed, patch);
      const on = run(spot, true, seed, patch);
      expect(untimed(on.d)).toEqual(untimed(off.d));
      expect(priced(on.fires)).toBe(false);
      expect(on.fires.has('holdem_cash_weak_pair_turn_call_fold')).toBe(false);
    }
  };
  it('a third player, the flop, the river', () => {
    same({ ...SPOT, third: true });
    same(SPOT, (gs) =>
      Object.assign(gs, { stage: 'flop', communityCards: gs.communityCards.slice(0, 3) })
    );
    same(SPOT, (gs) =>
      Object.assign(gs, {
        stage: 'river',
        communityCards: [...gs.communityCards, cards('3d')[0]],
        actionHistory: gs.actionHistory!.map((a) =>
          a.stage === 'turn' ? { ...a, stage: 'river' } : a
        ),
      })
    );
  });
  it('a tournament, an All-In-Or-Fold table, a bomb pot, another game', () => {
    same(SPOT, (gs) => Object.assign(gs, { gameMode: 'tournament', format: 'tournament' }));
    same(SPOT, (gs) => Object.assign(gs, { allInOrFold: true }));
    same(SPOT, (gs) => Object.assign(gs, { bombPot: true }));
    same(SPOT, (gs) => Object.assign(gs, { gameVariant: 'short_deck' }));
  });
  it('nobody is read by name or label', () => {
    // every seat a Horse, then every seat a person: the same answer as the plain state
    const labelled = (horse: boolean) => (gs: HorseGameStateV2) => {
      for (const p of gs.players) Object.assign(p, { is_horse: horse, username: 'x' });
      gs.humanUserIds = horse ? [] : [VILLAIN_ID];
    };
    for (const seed of SEEDS) {
      const base = run(SPOT, true, seed).d;
      for (const horse of [true, false])
        expect(run(SPOT, true, seed, labelled(horse)).d.action).toBe(base.action);
    }
  });
});

describe('LAW F: no draw, one answer for one state', () => {
  it('the price leaves the random stream alone and repeats', () => {
    seedFastRandom(9);
    const before = saveFastRandom();
    const spot = {
      kind: 'bet' as const,
      ratio: 0.9,
      line: 'b' as const,
      pot: 'single' as const,
      winnable: 190,
      toCall: 90,
      fees: 0,
      seat: 'last' as const,
      draw: false,
    };
    const a = weakPairTurnCallPrice(cards('9c8d'), cards('Kh9h4c2s'), spot);
    const b = weakPairTurnCallPrice(cards('9c8d'), cards('Kh9h4c2s'), spot);
    expect(saveFastRandom()).toEqual(before);
    expect(a).toEqual(b);
  });
  it('the same seed gives the same decision twice', () => {
    const spot: TurnSpot = { hole: '9c8d', board: 'Kh9h4c2s', frac: 0.9, line: 'b' };
    for (const seed of SEEDS)
      expect(untimed(run(spot, true, seed).d)).toEqual(untimed(run(spot, true, seed).d));
  });
});

describe('LAW G: the table', () => {
  it("has the engine's regions, well-formed cells, the fit's rule and every realization cell", () => {
    expect(tables.regions.from).toEqual([...HOLDEM_FACING_BET_REGION_FROM]);
    expect(tables.rule).toEqual(JSON.parse(JSON.stringify(RULE)));
    for (const [k, c] of Object.entries(CELLS)) {
      expect(k).toMatch(
        /^(bet|raise)\|(a<40|b40-70|c70-110|d>110)\|[bcx]\|(limped|single|reraised)$/
      );
      expect(c.length).toBe(6);
      for (const x of c) expect(Number.isInteger(x) && x >= 0).toBe(true);
    }
    const total = Object.values(CELLS).reduce((a, c) => a + c.reduce((x, y) => x + y, 0), 0);
    expect(total).toBe(tables.source.wagers);
    expect(total).toBeGreaterThanOrEqual(10000);
    for (const cell of REALIZATION_CELLS as string[]) {
      const c = (tables.realization as Record<string, { n: number; won: number; priced: number }>)[
        cell
      ];
      expect(c, cell).toBeTruthy();
      expect(c.priced).toBeGreaterThan(0);
    }
    expect(tables.realization.all.n).toBe(tables.source.weakPairCalls);
  });
});

describe('LAW H: registered, receipted, and cheap', () => {
  it('ships off with a per-hand receipt', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(
      (HAND_OPTION_RULE_RECEIPTS as Record<string, string>).holdem_cash_weak_pair_turn_call_fold
    ).toBe(OPT);
  });
  it('costs at most 2 times the option-off decision on the spots it prices', () => {
    const spots: TurnSpot[] = WEAK.flatMap(([hole, board]) => [
      { hole, board, frac: 0.9, line: 'b' as const },
      { hole, board, frac: 0.3, line: 'x' as const },
    ]);
    const all = (on: boolean) => () => {
      for (const s of spots) for (let i = 0; i < 3; i++) run(s, on, i + 1);
    };
    const cost = measureRelativeCost(all(true), all(false), {
      warmupRounds: 3,
      rounds: 15,
      settle: SETTLE_NEAR_LIMIT,
    });
    console.info(settledCostLine('aHoldemCashWeakPairTurnCallIsPriced', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeLessThanOrEqual(2);
  }, 300_000);

  it('a real cost fails it: the option-off decisions made once more on the option\u2019s side', () => {
    const spots: TurnSpot[] = WEAK.flatMap(([hole, board]) => [
      { hole, board, frac: 0.9, line: 'b' as const },
      { hole, board, frac: 0.3, line: 'x' as const },
    ]);
    const all = (on: boolean) => () => {
      for (const s of spots) for (let i = 0; i < 3; i++) run(s, on, i + 1);
    };
    const cost = measureRelativeCost(
      () => {
        all(true)();
        all(false)();
      },
      () => {
        all(false)();
      },
      { warmupRounds: 3, rounds: 15, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(settledCostLine('aHoldemCashWeakPairTurnCallIsPriced, added cost', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeGreaterThan(2);
  }, 300_000);
});
