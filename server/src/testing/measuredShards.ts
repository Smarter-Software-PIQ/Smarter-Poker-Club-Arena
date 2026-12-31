/**
 * THE SERVER SHARDS ARE BALANCED BY MEASURED TIME (2026-11-29)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Vitest splits a sharded run by sorting file paths by their SHA-1 and cutting
 * the list into equal COUNTS. Equal counts are not equal work: on main
 * 287742ac2a16 (prequalification run 46282656817) the eight shards each held
 * about 339 files, but their summed test time ran from 637 seconds to 1,825
 * seconds, and the run took as long as its slowest shard: 20 minutes, against
 * 8 for the fastest. Every minute of that is a minute a late commit does not
 * have before the cutover cutoff.
 *
 * This assigns files to shards by their measured duration instead
 * (measuredTestDurations.json, medians of recent prequalification runs):
 * longest first, each to the shard carrying the least so far. A file with no
 * measurement counts as a short one, so a new file is always placed and a
 * stale table only costs balance, never coverage.
 *
 * The assignment is a pure function of the file list and the table, both of
 * which are in the commit, so the eight jobs of one run always agree: every
 * file lands in exactly one shard
 * (tests/unit/serverShardsAreBalancedByMeasuredTime.test.ts).
 *
 * Some shards run named work alone before their sharded run (the retained
 * historical qualification, the loaded census proof, and on pull requests the
 * regression suites of shard 2). The table's `preload` gives each of those
 * shards a head start in the same unit, per workflow, keyed by the shard
 * variable that workflow already sets, so they are handed less of the sharded
 * work and finish with the rest.
 *
 * No test, assertion, timeout or shard count changes. Only which shard a file
 * runs in.
 */

/**
 * The shard variables the workflows set; the first one present names the preload row. REPOSITORY_READER_SHARD is
 * first because its job sets SERVER_TEST_SHARD as well. Until 2026-12-31 it had no row of its own: it took the row of
 * the full suite, whose shard 2 starts with nine minutes of work that this job does not do, so its shards 1 and 2
 * ended after 8 minutes and 3, 4 and 5 after 15 to 20.
 */
export const SHARD_VARIABLES = [
  'REPOSITORY_READER_SHARD',
  'RELEASE_TEST_SHARD',
  'SERVER_TEST_SHARD',
] as const;

/** The preload row for this process's workflow, or none. Every job of a workflow sets the same variable. */
export function preloadFor(
  text: string,
  env: Readonly<Record<string, string | undefined>>
): Readonly<Record<string, number>> {
  try {
    const table = (JSON.parse(text) as { preload?: Record<string, Record<string, number>> })
      .preload;
    for (const name of SHARD_VARIABLES)
      if (env[name] !== undefined && env[name] !== '') return table?.[name] ?? {};
  } catch {
    // An unreadable table has no preload; the caller has already fallen back.
  }
  return {};
}

/** Charged to every file on top of its tests: importing it is not free (about 1.2 s each, measured). */
export const PER_FILE_OVERHEAD_MS = 1200;
/** A file the table does not name. The median measured file takes 70 ms. */
export const UNMEASURED_FILE_MS = 100;

export type MeasuredDurations = Readonly<Record<string, number>>;

/**
 * Files whose recorded time is not what a shard spends on them. The switch reader step skips itself unless the change
 * touches the step, and the table carries the summed time of the 40 readers it starts, which the switch budget needs.
 * Dealt at that 39 minutes it kept one machine nearly empty in every run (2026-12-31). Which file it is may not depend
 * on the change: every shard must deal alike, so it is dealt as a short file always and costs balance when it runs.
 */
export const SKIPS_ITSELF: readonly string[] = [
  'src/testing/theSwitchReaderStepPassesOnTheUnchangedTree.law.test.ts',
];

const weight = (path: string, durations: MeasuredDurations): number => {
  if (SKIPS_ITSELF.includes(path)) return UNMEASURED_FILE_MS + PER_FILE_OVERHEAD_MS;
  return recorded(path, durations);
};

const recorded = (path: string, durations: MeasuredDurations): number => {
  const measured = Object.prototype.hasOwnProperty.call(durations, path) ? durations[path] : NaN;
  const ms =
    typeof measured === 'number' && Number.isFinite(measured) && measured >= 0
      ? measured
      : UNMEASURED_FILE_MS;
  return ms + PER_FILE_OVERHEAD_MS;
};

/**
 * Every path's shard (1-based), for `count` shards. Deterministic: the input
 * order does not matter, ties break on the path and then on the lowest shard.
 */
