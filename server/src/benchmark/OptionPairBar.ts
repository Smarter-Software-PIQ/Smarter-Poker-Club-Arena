/**
 * THE PAIR BAR OF A REPLAY (2026-12-24): reads a replay written with per-seed rows (ReplayPerSeed.perSeedRows; the
 * committed harness writes them with --notes) and holds the one-owner pair on every seed (pairBar below). A grade job calls this instead of joining arms by hand: it has no way to read a note without its seed.
 *
 * A replay line: { hand, seat, street, k, arms: { <arm>: { perSeed: [{ seed, action, amount, notes: { <getter>: <note> } }] } } }.
 */
// The reading is the one of testing/optionPairPerSeed.ts (pairViolationsPerSeed, #14224), written here again in a few
// lines, from when this module was compiled into the runtime build, which never includes src/testing. Since 2026-12-25
// tsconfig.runtime.json leaves it out too: only server/scripts/option-pair-bar.ts reads it, run from source. The law beside this file holds the two readings equal on the same rows.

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

const sameAnswer = (x: PairAnswer, y: PairAnswer) => x[0] === y[0] && x[1] === y[1];

/** The seeds on which the pair is broken: both on is not the owner's answer of that seed. */
export function brokenPairSeeds(rows: readonly PairSeedRow[]): PairSeedRow[] {
  return rows.filter((r) => !sameAnswer(r.both, r.firstPrices ? r.first : r.then));
}

/**
 * THE PAIR BAR: "where the first option prices a decision, both on is the first alone; elsewhere both on is the other
 * alone", held on every seed of every decision. It passes only when no seed is broken, the first option priced at least
 * one seed (a pair that never met is not a pair that held), and every decision carries one row for each seed of the
 * run: a decision that cannot be read per seed fails the bar, it is never read from a tally instead.
 */
export function pairBar(decisions: readonly PairDecision[], seeds: readonly number[]): PairBar {
  const want = [...seeds].sort((x, y) => x - y).join(',');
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
          .sort((x, y) => x - y)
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
    for (const row of brokenPairSeeds(d.rows)) brokenSeeds.push({ id: d.id, row });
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

export interface PairBarSpec {
  /** the arm with the first option alone (the owner where it prices), the other option alone, and both on */
  readonly first: string;
  readonly then: string;
  readonly both: string;
  /** the first option's own note: the getter name, the field of the note, and the value that means "it priced this" */
  readonly note: string;
  readonly field: string;
  readonly value: string;
}

interface SeedCell {
  seed?: unknown;
  action?: unknown;
  amount?: unknown;
  notes?: Record<string, unknown> | null;
}
type ReplayLine = {
  meta?: { seeds?: unknown };
  hand?: unknown;
  seat?: unknown;
  street?: unknown;
  k?: unknown;
  refused?: unknown;
  arms?: Record<string, { perSeed?: unknown } | undefined>;
};

const cellsOf = (arm: { perSeed?: unknown } | undefined): Map<number, SeedCell> | null => {
  if (!arm || !Array.isArray(arm.perSeed) || arm.perSeed.length === 0) return null;
  const out = new Map<number, SeedCell>();
  for (const c of arm.perSeed as SeedCell[]) {
    if (!c || typeof c.seed !== 'number' || typeof c.action !== 'string' || out.has(c.seed))
      return null;
    out.set(c.seed, c);
  }
  return out;
};
const answer = (c: SeedCell): PairAnswer => [
  c.action as string,
  typeof c.amount === 'number' ? c.amount : null,
];

/**
 * The pair bar of a replay's lines. The seeds are the run's own (the meta line); a replay with no meta seeds, or a
 * decision missing a per-seed row in any of the three arms, cannot pass. Refused nodes are not decisions.
 */
export function pairBarOfReplay(lines: readonly unknown[], spec: PairBarSpec): PairBar {
  let seeds: number[] | null = null;
  const decisions: PairDecision[] = [];
  for (const raw of lines) {
    const l = raw as ReplayLine;
    if (l?.meta) {
      const s = l.meta.seeds;
      if (Array.isArray(s) && s.length > 0 && s.every((x) => typeof x === 'number'))
        seeds = s as number[];
      continue;
    }
    if (!l || !l.arms || l.refused) continue;
    const id = `${String(l.hand)}:${String(l.seat)}:${String(l.street)}:${String(l.k)}`;
    const first = cellsOf(l.arms[spec.first]);
    const then = cellsOf(l.arms[spec.then]);
    const both = cellsOf(l.arms[spec.both]);
    if (!first || !then || !both) {
      decisions.push({ id, rows: null });
      continue;
    }
    const rows = [];
    let whole = true;
    for (const [seed, f] of first) {
      const t = then.get(seed);
      const b = both.get(seed);
      // the owner is read from the FIRST option's own arm, on this seed: its note must be there to be read
      if (!t || !b || !f.notes || !(spec.note in f.notes)) {
        whole = false;
        break;
      }
      const note = f.notes[spec.note] as Record<string, unknown> | null;
      rows.push({
        seed,
        first: answer(f),
        then: answer(t),
        both: answer(b),
        firstPrices: note !== null && String(note[spec.field]) === spec.value,
      });
    }
    decisions.push({
      id,
      rows: whole && then.size === first.size && both.size === first.size ? rows : null,
    });
  }
  return pairBar(decisions, seeds ?? []);
}
