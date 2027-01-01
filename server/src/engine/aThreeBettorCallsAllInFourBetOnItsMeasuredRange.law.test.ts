/**
 * LAW: A 3-BETTOR CALLS AN ALL-IN 4-BET ON ITS MEASURED RANGE (option
 * holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange, default OFF; PLO/NLH lane worker nlh32, 2026-12-25;
 * docs/horse-root-causes.d/a-three-bettor-facing-an-all-in-four-bet-had-no-price-above-25-bb.md).
 *
 * A Horse that 3-bet and was moved all in on above 25 big blinds was answered by the preflop reference's fixed strength
 * bars (exit p.reraised_fold): no range, no pot, no price. It folded JJ, TT, AQo and AJo needing a third of the pot
 * against all-in 4-bets that people make with 82o, A5o and 87o beside their premiums.
 *
 * What holds:
 *   1. the table is the generated one and a population estimate; a thin or one-player table is not read;
 *   2. the price equals an independent calculation (the lower of the exact equity against every shown hand and against
 *      the opener's alone, the engine's own all-in call price, the lock margin), and is null outside the measured
 *      depth and hand classes;
 *   3. the decision: the recorded folds call with the option on (RED without it); aces, a weak hand, a deeper stack,
 *      25 big blinds or less, a 4-bet that is not all in, a third player in the hand, the opener's seat, an
 *      All-In-Or-Fold table and a satellite decide exactly as before; off, absent and a truthy non-boolean are the same;
 *   4. it only ever turns a fold into a call (every class at every measured depth), it reads nobody's identity, a
 *      20 bb+ stack still calls an all-in under 3 bb, and prize pressure raises the equity the call needs;
 *   5. receipts name the changed decision.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { disarmBrainTelemetryForTest, drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  HOLDEM_CLASSES,
  HOLDEM_TOURNAMENT_ALL_IN_LOCK_MARGIN,
  holdemClassComboCount,
} from './HorseHoldemTournamentAllInCall.js';
import { holdemExactHeadsUpEquity } from './HorseHoldemPreflopExactEquity.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  type Act,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import {
  THREE_BETTOR_ALL_IN_FOUR_BET_OPTION,
  THREE_BETTOR_CALL_CLASSES,
  THREE_BETTOR_DEPTH_ABOVE_BB,
  THREE_BETTOR_DEPTH_AT_MOST_BB,
  THREE_BETTOR_MAX_TOP_SHARE,
  THREE_BETTOR_MIN_OPENER_PLAYERS,
  THREE_BETTOR_MIN_OPENER_SHOWN,
  THREE_BETTOR_MIN_PLAYERS,
  THREE_BETTOR_MIN_SHOWN,
  allInFourBetMeasuredRange,
  allInFourBetOpenerRange,
  threeBettorAllInFourBetPrice,
  threeBettorStandsAsideNearTheMoney,
} from './HorseHoldemTournamentThreeBettorAllInFourBet.js';
import table from './HorseHoldemTournamentAllInFourBetRange.json' with { type: 'json' };
import type { Card, SeatPlayer } from '../types.js';

const SEEDS = [1, 7, 42];
type Arm = 'absent' | false | true | 'yes' | 1;
const SUITS: Record<string, Card['suit']> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const hand = (text: string): Card[] =>
  [text.slice(0, 2), text.slice(2, 4)].map((c) => ({ rank: c[0], suit: SUITS[c[1]] }) as Card);
/** Two cards of a class label ('JJ', 'AQo', 'KQs'). */
const cardsOfClass = (cls: string): string =>
  cls.length === 2
    ? `${cls[0]}d${cls[1]}c`
    : cls.endsWith('s')
      ? `${cls[0]}d${cls[1]}d`
      : `${cls[0]}d${cls[1]}c`;