export function assignMeasuredShards(
  paths: readonly string[],
  count: number,
  durations: MeasuredDurations,
  preload: Readonly<Record<string, number>> = {}
): Map<string, number> {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('shard count must be positive');
  const unique = [...new Set(paths)];
  if (unique.length !== paths.length) throw new Error('a test file was listed twice');
  const ordered = unique
    .map((path) => ({ path, weight: weight(path, durations) }))
    .sort((a, b) => b.weight - a.weight || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // A shard that runs by-name work before its sharded run starts that much fuller.
  const load = new Array<number>(count).fill(0);
  for (const [shard, ms] of Object.entries(preload)) {
    const index = Number(shard);
    if (!Number.isSafeInteger(index) || index < 1 || index > count) continue;
    if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) load[index - 1] = ms;
  }
  const assigned = new Map<string, number>();
  for (const file of ordered) {
    let lightest = 0;
    for (let shard = 1; shard < count; shard++) if (load[shard] < load[lightest]) lightest = shard;
    load[lightest] += file.weight;
    assigned.set(file.path, lightest + 1);
  }
  return assigned;
}

/**
 * A FILE RUN ALONE COSTS ITS SHARD MORE THAN A FILE RUN AMONG OTHERS (2026-12-11).
 *
 * The timing laws (src/testing/timingLaws.ts) run first, one file at a time in one worker, and are left out of the
 * sharded parallel run that follows. A millisecond of that solo work is a millisecond of the shard's wall time; a
 * millisecond in the table is spread over the runner's cores (measuredTestDurations.json `unit`: a preload of N
 * seconds of solo work is about N * 3,350). So the solo files are placed first, by the same rule as any other file,
 * with the named work a shard already runs alone counted in solo time; and each shard then starts its parallel run
 * fuller by SOLO_TO_SHARED times the solo files it was handed. Both passes of all eight jobs read the same commit,
 * so they agree, and every file still runs in exactly one shard of exactly one pass.
 */
export const SOLO_TO_SHARED = 3.35;

/** Every solo file's shard (1-based). `preload` is the workflow's row, in the table's unit. */
export function assignSoloFiles(
  paths: readonly string[],
  count: number,
  durations: MeasuredDurations,
  preload: Readonly<Record<string, number>> = {}
): Map<string, number> {
  const solo: Record<string, number> = {};
  for (const [shard, ms] of Object.entries(preload))
    if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) solo[shard] = ms / SOLO_TO_SHARED;
  return assignMeasuredShards(paths, count, durations, solo);
}

/** The workflow's preload row with each shard's solo files added, in the table's unit. */
export function preloadWithSoloFiles(
  soloPaths: readonly string[],
  count: number,
  durations: MeasuredDurations,
  preload: Readonly<Record<string, number>> = {}
): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const [shard, ms] of Object.entries(preload))
    if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) out[shard] = ms;
  for (const [path, shard] of assignSoloFiles(soloPaths, count, durations, preload))
    out[String(shard)] = (out[String(shard)] ?? 0) + weight(path, durations) * SOLO_TO_SHARED;
  return out;
}

/**
 * THE LONGEST FILES START FIRST (2026-11-29, the first balanced run).
 *
 * Prequalification run 46313725868 was the first with balanced shards. Seven
 * shards finished in 555 to 931 seconds; shard 1 took 1,169. Its work was not
 * larger. One file in it runs a single 445-second test
 * (HorseV54RiverBluffPlo6Evaluation.test.ts), Vitest starts files in order of
 * file size when it has no cache, and that file was started near the end: the
 * shard waited 445 seconds for it after everything else was done.
 *
 * A shard cannot finish before its longest file does, so that file must be
 * the first to start. This orders a run's files by measured duration, longest
 * first. Unmeasured files keep a stable order after the measured ones.
 */
export function longestFirst(paths: readonly string[], durations: MeasuredDurations): string[] {
  return [...paths].sort(
    (a, b) => recorded(b, durations) - recorded(a, durations) || (a < b ? -1 : a > b ? 1 : 0)
  );
}

/** The table as read from disk, or null when it is not a usable table (the caller then keeps Vitest's own split). */
export function parseMeasuredDurations(text: string): MeasuredDurations | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const files = (parsed as { files?: unknown }).files;
  if (files === null || typeof files !== 'object' || Array.isArray(files)) return null;
  const entries = Object.entries(files as Record<string, unknown>);
  if (entries.length === 0) return null;
  for (const [path, ms] of entries)
    if (!path.startsWith('src/') || typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0)
      return null;
  return files as MeasuredDurations;
}
