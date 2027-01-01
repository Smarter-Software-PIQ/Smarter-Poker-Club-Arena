/**
 * LAW: THE PLO6 RIVER NUT RULES (V58 PAIRED BOARD, V59 NO PAIR) DO NOT FOLD A TOKEN CALL AGAINST ONE OPPONENT
 * (bettor3 for lead-28, 2026-12-28; docs/horse-root-causes.d/the-plo6-river-nut-rules-folded-a-cheap-call.md).
 *
 * Both rules ask how often ONE RANDOM hand beats the Horse and never who bet or how little. Their own cheap line stood at
 * 0.10 of the final pot; the one token line of the engine is 0.15 of the pot for a token of the stack. In between they
 * folded calls the Horse had made: on every banked river decision of Dec 23 to 27 the five such calls against one
 * opponent were worth +102.6 bb each on exact cards. At every other price the folded calls lost (268, -9.2 bb each), so
 * there the rules stand, and this law holds that as firmly.
 *
 * What holds:
 *   1. on the recorded nodes a token call stands, whatever the seed: rules on decides as rules off;
 *   2. everything beside it folds as before: a price of 0.15 or more, a call that is no token of the stack, a second
 *      opponent, a bomb pot;
 *   3. a raise at a token price becomes the call, as it does under the rule's own cheap price; it never becomes a fold;
 *   4. every reader that asks "would the live rule fold here" (the receipt check, the look-aheads) gets the same answer.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ActionRecord, Card, SeatPlayer } from '../types.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { plo6RiverLiveFoldTest, plo6RiverTokenCallStands } from './HorsePlo6PricingPort.js';

const SUIT: Record<string, string> = { h: 'hearts', d: 'diamonds', s: 'spades', c: 'clubs' };
const cards = (s: string): Card[] =>
  s.split(' ').map((x) => ({ rank: x.slice(0, -1), suit: SUIT[x.slice(-1)] }) as Card);
const SEEDS = Array.from({ length: 24 }, (_, i) => 1 + i * 7919);
const OFF = { v58Plo6RiverNuts: false, v59Plo6RiverUnpaired: false };

interface Spot {
  hole: string;
  board: string;
  /** the pot with the bet in it, the bet, the Horse's stack */
  pot: number;
  bet: number;
  stack: number;
  bb: number;
  tournament?: boolean;
  /** players still in beside the bettor */
  more?: number;
  bombPot?: boolean;
}
function spotOf(s: Spot): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const seat = (n: number, over: Partial<SeatPlayer>) =>
    ({
      seat: n,
      user_id: `u${n}`,
      username: `u${n}`,
      stack: 0,
      bet: 0,
      totalInvested: 0,
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
      cards: [],
      ...over,
    }) as SeatPlayer;
  const hero = seat(3, { stack: s.stack, cards: cards(s.hole) });
  const extra = Array.from({ length: s.more ?? 0 }, (_, i) => seat(4 + i, { stack: s.stack }));
  const act = (n: number, action: string, amount: number, t: number) =>
    ({ seat: n, userId: `u${n}`, action, amount, timestamp: t, stage: 'river' }) as ActionRecord;
  return {
    hero,
    gs: {
      players: [seat(2, { bet: s.bet, is_all_in: true }), hero, ...extra],
      communityCards: cards(s.board),
      pot: s.pot,
      currentBet: s.bet,
      minRaise: s.bet,
      lastRaise: s.bet,
      stage: 'river',
      gameVariant: 'plo6',
      bigBlind: s.bb,
      dealerSeat: 2,
      actionHistory: [act(3, 'check', 0, 1), act(2, 'all_in', s.bet, 2)],
      gameMode: s.tournament ? 'tournament' : 'cash',
      format: s.tournament ? 'mtt' : 'cash',
      ...(s.bombPot ? { bombPot: true } : {}),
    } as unknown as HorseGameStateV2,
  };
}
function decide(s: Spot, seed: number, opts: Record<string, unknown> = {}): string {
  const { hero, gs } = spotOf(s);
  seedFastRandom(seed);
  const d = HorseLogic.decide(hero, gs, 'balanced', {}, { mind: false, ...opts } as never);
  // an all-in for no more than the call is a call
  return d.action === 'all_in' && s.stack <= s.bet + 0.005 ? 'call' : d.action;
}
const folds = (s: Spot, opts = {}) => SEEDS.filter((x) => decide(s, x, opts) === 'fold').length;
const calls = (s: Spot, opts = {}) => SEEDS.filter((x) => decide(s, x, opts) === 'call').length;