describe('the table', () => {
  it('is the generated one: counts that hang together, and a population estimate', () => {
    expect(THREE_BETTOR_ALL_IN_FOUR_BET_OPTION).toBe(
      'holdemTournamentThreeBettorCallsAllInFourBetOnItsMeasuredRange'
    );
    expect(table.depth).toEqual({ aboveBB: 25, atMostBB: 40 });
    expect(THREE_BETTOR_DEPTH_ABOVE_BB).toBe(25);
    expect(THREE_BETTOR_DEPTH_AT_MOST_BB).toBe(40);
    const shown = Object.values(table.classes).reduce((a, b) => a + b, 0);
    expect(shown).toBe(table.source.shown);
    expect(table.source.fourBets).toBeGreaterThanOrEqual(shown);
    for (const cls of Object.keys(table.classes)) expect(HOLDEM_CLASSES).toContain(cls);
    expect(shown).toBeGreaterThanOrEqual(THREE_BETTOR_MIN_SHOWN);
    expect(table.people.players).toBeGreaterThanOrEqual(THREE_BETTOR_MIN_PLAYERS);
    expect(table.people.topShare as number).toBeLessThanOrEqual(THREE_BETTOR_MAX_TOP_SHARE);
    for (const c of Object.values(table.cells)) expect(c.n).toBe(shown);
    const shares = Object.values(table.cells).reduce((a, c) => a + (c.rate as number), 0);
    expect(Math.abs(shares - 1)).toBeLessThan(2e-4);
    expect(allInFourBetMeasuredRange()).not.toBeNull();
    // the two roles are kept apart and add up to the pooled hands; the pooling test that refutes one range is declared
    const byRole = table.classesByRole;
    expect(byRole.opener.shown + byRole.cold.shown).toBe(shown);
    for (const cls of Object.keys(table.classes))
      expect(
        ((byRole.opener.classes as Record<string, number>)[cls] ?? 0) +
          ((byRole.cold.classes as Record<string, number>)[cls] ?? 0)
      ).toBe((table.classes as Record<string, number>)[cls]);
    const role = table.pools.find((x) => x.what.startsWith('who made the all-in 4-bet'))!;
    expect(role.pooled).toBe(false);
    expect(role.p as number).toBeLessThan(0.05);
    expect(allInFourBetOpenerRange()).not.toBeNull();
    expect(THREE_BETTOR_MIN_OPENER_SHOWN).toBe(10);
    expect(THREE_BETTOR_MIN_OPENER_PLAYERS).toBe(5);
    expect(THREE_BETTOR_MIN_SHOWN).toBe(20);
    expect(THREE_BETTOR_MIN_PLAYERS).toBe(8);
    expect(THREE_BETTOR_MAX_TOP_SHARE).toBeCloseTo(1 / 3, 12);
  });

  it('a thin table, too few people or one person holding over a third is not read', () => {
    const t = (n: number, players: number, topShare: number | null) => ({
      depth: { aboveBB: 25, atMostBB: 40 },
      people: { players, topShare },
      classes: { AA: n - 10, '72o': 10 },
    });
    expect(allInFourBetMeasuredRange(t(20, 8, 0.3))).not.toBeNull();
    expect(allInFourBetMeasuredRange(t(19, 8, 0.3))).toBeNull();
    expect(allInFourBetMeasuredRange(t(20, 7, 0.3))).toBeNull();
    expect(allInFourBetMeasuredRange(t(20, 8, 0.34))).toBeNull();
    expect(allInFourBetMeasuredRange(t(20, 8, null))).toBeNull();
    expect(
      allInFourBetMeasuredRange({ ...t(20, 8, 0.3), classes: { AA: 10, notAClass: 10 } })
    ).toBeNull();
    // the opener's range is a guard with its own minimum; without it nothing is priced
    const r = (shownHands: number, players: number, topShare: number | null) => ({
      shown: shownHands,
      players,
      topShare,
      classes: { AA: shownHands - 2, AKo: 2 },
    });
    expect(allInFourBetOpenerRange(r(10, 5, 0.3))).not.toBeNull();
    expect(allInFourBetOpenerRange(r(9, 5, 0.3))).toBeNull();
    expect(allInFourBetOpenerRange(r(10, 4, 0.3))).toBeNull();
    expect(allInFourBetOpenerRange(r(10, 5, 0.34))).toBeNull();
    expect(allInFourBetOpenerRange({ ...r(10, 5, 0.3), shown: 11 })).toBeNull();
    expect(
      threeBettorAllInFourBetPrice({
        hero: hand('JdJc'),
        effectiveBB: 32,
        call: 2500,
        winnable: 4150,
        bubbleFactor: 1,
        openerRange: null,
      })
    ).toBeNull();
    // a table that is not read prices nothing
    expect(
      threeBettorAllInFourBetPrice({
        hero: hand('JdJc'),
        effectiveBB: 32,
        call: 2500,
        winnable: 4150,
        bubbleFactor: 1,
        range: allInFourBetMeasuredRange(t(19, 8, 0.3)),
      })
    ).toBeNull();
  });
});

