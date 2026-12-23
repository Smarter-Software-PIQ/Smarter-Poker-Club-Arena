/**
 * LAW: A SOLVER DRAW CAN BE READ BACK FROM ITS RESULT (2026-12-22, PLO lead-24 worker store24).
 *
 * A heads-up Hold'em Horse with the betting lead and nothing to call draws its check or bet from the solver's stored
 * shares (V29 flop, V30 turn and river). The draw is random, so live hands measure what a drawn bet earns over a drawn
 * check, but only while a draw can be told from a rule that decides the hand anyway: the consult leaves its receipt, a
 * drawn check stays a check, and a drawn bet has a size inside the ranges the weekly read takes for a store bet
 * (0.12 to 0.40 of the pot on any street, 0.55 to 0.82 on the flop). A change here breaks that read silently: it
 * would call a rule's bets draws, which is how a false +0.29 pots a decision was found on Dec 22.
 * Record: docs/horse-root-causes.d/the-solver-draw-was-never-measured-against-results.md
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { _clearGtoPostflop, setGtoPostflop } from './GtoPostflop.js';
import { HorseLogic } from './HorseLogic.js';
import { seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';

const card = (rank: string, suit: string) => ({ rank, suit });
const hero = {
  seat: 3,
  user_id: 'hero',
  stack: 80,
  bet: 0,
  is_folded: false,
  is_sitting_out: false,
  cards: [card('A', 'hearts'), card('9', 'spades')],
};
const act = (stage: string, seat: number, action: string, amount: number) => ({
  stage,
  seat,
  userId: seat === 3 ? 'hero' : 'bb',
  action,
  amount,
  ...(action === 'raise' || action === 'bet' ? { isFullRaise: true } : {}),
});
const flopBoard = [card('Q', 'hearts'), card('J', 'diamonds'), card('T', 'hearts')];
const flopHistory = [
  act('preflop', 3, 'raise', 5),
  act('preflop', 1, 'call', 5),
  act('flop', 1, 'check', 0),
];
const node = (street: 'flop' | 'turn') => ({
  players: [
    { ...hero, cards: [] },
    { seat: 1, user_id: 'bb', stack: 200, bet: 0, is_folded: false, cards: [] },
  ],
  communityCards: street === 'flop' ? flopBoard : [...flopBoard, card('2', 'hearts')],
  pot: street === 'flop' ? 11 : 19,
  currentBet: 0,
  minRaise: 2,
  stage: street,
  gameVariant: 'nlh',
  bigBlind: 2,
  dealerSeat: 3,
  actionHistory:
    street === 'flop'
      ? flopHistory
      : [
          ...flopHistory,
          act('flop', 3, 'bet', 4),
          act('flop', 1, 'call', 4),
          act('turn', 1, 'check', 0),
        ],
});
const store = (street: string, mix: Record<string, number>) =>
  setGtoPostflop([
    {
      street,
      game_family: 'cash',
      position: 'SB',
      depth_bucket: 40,
      texture_class: 'Btuc',
      facing: 'open',
      hand_matrix: { A9o: mix },
    },
  ]);
const decide = (street: 'flop' | 'turn', seed: number) => {
  seedFastRandom(seed);
  drainFires();
  const d = HorseLogic.decide(hero as never, node(street) as never, 'balanced', {}, {
    telemetry: true,
    flopTurnBluffBaseline: false,
  } as never);
  const drawn = drainFires().some(
    (f) => f.feature === `v${street === 'flop' ? 29 : 30}_gto_${street}_open`
  );
  return { d, drawn, share: (d.amount ?? 0) / node(street).pot };
};
const SEEDS = Array.from({ length: 24 }, (_, i) => i + 1);

describe('a solver draw can be read back from its result', () => {
  beforeEach(() => {
    enableBrainTelemetry();
    _clearGtoPostflop();
  });
  afterEach(() => _clearGtoPostflop());

  it.each(['flop', 'turn'] as const)(
    '%s: a drawn check is a check and leaves the receipt',
    (street) => {
      store(street, { check: 1 });
      for (const seed of SEEDS) {
        const r = decide(street, seed);
        expect(r.drawn).toBe(true);
        expect(r.d.action).toBe('check');
      }
    }
  );

  it.each([
    ['flop', 'bet_small', 0.12, 0.4],
    ['flop', 'bet_big', 0.55, 0.82],
    ['turn', 'bet_small', 0.12, 0.4],
  ] as const)(
    '%s %s: a drawn bet is a bet inside the size range the read takes',
    (street, bet, lo, hi) => {
      store(street, { [bet]: 1 });
      for (const seed of SEEDS) {
        const r = decide(street, seed);
        expect(r.drawn).toBe(true);
        expect(r.d.action).toBe('bet');
        // a wager lands on a whole chip here, so the edge of the range may miss by half a chip
        expect(r.share).toBeGreaterThanOrEqual(lo - 0.5 / node(street).pot);
        expect(r.share).toBeLessThanOrEqual(hi + 0.5 / node(street).pot);
      }
    }
  );

  it('a mixed cell draws both ways, near its stored share', () => {
    store('flop', { check: 0.5, bet_small: 0.5 });
    const bets = Array.from({ length: 400 }, (_, i) => decide('flop', i + 1)).filter(
      (r) => r.d.action === 'bet'
    ).length;
    expect(bets).toBeGreaterThan(150);
    expect(bets).toBeLessThan(250);
  });

  it('no stored cell, no receipt: a rule is never counted as a draw', () => {
    for (const seed of SEEDS) expect(decide('flop', seed).drawn).toBe(false);
  });
});
