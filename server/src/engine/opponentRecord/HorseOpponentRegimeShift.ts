/**
 * REGIME-SHIFT DRIFT CAP & PUBLIC BOARD-TEXTURE / STACK-DEPTH CONDITIONING
 * (Shared Memory Wave 2 foundation, pure deterministic library; zero I/O, zero RNG, zero identity checks).
 *
 * 1. `regimeShiftDriftCap`: computes a deterministic Bayesian change-point divergence between a player's
 *    recent session sample and his lifetime shared record, smoothly interpolating the effective lifetime
 *    drift cap from `baseCap` (default 32) down to `minCap` (default 8) only when recent-vs-lifetime
 *    divergence is statistically real. Protects tight regulars against 2-hand variance while allowing
 *    Horses to adapt within 5-8 hands to a tilting regular or tightening maniac.
 *
 * 2. `boardTextureBucketOf`: deterministic, order-invariant public board-texture classifier
 *    ('paired' | 'monotone' | 'connected' | 'dry').
 *
 * 3. `stackDepthBucketOf`: deterministic effective-stack depth classifier in big blinds
 *    ('le20' | 'd20_50' | 'd50_100' | 'gt100').
 *
 * Public information only: public action counts, public board cards, and public effective stack depth.
 * Pure: no IO, no clock, no random draw, no player identity flag, no unshown hole cards.
 */

export const REGIME_SHIFT_DEFAULT_BASE_CAP = 32;
export const REGIME_SHIFT_DEFAULT_MIN_CAP = 8;

/**
 * Prior pseudo-opportunities anchored at `lifetimeRate` when smoothing the recent sample.
 * Prevents tiny 1-2 hand samples from producing inflated z-scores under binomial variance.
 */
export const REGIME_SHIFT_RECENT_PRIOR_STRENGTH = 3;

/** Smooth sigmoid center (in variance-stabilized z units) where half the drift-cap drop occurs. */
export const REGIME_SHIFT_Z_MIDPOINT = 2.5;

/** Smooth sigmoid steepness controlling transition sharpness around `REGIME_SHIFT_Z_MIDPOINT`. */
export const REGIME_SHIFT_Z_SLOPE = 2.5;

export interface RegimeShiftInput {
  /** Public hits observed in the recent session window. */
  recentHits: number;
  /** Public opportunities observed in the recent session window. */
  recentOpps: number;
  /** Lifetime shared-record posterior rate in [0, 1]. */
  lifetimeRate: number;
  /** Lifetime shared-record effective opportunities (>= 0). */
  lifetimeOpps: number;
  /** Maximum drift cap when recent play agrees with lifetime record (default 32). */
  baseCap?: number;
  /** Minimum drift cap under strong regime shift (default 8). */
  minCap?: number;
}

export type BoardTextureBucket = 'paired' | 'monotone' | 'connected' | 'dry';
export const BOARD_TEXTURE_BUCKETS: readonly BoardTextureBucket[] = Object.freeze([
  'paired',
  'monotone',
  'connected',
  'dry',
]);

export type StackDepthBucket = 'le20' | 'd20_50' | 'd50_100' | 'gt100';
export const STACK_DEPTH_BUCKETS: readonly StackDepthBucket[] = Object.freeze([
  'le20',
  'd20_50',
  'd50_100',
  'gt100',
]);

export interface PublicBoardCardObject {
  rank: string | number;
  suit: string;
}

export type PublicBoardCard = PublicBoardCardObject | string;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clamp01 = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const nonNeg = (x: unknown): number => (fin(x) && x > 0 ? x : 0);

/** Fisher's variance-stabilizing angular transform: phi(p) = 2 * arcsin(sqrt(p)) in [0, pi]. */
const arcsinTransform = (p: number): number => 2 * Math.asin(Math.sqrt(clamp01(p)));

const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));

const SIGMOID_AT_ZERO = sigmoid(-REGIME_SHIFT_Z_SLOPE * REGIME_SHIFT_Z_MIDPOINT);

/**
 * Variance-stabilized Bayesian change-point divergence `z >= 0` between a player's recent session
 * sample and his lifetime shared record.
 *
 * Uses a Beta-shrunk recent rate anchored at `lifetimeRate` (strength `REGIME_SHIFT_RECENT_PRIOR_STRENGTH`)
 * and Fisher's arcsine transform with harmonic effective sample size `nEff = (nRecent * nLife) / (nRecent + nLife)`:
 *   z = |phi(pRecentShrunk) - phi(lifetimeRate)| * sqrt(nEff)
 *
 * Strictly continuous, symmetric in direction (tilting up or tightening down), zero when either sample
 * is empty or rates agree, and monotonically increasing in divergence, recent sample size, and lifetime
 * precision.
 */
export function regimeShiftDivergenceZ(input: RegimeShiftInput): number {
  const nRecent = nonNeg(input.recentOpps);
  const nLife = nonNeg(input.lifetimeOpps);
  if (nRecent <= 0 || nLife <= 0 || !fin(input.lifetimeRate)) return 0;

  const pLife = clamp01(input.lifetimeRate);
  const hRecent = Math.min(nRecent, nonNeg(input.recentHits));
  const m = REGIME_SHIFT_RECENT_PRIOR_STRENGTH;
  const pRecentShrunk = (hRecent + m * pLife) / (nRecent + m);

  const deltaPhi = Math.abs(arcsinTransform(pRecentShrunk) - arcsinTransform(pLife));
  if (deltaPhi === 0) return 0;

  const nEff = (nRecent * nLife) / (nRecent + nLife);
  return deltaPhi * Math.sqrt(nEff);
}

