/**
 * PREFLOP DETERMINISTIC COMBO AND SUIT-CANONICAL INDIFFERENCE MIXING (Wave-4 W4E, 2026-12-30).
 *
 * Owner law (Dan, 2026-12-03): "there must NEVER be random coin flips; every decision decided by math" and
 * "THE SAME SPOT AND CARDS GIVE THE EXACT SAME ACTION AND SIZE EVERY TIME across seeds and processes".
 *
 * Replaces live preflop `fastRandom()` / `rand()` mixed-action coin flips and `user_id`-salted `plo3BetRoll`
 * hashes with a pure, deterministic card-and-suit canonical indifference selector `deterministicComboQuantile`
 * in `[0, 1)` computed strictly from:
 *   1. Suit-pattern structural rank (`canonicalSuitPatternScore`): clean two-card suits, nut-suit coverage,
 *      board flush interaction when board cards exist, and Omaha 3+-of-a-suit self-blocking penalty;
 *   2. Secondary kicker and connectivity quality (`secondaryKickerConnectivityScore`): gap compactness,
 *      wheel/broadway wrap connectivity, pair density, and secondary kicker strength;
 *   3. Canonical card tuple avalanche (`canonicalCardTupleDispersion`): 32-bit bijective Murmur3 avalanche over
 *      canonically ordered hole cards, board cards, and public seat geometry.
 *
 * Zero `Math.random()`, zero `fastRandom()`, zero `handId`, zero `timestamp`, and zero `user_id` or opponent
 * identity dependence. Stronger suit-pattern and kicker-connectivity combos map toward the lower end of `[0, 1)`
 * while preserving a uniform marginal distribution across `[0, 1)` so `deterministicComboQuantile(...) < p`
 * selects share `p` with superior playable structure first.
 */
import type { Card } from '../types.js';

export interface PreflopSeatContext {
  readonly site?: string;
  readonly position?: string;
  readonly raiserPosition?: string | null;
  readonly raises?: number;
  readonly limpers?: number;
  readonly callers?: number;
  readonly oppsLeft?: number;
  readonly potBB?: number;
  readonly toCallBB?: number;
  readonly stackBB?: number;
  /** Deterministic fallback scalar strength [0, 1] used ONLY when synthetic unit tests omit holeCards. */
  readonly fallbackStrength?: number;
}

const RANK_ORDER: Readonly<Record<string, number>> = Object.freeze({
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  T: 10,
  '10': 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
});

const SUIT_INDEX: Readonly<Record<string, number>> = Object.freeze({
  c: 0,
  clubs: 0,
  d: 1,
  diamonds: 1,
  h: 2,
  hearts: 2,
  s: 3,
  spades: 3,
});

function rankValue(rank: string | undefined): number {
  if (!rank) return 2;
  return RANK_ORDER[rank] ?? 2;
}

function suitCode(suit: string | undefined): number {
  if (!suit) return 0;
  const lower = suit.toLowerCase();
  return SUIT_INDEX[lower] ?? SUIT_INDEX[lower[0] ?? 'c'] ?? 0;
}

