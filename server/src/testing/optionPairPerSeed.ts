/**
 * One owner per decision, read ONE SEED AT A TIME (PLO lead-25 worker succ27, 2026-12-24).
 *
 * Two Horse options that can answer the same decision are held to "where the first prices it, both on = the first alone;
 * elsewhere both on = the other alone". Where the option-off code draws its answer (the first-caller table's call is a
 * seeded draw), which option owns the decision is settled per draw: the call drawn on one seed is priced, the fold drawn
 * on another is not. A reader that sums the answers over the seeds and takes the owner from one seed's note reports a
 * broken pair on a decision that is correct on every seed (coldcall24's grade of 2026-12-24: 6 of 54,461, all six such
 * decisions; docs/horse-root-causes.d/a-pair-was-judged-on-three-seeds-with-one-seeds-owner.md).
 */
export type PairAnswer = readonly [action: string, amount: number | null];
export interface PairSeedRow {
  readonly seed: number;
  /** the first option alone (the owner where it prices) */
  readonly first: PairAnswer;
  /** the other option alone */
  readonly then: PairAnswer;
  /** both on */
  readonly both: PairAnswer;
  /** whether the first option priced the decision ON THIS SEED (its own note of this seed's run) */
  readonly firstPrices: boolean;
}
const same = (a: PairAnswer, b: PairAnswer) => a[0] === b[0] && a[1] === b[1];

/** The seeds on which the pair is broken: both on is not the owner's answer of that seed. */
export function pairViolationsPerSeed(rows: readonly PairSeedRow[]): PairSeedRow[] {
  const seen = new Set<number>();
  for (const r of rows) {
    if (seen.has(r.seed)) throw new Error(`pair rows: seed ${r.seed} twice`);
    seen.add(r.seed);
  }
  return rows.filter((r) => !same(r.both, r.firstPrices ? r.first : r.then));
}
