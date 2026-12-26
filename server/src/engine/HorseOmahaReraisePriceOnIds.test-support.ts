/**
 * The three-way price's range equity AS IT WAS before 2026-12-25 (frozen: every part of every level sampled on Card
 * objects through omahaReraisedEquity), for anOmahaReraisePriceIsUnchangedOnIds and anOmahaReraisePriceIsFast.
 * Test support only: nothing here is read by a decision.
 */
import type { Card } from '../types.js';
import { omahaPreflopPercentile } from './HorseEval.js';
import { omahaReraiserRangeWidth } from './HorseOmahaOopReraisedPot.js';
import { omahaReraisedEquity } from './HorseOmahaReraisedPot.js';
import { OMAHA_RAISE_RANGE_COMPOSITION } from './HorseOmahaReraisedRaisePriced.js';

const count = (h: readonly Card[], r: string): number => h.filter((c) => c.rank === r).length;

export function frozenMeasuredRangeEquity(
  hole: readonly Card[],
  dead: readonly Card[],
  level: number,
  rate: number,
  samplesPerPart = 600
): { equity: number; se: number; parts: number[]; shares: number[] } | null {
  const k = Math.min(4, Math.max(2, Math.round(level))) as 2 | 3 | 4;
  const c = OMAHA_RAISE_RANGE_COMPOSITION[k];
  const sA = c.aces / c.n;
  const sK = c.kings / c.n;
  const shares = [sA, sK, Math.max(0, 1 - sA - sK)];
  const lo = 1 - omahaReraiserRangeWidth(rate, k);
  const tests: ((h: readonly Card[]) => boolean)[] = [
    (h) => count(h, 'A') >= 2,
    (h) => count(h, 'K') >= 2 && count(h, 'A') < 2,
    (h) =>
      count(h, 'A') < 2 &&
      count(h, 'K') < 2 &&
      (lo <= 1e-9 || omahaPreflopPercentile([...h], false) >= lo),
  ];
  const parts = [0, 0, 0];
  let varSampling = 0;
  for (let i = 0; i < 3; i++) {
    if (shares[i]! <= 1e-9) continue;
    let n = 0;
    let s = 0;
    let s2 = 0;
    const e = omahaReraisedEquity(hole, [], dead, tests[i]!, samplesPerPart, (_o, r) => {
      n++;
      s += r;
      s2 += r * r;
    });
    if (e === null || n < 2) return null;
    parts[i] = e;
    varSampling += (shares[i]! * shares[i]! * Math.max(0, (s2 - (s * s) / n) / (n - 1))) / n;
  }
  const equity = shares[0]! * parts[0]! + shares[1]! * parts[1]! + shares[2]! * parts[2]!;
  const second =
    shares[0]! * parts[0]! ** 2 + shares[1]! * parts[1]! ** 2 + shares[2]! * parts[2]! ** 2;
  const varShares = Math.max(0, second - equity * equity) / c.n;
  return { equity, se: Math.sqrt(varSampling + varShares), parts, shares };
}

const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
const DECK: Card[] = SUITS.flatMap((suit) =>
  '23456789TJQKA'.split('').map((rank) => ({ rank, suit }) as Card)
);
/** n distinct cards of a seeded deal. */
export function seededCards(seed: number, n: number): Card[] {
  let x = (seed * 2654435761) >>> 0 || 1;
  const d = DECK.slice();
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    const j = i + ((x >>> 0) % (d.length - i));
    [d[i], d[j]] = [d[j]!, d[i]!];
  }
  return d.slice(0, n);
}