/**
 * Smoothly interpolates the effective lifetime drift cap from `baseCap` (default 32) down to `minCap`
 * (default 8) as a function of `regimeShiftDivergenceZ`.
 *
 * Guarantees:
 * - Always returns a finite number in `[minCap, baseCap]`.
 * - Exact `baseCap` when `z === 0` (no divergence or empty sample).
 * - Smoothly approaches `minCap` as genuine regime-shift evidence grows.
 * - Pure, deterministic, order-free, zero RNG, zero I/O.
 */
export function regimeShiftDriftCap(input: RegimeShiftInput): number {
  const rawBase =
    fin(input.baseCap) && input.baseCap >= 0 ? input.baseCap : REGIME_SHIFT_DEFAULT_BASE_CAP;
  const rawMin =
    fin(input.minCap) && input.minCap >= 0 ? input.minCap : REGIME_SHIFT_DEFAULT_MIN_CAP;
  const hi = Math.max(rawBase, rawMin);
  const lo = Math.min(rawBase, rawMin);
  if (hi === lo) return hi;

  const z = regimeShiftDivergenceZ(input);
  if (z <= 0) return hi;

  const s = sigmoid(REGIME_SHIFT_Z_SLOPE * (z - REGIME_SHIFT_Z_MIDPOINT));
  const weight = clamp01((s - SIGMOID_AT_ZERO) / (1 - SIGMOID_AT_ZERO));
  const cap = hi - weight * (hi - lo);
  return Math.max(lo, Math.min(hi, cap));
}

const RANK_MAP: Readonly<Record<string, number>> = Object.freeze({
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  '10': 10,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
});

const SUIT_MAP: Readonly<Record<string, string>> = Object.freeze({
  s: 's',
  spade: 's',
  spades: 's',
  '♠': 's',
  h: 'h',
  heart: 'h',
  hearts: 'h',
  '♥': 'h',
  d: 'd',
  diamond: 'd',
  diamonds: 'd',
  '♦': 'd',
  c: 'c',
  club: 'c',
  clubs: 'c',
  '♣': 'c',
});

function parseRank(raw: string | number): number | null {
  if (typeof raw === 'number') {
    if (Number.isInteger(raw) && raw >= 2 && raw <= 14) return raw;
    if (raw === 1) return 14;
    return null;
  }
  const key = raw.trim().toUpperCase();
  return RANK_MAP[key] ?? null;
}

function parseSuit(raw: string): string | null {
  const key = raw.trim().toLowerCase();
  return SUIT_MAP[key] ?? null;
}

function parsePublicCard(card: PublicBoardCard): { rank: number; suit: string } | null {
  if (typeof card === 'string') {
    const s = card.trim();
    if (s.length < 2) return null;
    const rankStr = s.slice(0, -1);
    const suitStr = s.slice(-1);
    const rank = parseRank(rankStr);
    const suit = parseSuit(suitStr);
    return rank !== null && suit !== null ? { rank, suit } : null;
  }
  if (card && typeof card === 'object') {
    const rank = parseRank(card.rank);
    const suit = typeof card.suit === 'string' ? parseSuit(card.suit) : null;
    return rank !== null && suit !== null ? { rank, suit } : null;
  }
  return null;
}

/**
 * Deterministic, order-invariant public board-texture classifier.
 *
 * Precedence:
 * 1. 'paired'    — any rank appears >= 2 times on the board.
 * 2. 'monotone'  — >= 3 cards share the same suit.
 * 3. 'connected' — >= 3 distinct ranks fit within a 5-rank straight window (wheel Ace-low included).
 * 4. 'dry'       — otherwise (including boards with fewer than 3 valid public cards).
 */
export function boardTextureBucketOf(boardCards: readonly PublicBoardCard[]): BoardTextureBucket {
  if (!Array.isArray(boardCards) || boardCards.length < 3) return 'dry';

  const rankCounts = new Map<number, number>();
  const suitCounts = new Map<string, number>();
  let validCount = 0;

  for (const raw of boardCards) {
    const parsed = parsePublicCard(raw);
    if (!parsed) continue;
    validCount += 1;
    rankCounts.set(parsed.rank, (rankCounts.get(parsed.rank) ?? 0) + 1);
    suitCounts.set(parsed.suit, (suitCounts.get(parsed.suit) ?? 0) + 1);
  }

  if (validCount < 3) return 'dry';

  for (const count of rankCounts.values()) {
    if (count >= 2) return 'paired';
  }

  for (const count of suitCounts.values()) {
    if (count >= 3) return 'monotone';
  }

  const distinctRanks = Array.from(rankCounts.keys());
  if (rankCounts.has(14)) distinctRanks.push(1); // Ace-low wheel connectivity (A-2-3-4-5)
  distinctRanks.sort((a, b) => a - b);

  for (let i = 0; i + 2 < distinctRanks.length; i++) {
    if (distinctRanks[i + 2] - distinctRanks[i] <= 4) return 'connected';
  }

  return 'dry';
}

/**
 * Deterministic effective-stack depth classifier in big blinds.
 *
 * Buckets:
 * - 'le20'    : effectiveBb <= 20
 * - 'd20_50'  : 20 < effectiveBb <= 50
 * - 'd50_100' : 50 < effectiveBb <= 100
 * - 'gt100'   : effectiveBb > 100
 */
export function stackDepthBucketOf(effectiveBb: number): StackDepthBucket {
  if (typeof effectiveBb !== 'number' || Number.isNaN(effectiveBb)) return 'd50_100';
  if (effectiveBb <= 20) return 'le20';
  if (effectiveBb <= 50) return 'd20_50';
  if (effectiveBb <= 100) return 'd50_100';
  return 'gt100';
}