describe('the price', () => {
  const range = new Float64Array(HOLDEM_CLASSES.length);
  for (const [cls, n] of Object.entries(table.classes))
    range[HOLDEM_CLASSES.indexOf(cls)] = n / holdemClassComboCount(cls);
  const opener = new Float64Array(HOLDEM_CLASSES.length);
  for (const [cls, n] of Object.entries(table.classesByRole.opener.classes))
    opener[HOLDEM_CLASSES.indexOf(cls)] = n / holdemClassComboCount(cls);

  it('equals an independent calculation for every measured class', () => {
    let calls = 0;
    for (const cls of THREE_BETTOR_CALL_CLASSES) {
      const hero = hand(cardsOfClass(cls));
      const call = 2500;
      const winnable = 4150;
      const got = threeBettorAllInFourBetPrice({
        hero,
        effectiveBB: 32,
        call,
        winnable,
        bubbleFactor: 1,
      });
      expect(got, cls).not.toBeNull();
      const pooled = holdemExactHeadsUpEquity(hero, range) as number;
      const againstOpener = holdemExactHeadsUpEquity(hero, opener) as number;
      // the lower of the two: the opener's all-in 4-bets are the stronger role
      const equity = Math.min(pooled, againstOpener);
      expect(got!.equityPooled).toBeCloseTo(pooled, 12);
      expect(got!.equityOpener).toBeCloseTo(againstOpener, 12);
      expect(got!.equity).toBeCloseTo(equity, 12);
      const needed = call / (winnable + call);
      expect(got!.price.requiredEquity).toBeCloseTo(needed, 12);
      expect(got!.price.margin).toBeCloseTo(equity - needed, 12);
      expect(got!.calls).toBe(equity - needed >= HOLDEM_TOURNAMENT_ALL_IN_LOCK_MARGIN);
      if (got!.calls) calls += 1;
    }
    expect(calls).toBeGreaterThan(0);
    expect(HOLDEM_TOURNAMENT_ALL_IN_LOCK_MARGIN).toBe(0.05);
  });

  it('is null outside the measured depth and outside the measured hand classes', () => {
    const at = (cards: string, effectiveBB: number) =>
      threeBettorAllInFourBetPrice({
        hero: hand(cards),
        effectiveBB,
        call: 2500,
        winnable: 4150,
        bubbleFactor: 1,
      });
    expect(at('JdJc', 25)).toBeNull();
    expect(at('JdJc', 25.01)).not.toBeNull();
    expect(at('JdJc', 40)).not.toBeNull();
    expect(at('JdJc', 40.01)).toBeNull();
    expect(at('JdJc', Number.NaN)).toBeNull();
    for (const cards of ['AdAc', 'KdKc', 'KdQc', '6d6c', 'Ad9d', '7d2c'])
      expect(at(cards, 32), cards).toBeNull();
    expect([...THREE_BETTOR_CALL_CLASSES].sort()).toEqual(
      [
        '77',
        '88',
        '99',
        'AJo',
        'AJs',
        'AKo',
        'AKs',
        'AQo',
        'AQs',
        'ATs',
        'JJ',
        'KQs',
        'QQ',
        'TT',
      ].sort()
    );
  });

  it('prize pressure raises the equity the call needs, and a worse price or a tighter range stops the call', () => {
    const at = (bubbleFactor: number, call = 2500, r?: Float64Array) =>
      threeBettorAllInFourBetPrice({
        hero: hand('AdJc'),
        effectiveBB: 32,
        call,
        winnable: 4150,
        bubbleFactor,
        ...(r ? { range: r } : {}),
      })!;
    expect(at(1.6).price.requiredEquity).toBeGreaterThan(at(1).price.requiredEquity);
    expect(at(1.6).price.margin).toBeLessThan(at(1).price.margin);
    expect(at(1, 3900).price.margin).toBeLessThan(at(1).price.margin);
    // the opener's range alone can stop a call the pooled range would make
    const tight = new Float64Array(HOLDEM_CLASSES.length);
    tight[HOLDEM_CLASSES.indexOf('AA')] = 1;
    const guarded = threeBettorAllInFourBetPrice({
      hero: hand('JdJc'),
      effectiveBB: 32,
      call: 2500,
      winnable: 4150,
      bubbleFactor: 1,
      openerRange: tight,
    })!;
    expect(guarded.equity).toBe(guarded.equityOpener);
    expect(guarded.equityPooled).toBeGreaterThan(guarded.equityOpener);
    expect(guarded.calls).toBe(false);
    const premiums = new Float64Array(HOLDEM_CLASSES.length);
    premiums[HOLDEM_CLASSES.indexOf('AA')] = 1;
    premiums[HOLDEM_CLASSES.indexOf('KK')] = 1;
    expect(at(1, 2500, premiums).calls).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------ the decision
interface Spot {
  gs: HorseGameStateV2;
  player: SeatPlayer;
}
/** The live action history marks every full raise (isFullRaise); the preflop reference counts raises by it. */
function fullRaises(gs: { actionHistory?: unknown }): void {
  for (const a of (gs.actionHistory ?? []) as Array<Record<string, unknown>>)
    a.isFullRaise = a.action === 'raise' || a.action === 'all_in';
}
/**
 * Six dealt, 100 chip big blind. Seat 4 raises first in to 220, the Horse (seat 5) re-raises to 700, the rest fold and
 * seat 4 moves all in; equal stacks of `bbs` big blinds unless `line` says otherwise.
 */
function spot(heroCards: string, bbs: number, line?: readonly Act[], extra: object = {}): Spot {
  const bb = 100;
  const seats = [1, 2, 3, 4, 5, 6];
  const stacks: Record<number, number> = {};
  for (const s of seats) stacks[s] = bbs * bb;
  const { gs, player } = buildSpot({
    bb,
    seats,
    dealer: 1,
    hero: 5,
    heroCards,
    stacks,
    streets: {
      preflop: line ?? [
        [4, 'raise', 220],
        [5, 'raise', 700],
        [6, 'fold', 0],
        [1, 'fold', 0],
        [2, 'fold', 0],
        [3, 'fold', 0],
        [4, 'all_in', 0],
      ],
    },
    playersLeft: 60,
    spotsPaid: 9,
    ...extra,
  });
  Object.assign(gs.tournament as unknown as Record<string, unknown>, {
    nearBubble: false,
    inMoney: false,
  });
  fullRaises(gs);
  return { gs, player };
}
function ask(s: Spot, arm: Arm, seed: number): { action: string; amount: number | null } {
  HorseMind.reset();
  seedFastRandom(seed);
  const d = HorseLogic.decide(
    structuredClone(s.player),
    structuredClone(s.gs),
    BASE_STYLE as never,
    BASE_MODS as never,
    {
      decisionTimeMs: BASE_DECISION_TIME_MS,
      telemetry: true,
      holdemTournamentAllInCallIsPriced: true,
      ...(arm === 'absent' ? {} : { [THREE_BETTOR_ALL_IN_FOUR_BET_OPTION]: arm }),
    } as never
  ) as unknown as { action: string; amount?: number };
  return { action: d.action, amount: typeof d.amount === 'number' ? d.amount : null };
}
const all = (s: Spot, arm: Arm) => SEEDS.map((seed) => ask(s, arm, seed));
const calls = (a: string) => a === 'call' || a === 'all_in';
const same = (s: Spot, arm: Arm = true) => {
  for (const seed of SEEDS) expect(ask(s, arm, seed)).toEqual(ask(s, 'absent', seed));
};

afterEach(() => HorseMind.reset());

describe('the decision', () => {
  it('RED then GREEN: at 32 bb the 3-bettor folds JJ, TT, AQo and AQs to the all-in 4-bet, and calls on the measured range', () => {
    for (const cards of ['JdJc', 'TdTc', 'AdQc', 'AdQd']) {
      const s = spot(cards, 32);
      for (const r of all(s, 'absent')) expect(r.action, cards).toBe('fold');
      for (const r of all(s, true)) expect(calls(r.action), cards).toBe(true);
    }
  });

  it('aces, a hand outside the classes and a hand under the price decide exactly as before', () => {
    same(spot('AdAc', 32));
    same(spot('7d2c', 32));
    same(spot('KdQc', 32));
    for (const r of all(spot('AdAc', 32), true)) expect(calls(r.action)).toBe(true);
    for (const r of all(spot('7d2c', 32), true)) expect(r.action).toBe('fold');
  });

  it('outside the measured node nothing moves: depth, a 4-bet that is not all in, a third player, the opener, All-In-Or-Fold, a satellite', () => {
    // deeper than the table, and at 25 big blinds or less (the all-in call price's own)
    same(spot('JdJc', 45));
    same(spot('JdJc', 60));
    same(spot('JdJc', 25));
    same(spot('AdQc', 20));
    // the 4-bet is not all in
    same(
      spot('JdJc', 32, [
        [4, 'raise', 220],
        [5, 'raise', 700],
        [6, 'fold', 0],
        [1, 'fold', 0],
        [2, 'fold', 0],
        [3, 'fold', 0],
        [4, 'raise', 1600],
      ])
    );
    // a third player is in the hand: the big blind called the 3-bet before the all in
    same(
      spot('JdJc', 32, [
        [4, 'raise', 220],
        [5, 'raise', 700],
        [6, 'fold', 0],
        [1, 'fold', 0],
        [2, 'fold', 0],
        [3, 'call', 0],
        [4, 'all_in', 0],
      ])
    );
    // a third player moved all in cold (the Horse 3-bet, the button jams over it): the all in is not the opener's
    // but it is still the third raise with one opponent left only after the opener folds; here the opener is still in
    same(
      spot('JdJc', 32, [
        [4, 'raise', 220],
        [5, 'raise', 700],
        [6, 'all_in', 0],
        [1, 'fold', 0],
        [2, 'fold', 0],
        [3, 'fold', 0],
        [4, 'call', 0],
      ])
    );
    // the Horse opened and one opponent moved all in over it (a re-jam, the second raise)
    same(
      spot('JdJc', 32, [
        [4, 'fold', 0],
        [5, 'raise', 220],
        [6, 'all_in', 0],
        [1, 'fold', 0],
        [2, 'fold', 0],
        [3, 'fold', 0],
      ])
    );
    // an All-In-Or-Fold table
    same(spot('JdJc', 32, undefined, { aof: true }));
    // a satellite
    const sat = spot('JdJc', 32);
    Object.assign(sat.gs.tournament as unknown as Record<string, unknown>, { satellite: true });
    same(sat);
  });

  it('near the money, at a final table and where the stage cannot be read it stands aside; far from it, and where one place is paid, it calls', () => {
    const staged = (stage: Record<string, unknown>): Spot => {
      const s = spot('JdJc', 32);
      Object.assign(s.gs.tournament as unknown as Record<string, unknown>, stage);
      return s;
    };
    for (const stage of [
      { playersLeft: 13, spotsPaid: 9 },
      { playersLeft: 14, spotsPaid: 9 },
      { playersLeft: 9, spotsPaid: 9 },
      { inMoney: true },
      { nearBubble: true },
      { handForHand: true },
      { finalTable: true },
      { spotsPaid: undefined },
      { playersLeft: undefined },
    ])
      same(staged(stage));
    for (const stage of [
      { playersLeft: 15, spotsPaid: 9 },
      { playersLeft: 6, spotsPaid: 1 },
    ])
      for (const r of all(staged(stage), true)) expect(calls(r.action)).toBe(true);
    // the predicate itself, at its edges
    const at = (playersLeft: number, spotsPaid: number) =>
      threeBettorStandsAsideNearTheMoney({ playersLeft, spotsPaid });
    expect([at(151, 100), at(150, 100), at(4, 2), at(3, 2), at(3, 1)]).toEqual([
      false,
      true,
      false,
      true,
      false,
    ]);
    expect(threeBettorStandsAsideNearTheMoney(undefined)).toBe(true);
    expect(threeBettorStandsAsideNearTheMoney({ playersLeft: NaN, spotsPaid: 9 })).toBe(true);
  });

  it('off, absent and a truthy non-boolean are the same decision on every spot of this law', () => {
    for (const s of [spot('JdJc', 32), spot('AdQc', 28), spot('9d9c', 38), spot('7d7c', 32)])
      for (const arm of [false, 'yes', 1] as const) same(s, arm);
  });

  it('it only ever turns a fold into a call: every class at the measured depths', () => {
    let changed = 0;
    for (const cls of HOLDEM_CLASSES) {
      for (const bbs of [26, 32, 40]) {
        const s = spot(cardsOfClass(cls), bbs);
        const off = ask(s, 'absent', 1);
        const on = ask(s, true, 1);
        if (on.action === off.action && on.amount === off.amount) continue;
        changed += 1;
        expect(off.action, `${cls} ${bbs}`).toBe('fold');
        expect(calls(on.action), `${cls} ${bbs}`).toBe(true);
        expect(THREE_BETTOR_CALL_CLASSES.has(cls), `${cls} ${bbs}`).toBe(true);
      }
    }
    expect(changed).toBeGreaterThan(0);
  }, 300_000);

  it('nobody is read: the same public spot decides the same whoever the all-in player is', () => {
    const s = spot('JdJc', 32);
    const other = structuredClone(s);
    for (const p of other.gs.players)
      if (p.seat === 4)
        Object.assign(p, {
          is_horse: false,
          user_id: '11111111-2222-4333-8444-555555555555',
          username: 'somebody',
        });
    for (const a of other.gs.actionHistory ?? [])
      if (a.seat === 4)
        (a as unknown as { userId: string }).userId = '11111111-2222-4333-8444-555555555555';
    for (const seed of SEEDS) {
      expect(ask(other, true, seed)).toEqual(ask(s, true, seed));
      expect(ask(other, 'absent', seed)).toEqual(ask(s, 'absent', seed));
    }
  });

  it('a 20 bb+ stack still calls an all-in under 3 bb, with the option on as without it', () => {
    const stacks = { 1: 3000, 2: 3000, 3: 3000, 4: 250, 5: 3000, 6: 3000 };
    const { gs, player } = buildSpot({
      bb: 100,
      seats: [1, 2, 3, 4, 5, 6],
      dealer: 1,
      hero: 3,
      heroCards: 'Kd7c',
      stacks,
      streets: {
        preflop: [
          [4, 'all_in', 0],
          [5, 'fold', 0],
          [6, 'fold', 0],
          [1, 'fold', 0],
          [2, 'fold', 0],
        ],
      },
      playersLeft: 60,
      spotsPaid: 9,
    });
    fullRaises(gs);
    const s = { gs, player };
    same(s);
    for (const r of all(s, true)) expect(calls(r.action)).toBe(true);
  });

  it('receipts: the price is seen, a changed decision is named fold -> call, and off leaves nothing', () => {
    enableBrainTelemetry();
    try {
      drainFires();
      ask(spot('JdJc', 32), true, 1);
      const fired = new Map(drainFires().map((r) => [r.feature, r.fires]));
      expect(fired.get('holdem_tournament_three_bettor_all_in_four_bet_seen')).toBe(1);
      expect(fired.get('holdem_tournament_three_bettor_all_in_four_bet_call')).toBe(1);
      ask(spot('JdJc', 32), 'absent', 1);
      const off = drainFires().map((r) => r.feature);
      expect(off.some((f) => f.startsWith('holdem_tournament_three_bettor_all_in_four_bet'))).toBe(
        false
      );
      ask(spot('7d2c', 32), true, 1);
      const out = drainFires().map((r) => r.feature);
      expect(out.some((f) => f.startsWith('holdem_tournament_three_bettor_all_in_four_bet'))).toBe(
        false
      );
    } finally {
      drainFires();
      disarmBrainTelemetryForTest();
    }
  });
});