/** Recorded nodes of Horses against Horses: two calls that would have won, and the one of the five that would have lost. */
const FLUSH_BOARD: Spot = {
  hole: 'As 4c Ah 4s 10d Kh', // hand 63491242, a price of 0.122
  board: '5c 6c 8c 3c 2s',
  pot: 44.28,
  bet: 6.18,
  stack: 112.71,
  bb: 0.25,
};
const TOURNAMENT: Spot = {
  hole: 'Kd 6d 9h 7s 4c 6c', // hand 63399644, a price of 0.106
  board: '6s 5s 3s 7h 8d',
  pot: 1173,
  bet: 139,
  stack: 985,
  bb: 40,
  tournament: true,
};
const LOSER: Spot = {
  hole: '2h 5h Qc 4d 9d 3h', // hand 63389261, a price of 0.109
  board: '6d 10h 4c 7h 8d',
  pot: 25.52,
  bet: 3.12,
  stack: 41.44,
  bb: 0.25,
};
const PAIRED: Spot = { ...FLUSH_BOARD, hole: 'Jc Js 8h 7h 4d 3s', board: '2h 2d Jd 10s 10c' };

describe('a token call against one opponent is not folded by the PLO6 river nut rules', () => {
  it('the recorded nodes: the call stands on every seed the Horse had made it', () => {
    let kept = 0;
    for (const s of [FLUSH_BOARD, TOURNAMENT, LOSER, PAIRED]) {
      const { hero, gs } = spotOf(s);
      expect(plo6RiverTokenCallStands(hero, gs)).toBe(true);
      for (const seed of SEEDS) {
        const off = decide(s, seed, OFF);
        const on = decide(s, seed);
        expect(on, `${s.hole} seed ${seed}`).toBe(
          off === 'raise' || off === 'all_in' ? 'call' : off
        );
        if (on === 'call') kept += 1;
      }
    }
    expect(kept).toBeGreaterThan(SEEDS.length);
  });

  it('a stack no larger than the bet: the last chips are a token whatever share of the stack they are', () => {
    const s = { ...FLUSH_BOARD, stack: 6 };
    expect(spotOf(s).hero.stack).toBe(6);
    expect(plo6RiverTokenCallStands(spotOf(s).hero, spotOf(s).gs)).toBe(true);
    expect(folds(s)).toBe(folds(s, OFF));
  });

  it('RED CONTROL: beside the line the rules fold what the brain calls, exactly as before', () => {
    for (const [name, s] of [
      ['a price of 0.17', { ...FLUSH_BOARD, pot: 30 }],
      ['the call is a fifth of the stack', { ...FLUSH_BOARD, stack: 30 }],
      ['a second opponent', { ...FLUSH_BOARD, more: 1 }],
      ['a bomb pot', { ...FLUSH_BOARD, bombPot: true }],
    ] as const) {
      const { hero, gs } = spotOf(s);
      expect(plo6RiverTokenCallStands(hero, gs), name).toBe(false);
      expect(plo6RiverLiveFoldTest(hero, gs), name).toBe(true);
      expect(folds(s), name).toBe(SEEDS.length);
    }
    // and the brain does call there: the folds are the rule's
    expect(calls({ ...FLUSH_BOARD, stack: 30 }, OFF)).toBeGreaterThan(0);
  });

  it('every reader of the live fold gets the live answer', () => {
    for (const s of [FLUSH_BOARD, TOURNAMENT, LOSER, PAIRED]) {
      const { hero, gs } = spotOf(s);
      expect(plo6RiverLiveFoldTest(hero, gs)).toBe(false);
    }
    // the two look-aheads ask the same function beside the threshold test
    const logic = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    const oop = readFileSync(new URL('./HorseOmahaOopChecks.ts', import.meta.url), 'utf8');
    const port = readFileSync(new URL('./HorsePlo6PricingPort.ts', import.meta.url), 'utf8');
    for (const src of [logic, oop, port]) {
      const asks = [...src.matchAll(/plo6RiverM1Fold\(\s*beaten/g)];
      expect(asks.length).toBe(1);
      expect(src.slice(asks[0]!.index, asks[0]!.index! + 220)).toContain(
        '!plo6RiverTokenCallStands('
      );
    }
    expect(logic).toContain(
      'if (price <= PLO6_RIVER_CHEAP_PRICE || plo6RiverTokenCallStands(player, gs)) {'
    );
  });
});