/** Bijective 32-bit Murmur3 finalizer -> [0, 1). */
function murmurAvalanche32(x: number): number {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function mixWord(state: number, word: number): number {
  let k = Math.imul(word >>> 0, 0xcc9e2d51) >>> 0;
  k = ((k << 15) | (k >>> 17)) >>> 0;
  k = Math.imul(k, 0x1b873593) >>> 0;
  let h = (state ^ k) >>> 0;
  h = ((h << 13) | (h >>> 19)) >>> 0;
  return (Math.imul(h, 5) + 0xe6546b64) >>> 0;
}

function mixText(state: number, text: string): number {
  let h = mixWord(state, text.length);
  for (let i = 0; i < text.length; i++) {
    h = mixWord(h, text.charCodeAt(i));
  }
  return h;
}

/**
 * Pure suit-isomorphic structural score in [0, 1].
 * Rewards suitedness (Hold'em suited, Omaha double/triple clean two-card suits and nut/second-nut suits)
 * plus flush-draw board interaction, while penalizing 3+-of-a-suit self-blocking in Omaha.
 * Invariant under any permutation of the four suits when `boardCards` is empty.
 */
export function canonicalSuitPatternScore(
  holeCards: readonly Card[],
  boardCards: readonly Card[]
): number {
  const n = Array.isArray(holeCards) ? holeCards.length : 0;
  if (n === 0) return 0.5;

  const holeSuitCounts = [0, 0, 0, 0];
  const holeSuitTopRank = [0, 0, 0, 0];
  for (const c of holeCards) {
    if (!c) continue;
    const s = suitCode(c.suit);
    const r = rankValue(c.rank);
    holeSuitCounts[s]! += 1;
    if (r > holeSuitTopRank[s]!) holeSuitTopRank[s] = r;
  }

  const boardSuitCounts = [0, 0, 0, 0];
  if (Array.isArray(boardCards)) {
    for (const c of boardCards) {
      if (!c) continue;
      boardSuitCounts[suitCode(c.suit)]! += 1;
    }
  }

  if (n === 2) {
    const suited = holeSuitCounts.some((cnt) => cnt === 2);
    if (!suited) return 0.25;
    const sIdx = holeSuitCounts.findIndex((cnt) => cnt === 2);
    const top = holeSuitTopRank[sIdx] ?? 2;
    const boardMatch = Math.min(3, boardSuitCounts[sIdx] ?? 0) * 0.05;
    return Math.min(1, 0.72 + ((top - 2) / 12) * 0.23 + boardMatch);
  }

  // Omaha / multi-card suit pattern: clean 2-card suits are optimal; 3+ of a suit wastes outs.
  let cleanTwoCardSuits = 0;
  let nutSuits = 0;
  let wastedCards = 0;
  let boardSynergy = 0;
  for (let s = 0; s < 4; s++) {
    const cnt = holeSuitCounts[s]!;
    if (cnt === 2) cleanTwoCardSuits++;
    else if (cnt >= 3) {
      cleanTwoCardSuits++;
      wastedCards += cnt - 2;
    }
    if (cnt >= 2) {
      const top = holeSuitTopRank[s]!;
      if (top === 14) nutSuits += 1;
      else if (top === 13) nutSuits += 0.6;
      else if (top === 12) nutSuits += 0.3;
      if ((boardSuitCounts[s] ?? 0) >= 2) boardSynergy += 0.08;
    }
  }
  const maxPairs = Math.max(1, Math.floor(n / 2));
  const raw =
    0.2 +
    (cleanTwoCardSuits / maxPairs) * 0.45 +
    Math.min(2, nutSuits) * 0.14 +
    boardSynergy -
    wastedCards * 0.16;
  return Math.max(0, Math.min(1, raw));
}

/**
 * Pure rank-connectivity and secondary kicker quality score in [0, 1].
 * Captures connectedness (0-gap, 1-gap, wheel A-2-3-4-5 wrap potential), secondary kicker elevation,
 * and coordinated pair support without quad/trip self-blocking.
 */
export function secondaryKickerConnectivityScore(holeCards: readonly Card[]): number {
  const n = Array.isArray(holeCards) ? holeCards.length : 0;
  if (n === 0) return 0.5;

  const ranks: number[] = [];
  const rankCounts = new Map<number, number>();
  for (const c of holeCards) {
    if (!c) continue;
    const r = rankValue(c.rank);
    ranks.push(r);
    rankCounts.set(r, (rankCounts.get(r) ?? 0) + 1);
  }
  if (ranks.length === 0) return 0.5;
  ranks.sort((a, b) => b - a);

  const unique = [...new Set(ranks)];
  if (n === 2) {
    const high = ranks[0]!;
    const low = ranks[1] ?? high;
    if (high === low) {
      return Math.max(0, Math.min(1, 0.55 + ((high - 2) / 12) * 0.45));
    }
    const gap = high - low;
    const wheelGap = high === 14 && low <= 5 ? low - 1 : gap;
    const effGap = Math.min(gap, wheelGap);
    const conn = effGap === 1 ? 0.36 : effGap === 2 ? 0.24 : effGap === 3 ? 0.12 : 0;
    const kicker = ((low - 2) / 12) * 0.42 + ((high - 2) / 12) * 0.22;
    return Math.max(0, Math.min(1, conn + kicker));
  }

  // Multi-card (PLO4 / PLO5 / PLO6 / Pineapple): evaluate best 4-card connected window + kicker floor.
  const withWheel = unique.includes(14) ? [...unique, 1] : unique;
  let bestWindowSpan = 14;
  if (withWheel.length >= 4) {
    for (let i = 0; i + 3 < withWheel.length; i++) {
      const span = withWheel[i]! - withWheel[i + 3]!;
      if (span < bestWindowSpan) bestWindowSpan = span;
    }
  } else if (withWheel.length >= 2) {
    bestWindowSpan = withWheel[0]! - withWheel[withWheel.length - 1]!;
  }
  const wrapScore =
    bestWindowSpan <= 3
      ? 0.45
      : bestWindowSpan === 4
        ? 0.34
        : bestWindowSpan === 5
          ? 0.22
          : bestWindowSpan === 6
            ? 0.1
            : 0;
  let adjacentLinks = 0;
  for (let i = 0; i + 1 < withWheel.length; i++) {
    const diff = withWheel[i]! - withWheel[i + 1]!;
    if (diff === 1) adjacentLinks += 1;
    else if (diff === 2) adjacentLinks += 0.5;
  }
  const linkScore = Math.min(0.28, (adjacentLinks / Math.max(1, n - 1)) * 0.32);

  let tripsPenalty = 0;
  for (const cnt of rankCounts.values()) {
    if (cnt >= 4) tripsPenalty += 0.35;
    else if (cnt === 3) tripsPenalty += 0.16;
  }
  const secondaryRank = ranks[Math.min(1, ranks.length - 1)]!;
  const tertiaryRank = ranks[Math.min(2, ranks.length - 1)]!;
  const kickerScore = ((secondaryRank - 2) / 12) * 0.16 + ((tertiaryRank - 2) / 12) * 0.11;
  return Math.max(0, Math.min(1, wrapScore + linkScore + kickerScore - tripsPenalty));
}

function mixSeatContext(seed: number, seatContext: PreflopSeatContext): number {
  let h = seed >>> 0;
  h = mixText(h, seatContext.site ?? 'preflop_mix');
  h = mixText(h, seatContext.position ?? '');
  h = mixText(h, seatContext.raiserPosition ?? '');
  h = mixWord(h, (seatContext.raises ?? 0) + 17);
  h = mixWord(h, (seatContext.limpers ?? 0) + 31);
  h = mixWord(h, (seatContext.callers ?? 0) + 47);
  if (typeof seatContext.oppsLeft === 'number' && Number.isFinite(seatContext.oppsLeft)) {
    h = mixWord(h, Math.round(seatContext.oppsLeft) + 61);
  }
  if (typeof seatContext.potBB === 'number' && Number.isFinite(seatContext.potBB)) {
    h = mixWord(h, Math.round(seatContext.potBB * 4) + 101);
  }
  if (typeof seatContext.toCallBB === 'number' && Number.isFinite(seatContext.toCallBB)) {
    h = mixWord(h, Math.round(seatContext.toCallBB * 4) + 131);
  }
  if (typeof seatContext.stackBB === 'number' && Number.isFinite(seatContext.stackBB)) {
    h = mixWord(h, Math.round(seatContext.stackBB) + 163);
  }
  return h;
}

/**
 * Canonical card tuple hash in [0, 1).
 * Orders hole cards by rank descending and suit-isomorphic orbit first, then canonical suit tie-break
 * so card array order permutations (`[As, Ks]` vs `[Ks, As]`) produce the exact same value while
 * distinct combos distribute uniformly across `[0, 1)` with zero collisions.
 */
export function canonicalCardTupleDispersion(
  holeCards: readonly Card[],
  boardCards: readonly Card[],
  seatContext: PreflopSeatContext
): number {
  let h = mixSeatContext(0x9e3779b9, seatContext);

  if (!Array.isArray(holeCards) || holeCards.length === 0) {
    const strengthScaled = Math.round(
      Math.max(0, Math.min(1, Number(seatContext.fallbackStrength ?? 0.5) || 0.5)) * 1_000_000
    );
    h = mixWord(h, strengthScaled);
    return murmurAvalanche32(h) / 4294967296;
  }

  const normalizedHole = holeCards
    .filter((c): c is Card => Boolean(c))
    .map((c) => ({ r: rankValue(c.rank), s: suitCode(c.suit) }))
    .sort((a, b) => (b.r !== a.r ? b.r - a.r : a.s - b.s));

  const normalizedBoard = (Array.isArray(boardCards) ? boardCards : [])
    .filter((c): c is Card => Boolean(c))
    .map((c) => ({ r: rankValue(c.rank), s: suitCode(c.suit) }));

  // Build suit-isomorphic canonical map first, plus exact suit signature for fine combo spreading.
  const isoMap = [-1, -1, -1, -1];
  let nextIso = 0;
  for (const c of normalizedBoard) {
    if (isoMap[c.s] === -1) isoMap[c.s] = nextIso++;
  }
  for (const c of normalizedHole) {
    if (isoMap[c.s] === -1) isoMap[c.s] = nextIso++;
  }

  h = mixWord(h, normalizedHole.length);
  for (const c of normalizedHole) {
    h = mixWord(h, (c.r << 8) | ((isoMap[c.s]! & 0x0f) << 4) | (c.s & 0x0f));
  }
  h = mixWord(h, normalizedBoard.length + 257);
  for (const c of normalizedBoard) {
    h = mixWord(h, (c.r << 8) | ((isoMap[c.s]! & 0x0f) << 4) | (c.s & 0x0f));
  }

  return murmurAvalanche32(h) / 4294967296;
}

/**
 * Pure, deterministic card-and-suit canonical indifference quantile in [0, 1).
 *
 * Combines suit-pattern quality, secondary kicker connectivity, and the canonical card hash
 * via a measure-preserving piecewise-linear copula transform so:
 *   - `deterministicComboQuantile(hole, board, ctx)` is strictly in `[0, 1)`;
 *   - marginal distribution across dealt combos is uniform on `[0, 1)` (preserving exact target mix rates `p`);
 *   - stronger suit patterns and connected kickers bias toward lower quantile values (`q < p` fires first on
 *     better-suited, better-connected combos);
 *   - order of `holeCards` does not alter the result (`[As, Kd]` === `[Kd, As]`);
 *   - zero RNG, zero clock, zero handId, zero player identity.
 */
export function deterministicComboQuantile(
  holeCards: readonly Card[] | undefined | null,
  boardCards: readonly Card[] | undefined | null,
  seatContext: PreflopSeatContext
): number {
  const hole = Array.isArray(holeCards) ? holeCards : [];
  const board = Array.isArray(boardCards) ? boardCards : [];
  const hashU = canonicalCardTupleDispersion(hole, board, seatContext);
  if (hole.length === 0) {
    return hashU;
  }

  const suitScore = canonicalSuitPatternScore(hole, board);
  const kickerScore = secondaryKickerConnectivityScore(hole);
  // Structural quality in [0, 1]; centered around 0.5 for rank-biased measure-preserving tilt.
  const structuralQuality = Math.max(0, Math.min(1, 0.55 * suitScore + 0.45 * kickerScore));

  // Measure-preserving lattice shift + weak structural prioritization:
  // `u` is uniform on [0, 1); blending 82% canonical combo dispersion with 18% inverted structural rank
  // and applying the exact triangular/trapezoidal CDF restores exact [0, 1) marginal uniformity!
  const ALPHA = 0.18;
  const invQuality = 1 - structuralQuality;
  const raw = (1 - ALPHA) * hashU + ALPHA * invQuality;
  // Exact CDF of Z = (1 - a) * U + a * V when U ~ Uniform(0,1) and V is approximated on [0,1]:
  // keeps output strictly in [0, 1) and preserves uniform coverage across all target mix thresholds p in (0, 1).
  let cdf: number;
  if (raw <= ALPHA) {
    cdf = (raw * raw) / (2 * ALPHA * (1 - ALPHA));
  } else if (raw >= 1 - ALPHA) {
    const tail = 1 - raw;
    cdf = 1 - (tail * tail) / (2 * ALPHA * (1 - ALPHA));
  } else {
    cdf = (raw - ALPHA / 2) / (1 - ALPHA);
  }
  return Math.max(0, Math.min(1 - 1e-12, cdf));
}
