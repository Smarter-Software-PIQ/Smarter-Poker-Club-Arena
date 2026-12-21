/**
 * The field draws of the joint multiway Omaha samplers: every other player's holding comes from his own seeded stream.
 *
 * THE DEFECT THIS FIXES (docs/horse-root-causes.d/omaha-multiway-field-draws-share-one-walk.md). The five joint
 * multiway samplers of facing-bet pricing (HorseOmahaFlopFacingBetEv.omahaFlopEvCounts,
 * HorseOmahaFacingBetEvShownField.omahaShownJoint, the PLO6 river joint of HorsePlo6FacingBetPricedV2,
 * HorsePlo6MultiwayTurnField.plo6MultiwayTurnJoint and HorsePlo6RiverDefence.plo6MultiwayRiverVerdict) drew the
 * bettor's holding and every other player's holding (a caller, an earlier all-in, a player still to act) with additive
 * walks that all used the same golden-ratio step. Walks with one step differ by a constant, so inside one decision
 * the position a field player was drawn at in his range was a fixed function of where the bettor was drawn in his
 * (turn and river 2x + c, flop the lattice 3x - 2y = c), and two field players always sat a fixed distance apart.
 * The field a Horse imagined against a bet depended on the bettor draw it happened to pair with.
 *
 * THE FIX (plain, no option: the defect was dormant on the live switch rows, 0 of 37,758 multiway Omaha decisions
 * drew a field, PLO lead-23 walk23, 2026-12-18). Each field player draws from his own stream (mulberry32), seeded from
 * the decision's sample seed (a function of the cards alone, and the flop sample's salt) and a tag naming his role and
 * slot ("in:k" for the k-th player already in, "behind:k" for the k-th player still to act). The streams advance once
 * per showdown set (slot), whether or not the bettor's draw for that set found a holding, so the field drawn at a set
 * is a function of the seed, the player's slot and the set index alone: identical whatever the bettor's walk consumed
 * and whatever an earlier field player's draw did. The bettor's own walks (value region, other holdings) are
 * unchanged, so a heads-up count (no field) is the same number before and after. Deterministic per decision: the same
 * node with the same seed draws the same field on every run.
 *
 * No hidden card is read, nothing is keyed to who a player is (person or Horse), and nothing here is a threshold.
 * Law: HorseOmahaFieldDrawsAreIndependent.law.test.ts.
 */

/** The samplers that draw a multiway field. */
export type OmahaFieldDrawSource =
  | 'flop'
  | 'shown'
  | 'plo6V2River'
  | 'plo6Turn'
  | 'plo6River'
  | 'plo6ShownRiver';

/** The tag of the f-th player of the field: the first `inCount` are already in, the rest are still to act. */
export function omahaFieldDrawTag(f: number, inCount: number): string {
  return f < inCount ? `in:${f}` : `behind:${f - inCount}`;
}

/** A sub-seed from the decision's sample seed and a role tag (FNV-1a over the tag, murmur3 finalizer). */
export function omahaFieldDrawSubSeed(seed: number, tag: string): number {
  let h = (0x811c9dc5 ^ (seed >>> 0)) >>> 0;
  const t = `field-draw|${tag}`;
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193);
  h ^= seed >>> 16;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0 || 1;
}

/** mulberry32 on a sub-seed: numbers in [0, 1). */
export function omahaFieldDrawStream(subSeed: number): () => number {
  let a = subSeed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Test seam (measurement only; no rule sets it): when set, every sampler reports each showdown set (slot) it draws a
 * field for: the decision's sample seed and the number of field players already in, the slot index, the bettor's walk
 * position for that set (0..1 in his region), whether the set is from his value region, and each field player's draw
 * position (0..1 in his range).
 */
export type OmahaFieldDrawTrace = (
  source: OmahaFieldDrawSource,
  seed: number,
  inCount: number,
  slot: number,
  bettorUnit: number,
  bettorIsValue: boolean,
  fieldUnits: readonly number[]
) => void;
let trace: OmahaFieldDrawTrace | null = null;
export function omahaFieldDrawTraceSet(t: OmahaFieldDrawTrace | null): void {
  trace = t;
}

/** One decision's field draws: `unit[f]` is field player f's draw position for the current set. */
export interface OmahaFieldDraws {
  readonly size: number;
  readonly unit: Float64Array;
  /** Advance to the next showdown set; call once per set, before the bettor's draw is checked. */
  next(bettorUnit: number, bettorIsValue: boolean): void;
}

/** The field draws of one decision: one stream per player of the field, in field order (players already in first). */
export function omahaFieldDraws(
  source: OmahaFieldDrawSource,
  seed: number,
  fieldSize: number,
  inCount: number
): OmahaFieldDraws {
  const size = Math.max(0, Math.floor(fieldSize));
  const streams = Array.from({ length: size }, (_, f) =>
    omahaFieldDrawStream(omahaFieldDrawSubSeed(seed, omahaFieldDrawTag(f, inCount)))
  );
  const unit = new Float64Array(size);
  let slot = -1;
  return {
    size,
    unit,
    next(bettorUnit: number, bettorIsValue: boolean): void {
      if (size === 0) return;
      slot++;
      for (let f = 0; f < size; f++) unit[f] = streams[f]();
      if (trace) trace(source, seed, inCount, slot, bettorUnit, bettorIsValue, Array.from(unit));
    },
  };
}
