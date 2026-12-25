/**
 * LAW: holdemFlopTurnClosingRaiseCallIsPriced DECIDES A FOLD OR A CALL OF A CLOSING FLOP/TURN RAISE BY ONE PRICE, AND
 * TOUCHES NOTHING ELSE (lead-24 raisefold24, 2026-12-22; HorseHoldemClosingRaisePrice.ts).
 *  C1 the price: reproducible, orders hands, reads percentile with ties half, both verdicts exist, the margin holds;
 *  C2 the range table: 30 players or more, each once, shown cards only, its pools say what is out of scope;
 *  C3 in scope: folds become calls, the answer is a fold or a call (never a raise, no floor), the same on every seed
 *     and for every opponent id;
 *  C4 out of scope unchanged: first bets, a third wager, chips behind, a weaker hand, multiway, river, tournaments;
 *  C5 off and undefined identical, receipts registered;
 *  C6 COST LAW.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { SeatPlayer } from '../types.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import {
  CLOSING_RAISE_TOP_CLASS,
  closingRaiseShare,
  closingRaiseVerdict,
} from './HorseHoldemClosingRaisePrice.js';
import table from './HorseHoldemClosingRaiseRange.json' with { type: 'json' };
import { T0, cards, type Spot } from './HorseHoldemChangeAwareRead.test-support.js';
import { HAND_OPTION_RULE_RECEIPTS } from './HorseHandOptionReceipts.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const OPTION = 'holdemFlopTurnClosingRaiseCallIsPriced';
const COST_RATIO = 3;
const HERO = 'hero-cr';

/** Heads-up at the wager: the Horse opened, was called, bet `bet` into `pot` and was raised to `to` on `street`. */
function spot(o: {
  hole: string;
  board: string;
  street?: 'flop' | 'turn' | 'river';
  pot?: number;
  bet?: number;
  to?: number;
  heroBehind?: number;
  raiserBehind?: number;
  villainId?: string;
  shape?: 'raised' | 'firstBet' | 'thirdWager';
  third?: boolean;
  tournament?: boolean;
}): Spot {
  const street = o.street ?? 'turn';
  const n = street === 'flop' ? 3 : street === 'turn' ? 4 : 5;
  const pot0 = o.pot ?? 100;
  const bet = o.bet ?? 60;
  const to = o.to ?? 240;
  const v = o.villainId ?? 'villain-cr';
  const shape = o.shape ?? 'raised';
  const h: Array<Record<string, unknown>> = [];
  const add = (stage: string, s: number, action: string, amount: number) =>
    h.push({
      stage,
      seat: s,
      userId: s === 1 ? HERO : v,
      action,
      amount,
      timestamp: T0 - 60_000 + h.length * 1_000,
    });
  add('preflop', 1, 'raise', pot0 / 2);
  add('preflop', 2, 'call', pot0 / 2);
  for (const st of ['flop', 'turn'])
    if (st !== street && ['flop', 'turn', 'river'].indexOf(st) < n - 3) {
      add(st, 2, 'check', 0);
      add(st, 1, 'check', 0);
    }
  let heroIn = bet;
  if (shape === 'raised') {
    add(street, 2, 'check', 0);
    add(street, 1, 'bet', bet);
  } else if (shape === 'thirdWager') {
    add(street, 2, 'bet', 20);
    add(street, 1, 'raise', bet);
  } else {
    heroIn = 0;
    add(street, 1, 'check', 0);
  }
  add(street, 2, shape === 'firstBet' ? 'bet' : 'raise', to);
  const seat = (s: number, id: string, hole: string, stack: number, inFor: number): SeatPlayer =>
    ({
      seat: s,
      user_id: id,
      username: `p${s}`,
      stack,
      bet: inFor,
      totalInvested: pot0 / 2 + inFor,
      cards: cards(hole),
      is_folded: false,
      is_all_in: stack === 0,
      is_sitting_out: false,
      is_horse: s === 1,
    }) as never as SeatPlayer;
  const hero = seat(1, HERO, o.hole, o.heroBehind ?? 900, heroIn);
  const players = [hero, seat(2, v, '', o.raiserBehind ?? 0, to)];
  if (o.third) players.push(seat(3, 'third-cr', '', 500, 0));
  return {
    hero,
    gs: {
      players,
      communityCards: cards(o.board).slice(0, n),
      pot: pot0 + heroIn + to,
      currentBet: to,
      minRaise: to - heroIn,
      stage: street,
      gameVariant: 'nlh',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 1,
      actionHistory: h,
      gameMode: o.tournament ? 'tournament' : 'cash',
      format: o.tournament ? 'tournament' : 'cash',
    } as never,
  };
}
const decide = (s: Spot, on: boolean | undefined, seed = 11) => {
  HorseMind.reset();
  seedFastRandom(seed);
  return withDecisionFireScope(() =>
    HorseLogic.decide(structuredClone(s.hero), structuredClone(s.gs), 'balanced', {}, {
      mind: true,
      telemetry: true,
      decisionTimeMs: T0,
      ...(on === undefined ? {} : { [OPTION]: on }),
    } as never)
  );
};
const act = (d: { action: string; amount?: number }) => [d.action, d.amount ?? null];
const mine = (fired: ReadonlySet<string>) =>
  [...fired].filter((f) => f.startsWith('holdem_closing_raise_'));

