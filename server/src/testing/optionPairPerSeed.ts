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

/** One decision of a pair: its id and one row per seed. */
export interface PairDecision {
  readonly id: string;
  /** null: the replay holds no row per seed for this decision in one of the three arms */
  readonly rows: readonly PairSeedRow[] | null;
}

export interface PairBar {
  readonly decisions: number;
  readonly seedRuns: number;
  /** seeds on which the first option priced the decision */
  readonly firstPricedSeeds: number;
  /** decisions the first option priced on at least one seed */
  readonly firstPricedDecisions: number;
  /** decisions whose owner is not the same on every seed (a drawn decision): the ones a summed reading gets wrong */
  readonly ownerDiffersBySeed: number;
  readonly brokenSeeds: readonly { readonly id: string; readonly row: PairSeedRow }[];
  /** decisions with no row per seed, or whose rows do not cover exactly the seeds of the run */
  readonly withoutRowPerSeed: readonly string[];
  readonly pass: boolean;
  /** the bar as one line of a grade's output */
  readonly line: string;
}

/**
 * THE PAIR BAR: "where the first option prices a decision, both on is the first alone; elsewhere both on is the other
 * alone", held on every seed of every decision. It passes only when no seed is broken, the first option priced at least
 * one seed (a pair that never met is not a pair that held), and every decision carries one row for each seed of the
 * run: a decision that cannot be read per seed fails the bar, it is never read from a tally instead.
 */
export function pairBar(decisions: readonly PairDecision[], seeds: readonly number[]): PairBar {
  const want = [...seeds].sort((a, b) => a - b).join(',');
  const brokenSeeds: { id: string; row: PairSeedRow }[] = [];
  const withoutRowPerSeed: string[] = [];
  let seedRuns = 0;
  let firstPricedSeeds = 0;
  let firstPricedDecisions = 0;
  let ownerDiffersBySeed = 0;
  for (const d of decisions) {
    const have = d.rows
      ? d.rows
          .map((r) => r.seed)
          .sort((a, b) => a - b)
          .join(',')
      : null;
    if (!d.rows || have !== want || seeds.length === 0) {
      withoutRowPerSeed.push(d.id);
      continue;
    }
    seedRuns += d.rows.length;
    const priced = d.rows.filter((r) => r.firstPrices).length;
    firstPricedSeeds += priced;
    if (priced > 0) firstPricedDecisions++;
    if (priced > 0 && priced < d.rows.length) ownerDiffersBySeed++;
    for (const row of pairViolationsPerSeed(d.rows)) brokenSeeds.push({ id: d.id, row });
  }
  const pass =
    decisions.length > 0 &&
    brokenSeeds.length === 0 &&
    withoutRowPerSeed.length === 0 &&
    firstPricedSeeds > 0;
  return {
    decisions: decisions.length,
    seedRuns,
    firstPricedSeeds,
    firstPricedDecisions,
    ownerDiffersBySeed,
    brokenSeeds,
    withoutRowPerSeed,
    pass,
    line:
      `THE PAIR, one seed at a time: ${pass ? 'PASS' : 'FAIL'} broken seeds ${brokenSeeds.length} of ${seedRuns}` +
      ` (${decisions.length} decisions; without a row per seed ${withoutRowPerSeed.length});` +
      ` the first option priced ${firstPricedSeeds} seeds on ${firstPricedDecisions} decisions;` +
      ` owner differs by seed on ${ownerDiffersBySeed}`,
  };
}
