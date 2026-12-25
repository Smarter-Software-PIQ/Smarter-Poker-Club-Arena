/**
 * Pure leaf helpers & data types for SpinWheel so TablePage can prepare
 * spin reveal packets without statically importing the SpinWheel UI chunk.
 */

import { SPIN_TIERS } from '../../config/spinSpec';

export interface SpinTier {
  multiplier: number;
  /** Relative weight. Only used for ordering context, never to pick a winner. */
  weight?: number;
}

export interface SpinLockedTier {
  multiplier: number;
  reason?: string;
  /** Reserve balance at which this tier becomes drawable. */
  unlocksAt?: number;
}

export interface SpinWheelData {
  /** The SERVER's result. This component never decides it. */
  multiplier: number;
  /** One buy-in, so the disc can show real money rather than a bare multiple. */
  buyIn: number;
  /** Tier ladder for this Spin type, biggest last. */
  tiers: SpinTier[];
  revealAtMs?: number;
  revealDeadlineMs?: number;
  currency?: string;
  playerNames?: string[];
  lockedMultipliers?: number[];
  lockedTiers?: SpinLockedTier[];
}

/**
 * The ladder shown on the disc, derived from the canonical spec so the disc
 * can never advertise a tier the engine cannot draw (or omit one it can).
 */
export const DEFAULT_SPIN_TIERS: SpinTier[] = SPIN_TIERS.map((t) => ({
  multiplier: t.multiplier,
  weight: t.freq,
}));

/**
 * Read `tournaments.spin_locked_tiers` into the shape SpinWheel expects.
 */
export function parseLockedTiers(raw: unknown): SpinLockedTier[] {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const out: SpinLockedTier[] = [];
  for (const entry of value) {
    const multiplier = Number((entry as any)?.multiplier);
    if (!Number.isFinite(multiplier)) continue;
    const unlocksAt = Number((entry as any)?.unlocksAt);
    out.push({
      multiplier,
      reason: (entry as any)?.reason ? String((entry as any).reason) : undefined,
      unlocksAt: Number.isFinite(unlocksAt) && unlocksAt > 0 ? unlocksAt : undefined,
    });
  }
  return out;
}
