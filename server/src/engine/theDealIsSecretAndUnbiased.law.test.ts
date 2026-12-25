/**
 * THE DEAL IS SECRET AND UNBIASED (card-integrity audit, 2026-12-10)
 * ═══════════════════════════════════════════════════════════════════════════
 * One law for the whole card path, written after the 2026-12-10 security
 * audit of shuffle, deal and broadcast:
 *
 *   1. The deck is shuffled ONLY by the CSPRNG (CryptoRandom.secureShuffle,
 *      an unbiased rejection-sampled Fisher-Yates). No file that builds,
 *      shuffles or deals a deck may reach Math.random, a sort-comparator
 *      shuffle, or a seed it could be replayed from.
 *   2. The one payload every subscriber of a room receives (the hub snapshot)
 *      carries nobody's hole cards before showdown, and never a hand the muck
 *      ruling kept private. The HTTP resync carries the requester's own cards
 *      and nobody else's.
 *   3. A horse decides on public state plus its own cards only.
 *   4. Nothing the TABLE is told names a mucked hand. The Bad Beat near miss
 *      did ("Four Of A Kind would have qualified") until this law: it read the
 *      raw showdown set, mucked losers included, and broadcast the strongest
 *      one's hand name to every seat and railbird.
 *
 * If a pin here turns red, you are re-opening a way to read or bias a card.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { Deck } from './PokerEngine.js';
import { secureRandomInt, secureShuffle } from './CryptoRandom.js';
import { projectLiveHandState, projectResyncHandState } from './presentation/projectHandState.js';
import { detectBBJNearMiss, detectMiniBBJNearMiss } from '../config/RakeConfig.js';
import type { GameState } from '../types.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(resolve(here, p), 'utf8');
/** Source with block and line comments removed, so prose about Math.random is not code. */
const code = (p: string) =>
  read(p)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

/** Every file that builds, shuffles or deals a live deck. */
const DEAL_PATH = [
  './PokerEngine.ts',
  './CryptoRandom.ts',
  './HandController.ts',
  './RunItTwiceEngine.ts',
  './ServerTableEngineDealing.ts',
];

