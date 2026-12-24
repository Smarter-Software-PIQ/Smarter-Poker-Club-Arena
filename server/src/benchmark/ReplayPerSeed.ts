/**
 * AN OPTION'S OWN NOTE IS READ ONE SEED AT A TIME (2026-12-24).
 *
 * A replay decides a node on several seeds and reports the tally (`kinds`). An option's own note of a decision (the
 * engine's `...OfLastDecision()` getters: who priced it, who owned it, at what price) describes ONE decision: read
 * after a run of three seeds it is the note of the last seed only. The lane replay drivers read it that way and stored
 * it beside the three-seed tally, and a grader then joined the two: coldcall24's pair bar (B11) of 2026-12-24 counted 6
 * broken decisions of 54,461 where, seed by seed, 0 of 163,383 were broken
 * (docs/horse-root-causes.d/a-pair-was-judged-on-three-seeds-with-one-seeds-owner.md; fixed for that pair in #14224).
 *
 * So a note never leaves a replay without the seed it belongs to. `perSeedRows` runs the node one seed at a time and
 * reads the notes right after each run; a row holds that seed's action and that seed's notes, and nothing else carries
 * a note. The stream of a seed depends on the node and the seed only (engine/harnessStreamSeed.ts), so a one-seed run
 * is the same decision the seed made inside the tally (held by the law beside this file).
 */

/** What a replay run returns, as far as this module reads it (HorseComplaintReplay.ProfileReplay). */
export interface PerSeedRun {
  readonly kinds: Readonly<Partial<Record<string, number>>>;
  readonly sizesBb: readonly number[];
}

export interface PerSeedRow<N> {
  readonly seed: number;
  /** the action kind this seed chose (fold, check, call, raise, jam) */
  readonly kind: string;
  /** the size this seed chose, in big blinds, for a raise or a jam; null otherwise */
  readonly amountBb: number | null;
  /** the notes read right after this seed's own run */
  readonly notes: N;
}

/**
 * One row per seed: the node re-decided on that seed alone, and the notes of that decision. Throws when a one-seed run
 * does not hold exactly one decision, or a seed is listed twice: a row that is not one decision is never returned.
 */
export function perSeedRows<N>(
  run: (seeds: readonly number[]) => PerSeedRun,
  seeds: readonly number[],
  readNotes: () => N
): PerSeedRow<N>[] {
  if (new Set(seeds).size !== seeds.length)
    throw new Error('per-seed rows: a seed is listed twice');
  return seeds.map((seed) => {
    const r = run([seed]);
    const kinds = Object.entries(r.kinds).filter(([, n]) => (n ?? 0) > 0);
    if (kinds.length !== 1 || kinds[0]![1] !== 1)
      throw new Error(`per-seed rows: the run of seed ${seed} is not one decision`);
    const kind = kinds[0]![0];
    return {
      seed,
      kind,
      amountBb: kind === 'raise' || kind === 'jam' ? (r.sizesBb[0] ?? null) : null,
      notes: readNotes(),
    };
  });
}

/** The name of an engine getter of a decision's own note. */
export const NOTE_GETTER_NAME = /^[a-z][A-Za-z0-9]*OfLastDecision$/;

/**
 * A reader of the named notes from a module of getters (HorseLogic), for perSeedRows: { <getter>: <its note, or null> }.
 * Each note is copied (a later decision cannot change a stored row). Throws on a name that is not a note getter of the
 * module, before anything runs.
 */
export function noteReadersOf(
  module: Readonly<Record<string, unknown>>,
  names: readonly string[]
): () => Record<string, unknown> {
  if (names.length === 0) throw new Error('note readers: no getter named');
  for (const name of names) {
    if (!NOTE_GETTER_NAME.test(name) || typeof module[name] !== 'function')
      throw new Error(`note readers: "${name}" is not a ...OfLastDecision getter of the module`);
  }
  return () =>
    Object.fromEntries(
      names.map((name) => {
        const note = (module[name] as () => unknown)();
        return [name, note === null || note === undefined ? null : structuredClone(note)];
      })
    );
}
