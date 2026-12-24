/**
 * THE PAIR BAR OF A REPLAY (2026-12-24): reads a replay written with per-seed rows (ReplayPerSeed.perSeedRows; the
 * committed harness writes them with --notes) and holds the one-owner pair on every seed (testing/optionPairPerSeed
 * pairBar). A grade job calls this instead of joining arms by hand: it has no way to read a note without its seed.
 *
 * A replay line: { hand, seat, street, k, arms: { <arm>: { perSeed: [{ seed, action, amount, notes: { <getter>: <note> } }] } } }.
 */
import {
  pairBar,
  type PairAnswer,
  type PairBar,
  type PairDecision,
} from '../testing/optionPairPerSeed.js';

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