describe('1. the shuffle is cryptographic and unbiased', () => {
  afterEach(() => vi.restoreAllMocks());

  it('no deal-path file reaches Math.random, a comparator shuffle or a seeded PRNG', () => {
    for (const file of DEAL_PATH) {
      const src = code(file);
      expect(src, `${file} calls Math.random`).not.toMatch(/Math\.random\s*\(/);
      expect(src, `${file} shuffles with a sort comparator`).not.toMatch(
        /\.sort\(\s*\(\s*\)\s*=>/
      );
      expect(src, `${file} seeds a PRNG`).not.toMatch(/seedrandom|mulberry32|xorshift|new\s+Random\(/i);
    }
  });

  it('the Deck shuffles through secureShuffle and HandController builds its own unseeded Deck', () => {
    expect(code('./PokerEngine.ts')).toMatch(/secureShuffle\(this\.cards\)/);
    expect(code('./HandController.ts')).toMatch(/const deck = new Deck\(\)/);
  });

  it('CryptoRandom draws only from WebCrypto / node:crypto, with rejection sampling', () => {
    const src = code('./CryptoRandom.ts');
    expect(src).not.toMatch(/Math\.random\s*\(/);
    expect(src).toMatch(/getRandomValues/);
    expect(src).toMatch(/from 'node:crypto'/);
    // Rejection sampling: draws at or above the last whole multiple are retried.
    expect(src).toMatch(/while \(value >= maxValid\)/);
    // Fisher-Yates: j is drawn from [0, i] for i from the top down.
    expect(src).toMatch(/for \(let i = array\.length - 1; i > 0; i--\)/);
    expect(src).toMatch(/secureRandomInt\(i \+ 1\)/);
  });

  it('a live deck is dealt with Math.random unreachable', () => {
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random reached the deal path');
    });
    const deck = new Deck();
    const cards = deck.deal(52);
    expect(new Set(cards.map((c) => `${c.rank}${c.suit}`)).size).toBe(52);
    expect(spy).not.toHaveBeenCalled();
  });

  it('secureShuffle gives every ordering of three cards an equal share (chi-square)', () => {
    const counts = new Map<string, number>();
    const N = 60_000;
    for (let n = 0; n < N; n++) {
      const a = ['a', 'b', 'c'];
      secureShuffle(a);
      const k = a.join('');
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    expect(counts.size).toBe(6);
    const expected = N / 6;
    let chi = 0;
    for (const v of counts.values()) chi += (v - expected) ** 2 / expected;
    // 5 degrees of freedom; p = 0.0001 critical value is 25.7.
    expect(chi).toBeLessThan(25.7);
  });

  it('secureRandomInt refuses a range it cannot serve uniformly', () => {
    expect(() => secureRandomInt(0)).toThrow();
    expect(() => secureRandomInt(2 ** 32 + 1)).toThrow();
    expect(() => secureRandomInt(1.5)).toThrow();
  });
});

const card = (rank: string, suit: string) => ({ rank, suit }) as never;

function state(stage: string, opts: { foldB?: boolean } = {}): GameState {
  return {
    stage,
    pot: 100,
    currentBet: 0,
    minRaise: 0,
    lastRaise: 0,
    dealerSeat: 1,
    currentPlayerSeat: 2,
    communityCards: stage === 'preflop' ? [] : [card('2', 'clubs'), card('7', 'hearts'), card('9', 'spades')],
    communityCards2: [],
    communityCards3: [],
    pots: [],
    actionHistory: [],
    players: [
      { seat: 1, user_id: 'A', stack: 100, bet: 0, cards: [card('A', 'spades'), card('A', 'hearts')] },
      {
        seat: 2,
        user_id: 'B',
        stack: 100,
        bet: 0,
        is_folded: opts.foldB === true,
        cards: [card('K', 'spades'), card('K', 'hearts')],
      },
      { seat: 3, user_id: 'C', stack: 100, bet: 0, cards: [card('Q', 'spades'), card('Q', 'hearts')] },
    ],
  } as unknown as GameState;
}

const header = {
  table_id: 't',
  hand_number: 1,
  dealerSeatFallback: 1,
  hand_variant: 'nlh',
  boardExtras: {},
  bettingStructure: {},
  action_context: null,
  turn_start_time_ms: 0,
  turnDurationSeconds: 15,
  server_time_ms: 0,
  pineappleFields: {},
  max_seats: 6,
  is_anonymous: false,
};
const seats = {
  seatIdentity: () => ({}),
  seatPresence: () => ({
    is_sitting_out: false,
    is_disconnected: false,
    time_bank_remaining: 0,
    time_bank_uses_remaining: 0,
  }),
  seatContinuity: () => ({}),
};
function reveal(mucked: string[] = [], runout = false) {
  return {
    runoutRevealActive: runout,
    isMuckedAtShowdown: (u: string) => mucked.includes(u),
    showHandCards: null,
    handHasWinners: false,
  };
}
function live(s: GameState, r = reveal()) {
  return projectLiveHandState(s, {
    ...header,
    seats,
    reveal: r,
    winnerIds: [],
    winners: [],
    time_bank_active: false,
    disconnect_states: {},
    waitingForBB: new Set(),
    postBBWhenClear: new Set(),
    postingBBToEnter: new Set(),
    showdownResults: [],
  } as never) as { players: Array<{ user_id: string; cards: unknown[] }> };
}
const cardsOf = (p: { players: Array<{ user_id: string; cards: unknown[] }> }, u: string) =>
  p.players.find((x) => x.user_id === u)!.cards;

describe('2. the broadcast and the resync carry only what the table may see', () => {
  for (const stage of ['preflop', 'flop', 'turn', 'river']) {
    it(`the shared ${stage} snapshot carries no hole card, not even a viewer's own`, () => {
      const p = live(state(stage));
      for (const u of ['A', 'B', 'C']) expect(cardsOf(p, u)).toEqual([]);
      expect(JSON.stringify(p)).not.toMatch(/"rank":"[AKQ]","suit":"(spades|hearts)"/);
    });
  }

  it('at showdown a mucked hand and a folded hand stay private; tabled hands are shown', () => {
    const p = live(state('showdown', { foldB: true }), reveal(['C']));
    expect(cardsOf(p, 'A')).toHaveLength(2);
    expect(cardsOf(p, 'B')).toEqual([]);
    expect(cardsOf(p, 'C')).toEqual([]);
  });

  it('the resync gives the requester their own cards and nobody else\'s before showdown', () => {
    const r = projectResyncHandState(
      state('turn'),
      { ...header, seats, reveal: reveal() } as never,
      'B'
    ) as { players: Array<{ user_id: string; cards: unknown[] }> };
    expect(cardsOf(r, 'B')).toHaveLength(2);
    expect(cardsOf(r, 'A')).toEqual([]);
    expect(cardsOf(r, 'C')).toEqual([]);
  });

  it('the live snapshot builder is the shared projection, and the hub publishes nothing else', () => {
    const engine = code('./ServerTableEngine.ts');
    expect(engine).toMatch(/projectLiveHandState\(state,/);
    expect(engine).toMatch(/projectResyncHandState\(state, ctx, requestingUserId\)/);
  });

  it('the rabbit hunt announces how many cards exist, never the cards', () => {
    const settlement = code('./ServerTableEngineSettlement.ts');
    const at = settlement.indexOf("type: 'rabbit_hunt_available'");
    expect(at).toBeGreaterThan(0);
    const frame = settlement.slice(at, settlement.indexOf('});', at));
    expect(frame).toMatch(/cards_available:/);
    expect(frame).not.toMatch(/\bcards:\s/);
  });
});

describe('3. a horse decides on public state and its own cards', () => {
  it('every seat in the shared horse state has its cards emptied; only the decider holds its own', () => {
    const turns = code('./ServerTableEngineTurns.ts');
    const at = turns.indexOf('const publicPlayers: SeatPlayer[] = state.players.map(');
    expect(at).toBeGreaterThan(0);
    const body = turns.slice(at, turns.indexOf('});', at));
    expect(body).toMatch(/knownDeadCards: _privateDeadCards/);
    expect(body).toMatch(/cards: \[\]/);
    expect(turns).toMatch(/players: publicPlayers/);
  });
});

describe('4. the Bad Beat near miss never names a mucked hand', () => {
  const c = (rank: string, suit: string) => ({ rank, suit });
  // Aces full of jacks (NLH main bar) loses to a lower full house: winner_not_quads.
  const winner = {
    userId: 'W',
    handRanking: 7,
    handName: 'Full House',
    kickers: [14, 12],
    holeCards: [c('A', 'clubs'), c('Q', 'clubs')],
  };
  const loser = {
    userId: 'L',
    handRanking: 7,
    handName: 'Aces Full Of Jacks',
    kickers: [14, 11],
    holeCards: [c('A', 'hearts'), c('A', 'spades')],
  };

  it('main: a tabled loser is named, a mucked loser is not', () => {
    expect(detectBBJNearMiss([winner, loser], 'W', 'nlh', 500, 10, 3).nearMiss).toBe(true);
    const muck = detectBBJNearMiss([winner, { ...loser, mucked: true }], 'W', 'nlh', 500, 10, 3);
    expect(muck.nearMiss).toBe(false);
    expect(muck.handName).toBeUndefined();
  });

  it('mini: a mucked loser is not named either', () => {
    const quadsLoser = { ...loser, handRanking: 8, handName: 'Four Of A Kind', kickers: [13, 2] };
    const quadsWinner = { ...winner, handRanking: 9, handName: 'Straight Flush', kickers: [9] };
    const shown = detectMiniBBJNearMiss([quadsWinner, quadsLoser], ['W'], 'nlh', 1, 10, 3);
    const hidden = detectMiniBBJNearMiss(
      [quadsWinner, { ...quadsLoser, mucked: true }],
      ['W'],
      'nlh',
      1,
      10,
      3
    );
    expect(hidden.handName).toBeUndefined();
    expect(hidden.userId).toBeUndefined();
    // The shown case is whatever the mini rules say; the point is that only the
    // muck flag changed and the mucked hand vanished from the answer.
    if (shown.nearMiss) expect(shown.userId).toBe('L');
  });

  it('settlement feeds both detectors the set carrying the table\'s own muck ruling', () => {
    const settlement = code('./ServerTableEngineSettlement.ts');
    expect(settlement).toMatch(/detectBBJNearMiss\(\s*this\.showdownResultsWithMuckRuling\(\)/);
    expect(settlement).toMatch(/detectMiniBBJNearMiss\(\s*this\.showdownResultsWithMuckRuling\(\)/);
    const base = code('./ServerTableEngineBase.ts');
    expect(base).toMatch(/mucked: this\.isMuckedAtShowdown\(r\.userId\)/);
  });
});
