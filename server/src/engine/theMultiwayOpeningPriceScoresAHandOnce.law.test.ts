/**
 * LAW: THE MULTIWAY OPENING PRICE SCORES EACH HAND OF THE FIELD ONCE A RIVER CARD, WHOEVER HOLDS IT (2026-12-31).
 *
 * WHY. holdemMultiwayOpeningValueBetIsPriced (staged, default OFF) read "tail 2.01 > 2" and "tail 2.02 > 2" in the
 * staged options' cost law and refused two engine qualifications on main in one day (runs 52887749123 and 52939309408).
 * Every opponent's range is read on the same board, so the same two cards sit in several ranges, and the price compared
 * each of them with the Horse's hand again for every opponent. The bar was right; the work was not needed.
 *
 * WHAT THIS PINS.
 *  1. The scorer is asked for the Horse's hand and each distinct combination once per scenario, however many opponents
 *     hold it. A count, not a time: it cannot fail by chance.
 *  2. The answers did not move: a digest of every figure, taken from the code before the change, over fields of two to
 *     six different ranges on the turn and the river.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

const scored = vi.hoisted(() => ({ n: 0 }));
vi.mock('./HorseEval.js', async (original) => {
  const real = await original<typeof import('./HorseEval.js')>();
  return {
    ...real,
    scoreHoldemPlus2Ids: (...a: Parameters<typeof real.scoreHoldemPlus2Ids>) => {
      scored.n++;
      return real.scoreHoldemPlus2Ids(...a);
    },
    scoreHoldemPlus3Ids: (...a: Parameters<typeof real.scoreHoldemPlus3Ids>) => {
      scored.n++;
      return real.scoreHoldemPlus3Ids(...a);
    },
  };
});

import type { Card } from '../types.js';
import {
  HOLDEM_MULTIWAY_OPENING_TURN_SCORE_BUDGET,
  holdemMultiwayOpeningPrice,
} from './HorseHoldemMultiwayOpeningIsPriced.js';
import { holdemLineRange, type HoldemPricedRange } from './HorseHoldemValueAndCallsArePriced.js';

const c = (s: string): Card => ({
  rank: s[0] as Card['rank'],
  suit: ({ c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' } as const)[
    s[1] as 'c' | 'd' | 'h' | 's'
  ],
});
const cards = (s: string) => s.split(' ').map(c);

const BANDS: ReadonlyArray<readonly [number, number] | null> = [
  null,
  [0.5, 1],
  [0.3, 0.8],
  [0.7, 1],
  [0, 0.6],
  [0.45, 0.95],
];
const SPOTS = [
  { hero: 'Ah Qh', board: 'Kh 9d 4c 2s' },
  { hero: '9s 9c', board: 'Kh 9d 4c 2s' },
  { hero: 'Td 8d', board: 'Jd 9c 3d As' },
  { hero: '7c 6c', board: '8c 5h 5d Kc 2h' },
  { hero: 'Ac As', board: 'Qd Js Th 4h 4s' },
];

const fieldOf = (board: readonly Card[], n: number) =>
  Array.from({ length: n }, (_, i) => ({
    base: holdemLineRange(
      [],
      board,
      BANDS[i]!,
      i % 2 ? [{ board: board.slice(0, 3), keep: { top: 0.5, bottom: 0.15 } }] : []
    ),
    foldRef: 0.25 + 0.07 * i,
    in: 0,
    stack: 400 + 150 * i,
  }));

const price = (hero: string, board: readonly Card[], field: ReturnType<typeof fieldOf>) =>
  holdemMultiwayOpeningPrice(
    { pot: 100, heroIn: 0, heroStack: 900, r: 0.88 },
    cards(hero),
    board,
    field,
    [33, 50, 75, 100, 900]
  );

const name = (x: Card) => `${x.rank}${x.suit}`;
const heldBy = (range: HoldemPricedRange, hero: readonly string[]) =>
  range.order
    .filter((i) => range.weight[i]! > 0)
    .map((i) => range.combos[i]!.map(name))
    .filter((pair) => !pair.some((x) => hero.includes(x)))
    .map((pair) => [...pair].sort().join());

describe('LAW: the multiway opening price scores each hand of the field once', () => {
  it('asks for a combination once per river card, however many opponents hold it', () => {
    for (const { hero, board } of SPOTS)
      for (const n of [2, 4, 6]) {
        const b = cards(board);
        const field = fieldOf(b, n);
        const mine = cards(hero).map(name);
        const distinct = new Set(field.flatMap((o) => heldBy(o.base, mine))).size;
        const held = field.reduce((s, o) => s + heldBy(o.base, mine).length, 0);
        expect(distinct).toBeLessThan(held);
        const listed = field.reduce((s, o) => s + o.base.order.length, 0);
        const scenarios =
          b.length === 5
            ? 1
            : Math.min(
                46,
                Math.max(10, Math.floor(HOLDEM_MULTIWAY_OPENING_TURN_SCORE_BUDGET / listed))
              );
        scored.n = 0;
        expect(price(hero, b, field)).not.toBeNull();
        expect(scored.n, `${hero} on ${board}, ${n} opponents`).toBeLessThanOrEqual(
          scenarios * (distinct + 1)
        );
      }
  });

  it('gives the figures it gave before the scores were shared', () => {
    const digest = createHash('sha256');
    for (const { hero, board } of SPOTS)
      for (const n of [2, 3, 4, 5, 6]) {
        const b = cards(board);
        const priced = price(hero, b, fieldOf(b, n));
        expect(priced?.bets).toHaveLength(5);
        digest.update(JSON.stringify(priced));
      }
    expect(digest.digest('hex')).toBe(
      'dec7cf9f825703d1c5ee971ea87d6fc9a156fa3af31ad1d61ce443652b15ef77'
    );
  });
});