const BOARDS = ['Kh9h4c2s', 'Qd8d3s2c', 'Ts7s6d2h', 'AcJh5h3d', 'KsQc7c4d', '9d8c5s3h'];
const HOLES = [
  'AhKd',
  'AdQs',
  'KcJd',
  'QhJc',
  'AsTd',
  'JcJd',
  'TcTh',
  'Ad9c',
  'AcAd',
  'KdQh',
  'As8s',
];
const grid = (more: Omit<Parameters<typeof spot>[0], 'hole' | 'board'> = {}): Spot[] =>
  BOARDS.flatMap((board) =>
    HOLES.filter((hole) => new Set(`${board}${hole}`.match(/../g)).size === 6).flatMap((hole) =>
      (['flop', 'turn'] as const).flatMap((street) =>
        [160, 240, 420].map((to) => spot({ hole, board, street, to, ...more }))
      )
    )
  );

afterEach(() => {
  drainFires();
  HorseMind.reset();
});

describe('LAW: holdemFlopTurnClosingRaiseCallIsPriced', () => {
  enableBrainTelemetry();

  it('C1: one reproducible price, both verdicts, one standard error of margin', () => {
    const top = closingRaiseShare(cards('AhKd'), cards('Kh9h4c2s'))!;
    expect(closingRaiseShare(cards('AhKd'), cards('Kh9h4c2s'))).toEqual(top);
    const pair = closingRaiseShare(cards('7d7c'), cards('Kh9h4c2s'))!;
    const nuts = closingRaiseShare(cards('KdKc'), cards('Kh9h4c2s'))!;
    expect(top.percentile).toBeGreaterThan(CLOSING_RAISE_TOP_CLASS);
    expect(pair.percentile).toBeLessThan(CLOSING_RAISE_TOP_CLASS);
    expect(nuts.percentile).toBeGreaterThan(0.99);
    expect(nuts.win).toBeGreaterThan(top.win);
    // a hand that only plays the board ties every other such holding: half of them count as beaten
    expect(closingRaiseShare(cards('2h3d'), cards('AcAdAhAs'))!.percentile).toBeLessThan(0.1);
    expect(closingRaiseShare(cards('AhKd'), cards('Kh9h'))).toBeNull();
    expect(closingRaiseShare(cards('AhAh'), cards('Kh9h4c'))).toBeNull();
    const at = (win: number, percentile = 0.95) =>
      closingRaiseVerdict({ percentile, win, se: 0.05 }, 300, 100, 0);
    expect([at(0.31), at(0.29), at(0.21), at(0.19), at(0.9, 0.84)]).toEqual([
      'call',
      'stands',
      'stands',
      'fold',
      'stands',
    ]);
    // rake comes off the prize
    expect(closingRaiseVerdict({ percentile: 0.95, win: 0.31, se: 0.05 }, 300, 100, 0.1)).toBe(
      'stands'
    );
  });

  it('C2: the range is people, each once, and the table says what it may not pool', () => {
    expect(table.fit.players).toBeGreaterThanOrEqual(30);
    expect(table.fit.eachPlayerOnce && table.fit.cardsShownOnly).toBe(true);
    expect(table.fit.topPlayerShare).toBeLessThanOrEqual(0.3);
    expect(table.pools.filter((p) => !p.pooled).map((p) => p.what)).toEqual([
      'hand class, below the 85th percentile',
      'wager of the street',
      'chips behind after the call',
    ]);
  });

  it('C3: in scope a fold may become a call; never a raise, one answer for every seed and opponent', () => {
    let foldToCall = 0;
    for (const s of grid()) {
      const off = decide(s, undefined);
      const on = decide(s, true);
      const top =
        closingRaiseShare(s.hero.cards, s.gs.communityCards)!.percentile >= CLOSING_RAISE_TOP_CLASS;
      if (off.value.action !== 'fold' && off.value.action !== 'call')
        expect(act(on.value)).toEqual(act(off.value));
      else {
        expect(['fold', 'call', 'all_in']).toContain(on.value.action);
        if (!top) expect(act(on.value)).toEqual(act(off.value));
        else expect(mine(on.fired)).toHaveLength(1);
        if (on.value.action !== off.value.action) {
          expect(mine(on.fired)[0]).toMatch(/_(call|fold)$/);
          for (const seed of [1, 7]) {
            const again = decide(s, undefined, seed).value.action;
            if (again === 'fold' || again === 'call')
              expect(decide(s, true, seed).value.action).toBe(on.value.action);
          }
        }
      }
      if (off.value.action === 'fold' && on.value.action === 'call') foldToCall++;
    }
    expect(foldToCall).toBeGreaterThan(0);
    const a = decide(spot({ hole: 'AhKd', board: BOARDS[0]!, villainId: 'one' }), true);
    const b = decide(spot({ hole: 'AhKd', board: BOARDS[0]!, villainId: 'two' }), true);
    expect(act(b.value)).toEqual(act(a.value));
  }, 120_000);

  it('C4: everything outside the node is untouched', () => {
    const base = { hole: 'AhKd', board: 'Kh9h4c2s7d' };
    const outside: Spot[] = [
      spot({ ...base, shape: 'firstBet' }),
      spot({ ...base, shape: 'thirdWager' }),
      spot({ ...base, raiserBehind: 400 }),
      spot({ ...base, third: true }),
      spot({ ...base, street: 'river' }),
      spot({ ...base, tournament: true }),
      ...grid({ raiserBehind: 400 }).slice(0, 60),
      ...grid({ shape: 'firstBet' }).slice(0, 60),
    ];
    for (const s of outside) {
      const on = decide(s, true);
      expect(mine(on.fired)).toEqual([]);
      expect(act(on.value)).toEqual(act(decide(s, undefined).value));
    }
  }, 120_000);

  it('C5: off is off and the receipts are registered', () => {
    for (const s of grid().slice(0, 40)) {
      const off = decide(s, false);
      expect(act(off.value)).toEqual(act(decide(s, undefined).value));
      expect(mine(off.fired)).toEqual([]);
    }
    const rules = HAND_OPTION_RULE_RECEIPTS as Record<string, string>;
    expect(rules.holdem_closing_raise_call).toBe(OPTION);
    expect(rules.holdem_closing_raise_fold).toBe(OPTION);
  });

  it('C6 COST LAW: on costs at most COST_RATIO x off on the spots it prices', () => {
    const spots = grid().slice(0, 60);
    const run = (on: boolean | undefined) => () => {
      for (const s of spots) decide(s, on);
    };
    const cost = measureRelativeCost(run(true), run(undefined), { warmupRounds: 1, rounds: 3 });
    console.info(`[${OPTION}] cost ratio ${cost.ratio.toFixed(2)} (limit ${COST_RATIO})`);
    expect(cost.ratio).toBeLessThanOrEqual(COST_RATIO);
  }, 300_000);
});
