/**
 * LAW: horseBluffIsPricedNeverRolled PRICES THE BLUFF, NEVER ROLLS IT (lead-19 nocoin19, 2026-12-11; default OFF).
 *
 * 1. The price (HorseBluffIsPricedNeverRolled.ts): the bet is made exactly when F P + (1 - F)(eqCalled (P + 2s) - s)
 *    beats eq P; a tie checks; F is the product of each opponent's fold share; his own fold record moves his share.
 * 2. Through HorseLogic.decide, with the option on, a bluff-candidate node gives the same action on every seed of the
 *    strategy stream (the rolled sites are priced), and the option's verdict receipt fires; off, it never fires.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import {
  pricedBluffFoldShare,
  pricedBluffLineOf,
  pricedBluffVerdict,
} from './HorseBluffIsPricedNeverRolled.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  return out;
};
const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };
const FIXED_TIME_MS = Date.UTC(2026, 11, 11, 12, 0, 0);

afterEach(() => {
  drainFires();
  disarmBrainTelemetryForTest();
  HorseMind.reset();
});

describe('LAW horseBluffIsPricedNeverRolled: the price', () => {
  const spot = (
    equity: number,
    wager: number,
    counters: { hit: number; opp: number } | null = null
  ) =>
    pricedBluffVerdict({
      variant: 'nlh',
      street: 'flop',
      line: 'agg',
      pot: 100,
      wager,
      equity,
      opponents: [{ counters }],
    });

  it('air with no fold edge checks; the equilibrium fold of a pot bet is 1/2', () => {
    expect(pricedBluffFoldShare('nlh', 'flop', 'agg', 100, 100, null)).toBeCloseTo(0.5, 9);
    const v = spot(0.05, 66);
    expect(v.bet).toBe(false);
    expect(v.evBet).toBeLessThan(v.evCheck);
  });

  it('a strong draw bets: its equity when called pays for the bet', () => {
    const v = spot(0.45, 66);
    expect(v.bet).toBe(true);
    expect(v.evBet).toBeGreaterThan(v.evCheck);
  });

  it('a player who folds often makes air a bet; a player who never folds makes it a check', () => {
    expect(spot(0.05, 66, { hit: 90, opp: 100 }).bet).toBe(true);
    expect(spot(0.05, 66, { hit: 0, opp: 100 }).bet).toBe(false);
  });

  it('multiway: every opponent must fold (the shares multiply)', () => {
    const one = pricedBluffFoldShare('nlh', 'turn', 'agg', 100, 50, null);
    const two = pricedBluffVerdict({
      variant: 'nlh',
      street: 'turn',
      line: 'agg',
      pot: 100,
      wager: 50,
      equity: 0.2,
      opponents: [{ counters: null }, { counters: null }],
    });
    expect(two.fold).toBeCloseTo(one * one, 9);
  });

  it('a tie checks, and nothing to price is a check', () => {
    expect(spot(0.3, 0).bet).toBe(false);
    expect(
      pricedBluffVerdict({
        variant: 'nlh',
        street: 'river',
        line: 'chk',
        pot: 100,
        wager: 50,
        equity: 0.1,
        opponents: [],
      }).bet
    ).toBe(false);
  });

  it('PLO turn and river read the per-player people table; the price stays a probability', () => {
    for (const street of ['turn', 'river'] as const)
      for (const w of [20, 50, 75, 100]) {
        const f = pricedBluffFoldShare('plo5', street, 'agg', 100, w, null);
        expect(f).toBeGreaterThan(0);
        expect(f).toBeLessThanOrEqual(0.95);
      }
  });

  it('the line is read from the street before', () => {
    const h = [
      { seat: 1, stage: 'preflop', action: 'raise' },
      { seat: 2, stage: 'preflop', action: 'call' },
      { seat: 2, stage: 'flop', action: 'bet' },
    ];
    expect(pricedBluffLineOf(h, 'flop', 1)).toBe('agg');
    expect(pricedBluffLineOf(h, 'turn', 1)).toBe('vsAgg');
    expect(pricedBluffLineOf(h, 'river', 1)).toBe('chk');
  });
});

function checkedTo(
  variant: 'nlh' | 'plo4',
  hole: string,
  board: string,
  stage: 'flop' | 'turn' | 'river',
  key: string
): { player: SeatPlayer; gs: HorseGameStateV2 } {
  const hero = {
    seat: 1,
    user_id: `nc-law-${key}`,
    username: 'Hero',
    stack: 300,
    bet: 0,
    totalInvested: 6,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    cards: cards(hole),
  } as SeatPlayer;
  const villain = {
    seat: 2,
    user_id: `nc-law-v-${key}`,
    username: 'V',
    stack: 300,
    bet: 0,
    totalInvested: 6,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    cards: [],
  } as SeatPlayer;
  return {
    player: hero,
    gs: {
      stage,
      pot: 13,
      currentBet: 0,
      toCall: 0,
      minRaise: 2,
      bigBlind: 2,
      smallBlind: 1,
      minRaiseTo: 2,
      maxRaiseTo: variant === 'nlh' ? 300 : 13,
      dealerSeat: 1,
      communityCards: cards(board),
      players: [hero, villain],
      actionHistory: [
        {
          stage: 'preflop',
          seat: 1,
          userId: hero.user_id,
          action: 'raise',
          amount: 6,
          timestamp: 1000,
        },
        {
          stage: 'preflop',
          seat: 2,
          userId: villain.user_id,
          action: 'call',
          amount: 6,
          timestamp: 2000,
        },
        { stage, seat: 2, userId: villain.user_id, action: 'check', amount: 0, timestamp: 3000 },
      ],
      gameVariant: variant,
      bettingStructure: variant === 'nlh' ? 'no_limit' : 'pot_limit',
      stateSchemaVersion: 1,
      legalActions: ['check', 'bet'],
      publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    } as HorseGameStateV2,
  };
}

describe('LAW horseBluffIsPricedNeverRolled: no seed decides a priced node', () => {
  const spots = [
    checkedTo('nlh', 'Ah5h', 'Kh8h2c', 'flop', 'nlh-fd'),
    checkedTo('nlh', 'QdJd', 'Tc9s3h', 'flop', 'nlh-oesd'),
    checkedTo('nlh', 'Ac4c', 'Kh8h2c7d', 'turn', 'nlh-turn'),
    checkedTo('nlh', 'Ah5h', 'Kh8h2c7d3s', 'river', 'nlh-river'),
    checkedTo('plo4', 'As9s8h7c', 'Ts6s2dKc', 'turn', 'plo4-turn'),
    checkedTo('plo4', 'QhJh9c8c', 'Th7h2s', 'flop', 'plo4-flop'),
  ];
  const run = (on: boolean, seed: number, s: (typeof spots)[number]) => {
    enableBrainTelemetry();
    seedFastRandom(seed);
    const r = withDecisionFireScope(() =>
      HorseLogic.decide(s.player, s.gs, 'grinder', MODS, {
        mind: false,
        telemetry: true,
        decisionTimeMs: FIXED_TIME_MS,
        horseBluffIsPricedNeverRolled: on,
      })
    );
    const fired = [...r.fired].filter((f) => f.startsWith('horse_bluff_priced_never_rolled_'));
    return { action: `${r.value.action}:${r.value.amount ?? 0}`, fired };
  };

  it('on: every covered spot gives one action over 12 seeds, and the price is seen', () => {
    let covered = 0;
    for (const s of spots) {
      const seen = new Set<string>();
      let priced = false;
      for (let k = 1; k <= 12; k++) {
        const r = run(true, 7919 * k, s);
        seen.add(r.action);
        if (r.fired.some((f) => f.endsWith('_bet') || f.endsWith('_check'))) priced = true;
      }
      if (priced) {
        covered++;
        expect(seen.size, `${s.player.user_id} ${[...seen].join(' | ')}`).toBe(1);
      }
    }
    expect(covered).toBeGreaterThan(0);
  });

  it('off: the option never fires', () => {
    for (const s of spots)
      for (let k = 1; k <= 4; k++) expect(run(false, 104729 * k, s).fired).toEqual([]);
  });
});
