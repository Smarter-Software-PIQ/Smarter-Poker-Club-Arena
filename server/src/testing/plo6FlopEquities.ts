/**
 * How equity spreads over random PLO6 hands on random flops (sweepF, 2026-12-25). Read by scripts/plo6-equity-scale.ts,
 * which generates PLO6_EQUITY_SCALE, and by the law that measures that table again.
 */
import { seedFastRandom, simulateEquity, variantInfo } from '../engine/HorseEval.js';
import type { Card } from '../types.js';

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'];
const RUNOUTS = 1000;

/** Equities, sorted, of `deals` random PLO6 hands on random flops against 1..4 opponents. */
export function plo6FlopEquities(
  deals: number,
  seed: number,
  runouts = RUNOUTS
): Record<number, number[]> {
  let a = seed >>> 0;
  const random = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const vi = variantInfo('plo6');
  const spots = Array.from({ length: deals }, () => {
    const deck = RANKS.flatMap((rank) => SUITS.map((suit) => ({ rank, suit }) as Card));
    for (let i = 0; i < 9; i++) {
      const j = i + Math.floor(random() * (52 - i));
      [deck[i], deck[j]] = [deck[j]!, deck[i]!];
    }
    return [deck.slice(0, 6), deck.slice(6, 9)] as const;
  });
  const out: Record<number, number[]> = {};
  for (let n = 1; n <= 4; n++) {
    seedFastRandom(seed + n);
    out[n] = spots
      .map(([hole, board]) => simulateEquity(hole, board, n, vi, runouts, undefined, false))
      .sort((x, y) => x - y);
  }
  return out;
}
