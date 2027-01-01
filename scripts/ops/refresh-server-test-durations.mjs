#!/usr/bin/env node
/**
 * Refresh server/src/testing/measuredTestDurations.json from real runs.
 *
 *   node scripts/ops/refresh-server-test-durations.mjs [<run-id> ...]
 *
 * With no id it reads the newest three scheduled runs of ci.yml on main that ran
 * every shard and passed. Each id is a completed "Engine release prequalification" run, or a pull
 * request CI run that ran the server shards. For every "Qualify exact engine"
 * or "Server Engine shard" job the job log is read with `gh api` (read-only) and
 * the per-file line Vitest prints (`✓ src/x.test.ts (3 tests) 1234ms`) is
 * parsed. The table keeps the median per file, for files of one second or
 * more, and recalibrates both `preload.RELEASE_TEST_SHARD` and
 * `preload.SERVER_TEST_SHARD` from the observed solo durations (printing each
 * solo shard's observed duration and preload delta).
 *
 * WHAT THE RUNS CANNOT KNOW IS KEPT (2026-12-30). The table used to be replaced by
 * what the runs printed, so a file split since then was given back its old time and a
 * new one lost its entry, and refreshing meant repairing the result by hand. It went
 * undone: 22 files took more than twice their recorded time, one of them 848 s against
 * 349 s. A file changed since a run now keeps its entry unless a run saw it as it is.
 * scripts/ci/test-times-are-current.mjs reports the drift after every scheduled run.
 *
 * Read-only towards GitHub; writes one file in this checkout. It changes only
 * which shard a file runs in (server/src/testing/measuredShards.ts), never
 * what runs. Run it when a shard has drifted slow; the change is not a
 * release control.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ghApiText } from '../ci/lib/gh-text.mjs';
import { runJobs } from '../ci/lib/run-jobs.mjs';

export const MINIMUM_RECORDED_MS = 1000;
/** Solo files run ahead of sharded Vitest in `engine-release-prequalification.yml`. */
export const RELEASE_SOLO_SHARD_FILES = Object.freeze({
  5: 'src/maintenance/legacyCensusNativeQualification.test.ts',
  7: 'src/engine/RetainedHistoricalCheckpointQualification.test.ts',
});
/** Solo Vitest files run ahead of sharded Vitest on Shard 2 of `ci.yml` `server_shards`. */
export const SERVER_SOLO_SHARD_FILES = Object.freeze({
  2: Object.freeze([
    'src/maintenance/legacyCensusNativeQualification.test.ts',
    'src/engine/RetainedHistoricalCheckpointQualification.test.ts',
  ]),
});
/**
 * Measured non-Vitest solo wall-time on Shard 2 of `ci.yml` `server_shards`
 * (server build + server scripts tsc + 4 PG cash/lightning proofs + freeze suite + V31 controller ≈ 254s).
 */
export const SERVER_SHARD_2_NON_VITEST_SOLO_MS = 254000;
/** Empirical weight-ms per solo wall-ms on the 4-core hosted runner (includes sharded collect overhead). */
export const SOLO_WEIGHT_MULTIPLIER = 3.35;
const PRELOAD_ROUNDING_MS = 5000;
/**
 * What the shards of `server_repository_readers` in ci.yml do before their sharded run, in milliseconds of wall time:
 * shard 1 installs migrations with the database drivers (126 s, the median of four runs of 2026-12-31), shard 2 runs
 * the two native qualifications alone, about 5 s of start each on top of their own time.
 */
export const READER_DRIVERS_MS = 126000;
const READER_QUALIFICATION_START_MS = 10000;

/** `{ 'src/x.test.ts': 1234 }` from one job log. ANSI colour and timestamps are ignored. */
export function parseVitestFileDurations(log) {
  const found = {};
  const plain = String(log).replace(/\u001b\[[0-9;]*m/g, '');
  for (const line of plain.split('\n')) {
    const match = /\s[✓❯×]\s+(src\/\S+)\s+\(\d+ tests?[^)]*\)\s+(\d+)\s*ms\s*$/.exec(line);
    if (match) found[match[1]] = Number(match[2]);
  }
  return found;
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/**
 * The job ids of one run's whole shard set, from `id<TAB>conclusion<TAB>name` lines. A run that is missing a shard,
 * or whose shard did not pass, is refused: half a run would record half the files. The shard count is read from the
 * job names, so it follows the workflow.
 */
export function completeShardJobs(listing, run = '') {
  const shards = new Map();
  let count = 0;
  for (const line of String(listing).split('\n')) {
    const [id, conclusion, name = ''] = line.split('\t');
    const match = /^(?:Qualify exact engine \(|Server Engine shard )(\d+)\/(\d+)\)?$/.exec(name);
    if (!match) continue;
    count = Number(match[2]);
    if (conclusion === 'success') shards.set(Number(match[1]), id);
  }
  if (count === 0 || shards.size !== count)
    throw new Error(`run ${run}: expected ${count || 'all'} passing shards, found ${shards.size}`);
  return [...shards.values()];
}

/** The table's `files` block from several runs' per-file durations. */
export function recordedDurations(perRun, minimum = MINIMUM_RECORDED_MS) {
  const samples = new Map();
  for (const run of perRun)
    for (const [path, ms] of Object.entries(run)) {
      if (!samples.has(path)) samples.set(path, []);
      samples.get(path).push(ms);
    }
  const files = {};
  for (const path of [...samples.keys()].sort()) {
    const value = median(samples.get(path));
    if (value >= minimum) files[path] = value;
  }
  return files;
}

/** Its time is the time of every reader it starts, never its own (horseOptionSwitchSnapshotReaders.test.ts). */
export const CARRIES_ITS_READERS =
  'src/testing/theSwitchReaderStepPassesOnTheUnchangedTree.law.test.ts';

/**
 * The recorded table, with what the runs measured. `runs` is [{ times, changed }]: `changed` holds the files that are
 * not today what that run ran, so its time for them says nothing. `exists` drops a file that is gone. A file that has
 * an entry keeps one when it becomes quick: a Horse switch refuses a reader whose time nobody recorded. `readers` are
 * the files CARRIES_ITS_READERS starts.
 */
export function mergeDurations(recorded, runs, exists, readers = []) {
  const usable = runs.map(({ times, changed }) =>
    Object.fromEntries(Object.entries(times).filter(([path]) => !changed.has(path)))
  );
  const measured = recordedDurations(usable, 0);
  const seen = new Set(
    Object.keys(measured).filter(
      (path) => path in recorded || measured[path] >= MINIMUM_RECORDED_MS
    )
  );
  const files = {};
  for (const path of [...new Set([...Object.keys(recorded), ...seen])].sort()) {
    if (!exists(path)) continue;
    const ms = path !== CARRIES_ITS_READERS && seen.has(path) ? measured[path] : recorded[path];
    if (ms !== undefined) files[path] = ms;
  }
  if (readers.length && files[CARRIES_ITS_READERS] !== undefined)
    files[CARRIES_ITS_READERS] = readers.reduce((sum, path) => sum + (files[path] ?? 0), 0);
  return files;
}

/**
 * Recalibrate `preload.RELEASE_TEST_SHARD` from observed solo test durations so
 * refreshes never silently leave stale preloads behind.
 */
export function calibrateReleasePreload(
  files,
  currentPreload = {},
  multiplier = SOLO_WEIGHT_MULTIPLIER
) {
  const preload = { ...currentPreload };
  const observations = [];
  for (const [shard, soloFile] of Object.entries(RELEASE_SOLO_SHARD_FILES)) {
    const observedMs = files[soloFile];
    const previous = currentPreload[shard] ?? 0;
    if (typeof observedMs !== 'number' || !Number.isFinite(observedMs) || observedMs <= 0) {
      observations.push({ shard, soloFile, observedMs: null, previous, next: previous });
      continue;
    }
    const next = Math.max(
      PRELOAD_ROUNDING_MS,
      Math.ceil((observedMs * multiplier) / PRELOAD_ROUNDING_MS) * PRELOAD_ROUNDING_MS
    );
    preload[shard] = next;
    observations.push({ shard, soloFile, observedMs, previous, next });
  }
  return { preload, observations };
}

/**
 * Recalibrate `preload.SERVER_TEST_SHARD` from Shard 2's observed solo Vitest
 * durations plus its measured non-Vitest solo steps (build, scripts tsc, PG
 * proofs, freeze regression, V31 contracts).
 */
export function calibrateServerPreload(
  files,
  currentPreload = {},
  multiplier = SOLO_WEIGHT_MULTIPLIER,
  nonVitestSoloMs = SERVER_SHARD_2_NON_VITEST_SOLO_MS
) {
  const preload = { ...currentPreload };
  const observations = [];
  for (const [shard, soloFiles] of Object.entries(SERVER_SOLO_SHARD_FILES)) {
    const previous = currentPreload[shard] ?? 0;
    const durations = soloFiles.map((f) => files[f]);
    if (durations.some((ms) => typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0)) {
      observations.push({ shard, soloFiles, observedMs: null, previous, next: previous });
      continue;
    }
    const observedMs = durations.reduce((a, b) => a + b, 0) + nonVitestSoloMs;
    const next = Math.max(
      PRELOAD_ROUNDING_MS,
      Math.ceil((observedMs * multiplier) / PRELOAD_ROUNDING_MS) * PRELOAD_ROUNDING_MS
    );
    preload[shard] = next;
    observations.push({ shard, soloFiles, observedMs, previous, next });
  }
  return { preload, observations };
}

/** `preload.REPOSITORY_READER_SHARD`: see READER_DRIVERS_MS. Null when a qualification has no recorded time. */
export function readerPreload(files, multiplier = SOLO_WEIGHT_MULTIPLIER) {
  const qualifications = SERVER_SOLO_SHARD_FILES[2].reduce((sum, file) => sum + files[file], 0);
  if (!Number.isFinite(qualifications)) return null;
  const inTableUnit = (ms) =>
    Math.ceil((ms * multiplier) / PRELOAD_ROUNDING_MS) * PRELOAD_ROUNDING_MS;
  return {
    1: inTableUnit(READER_DRIVERS_MS),
    2: inTableUnit(qualifications + READER_QUALIFICATION_START_MS),
  };
}

async function main(argv) {
  if (argv.some((id) => !/^\d+$/.test(id))) {
    console.error('usage: refresh-server-test-durations.mjs [<run-id> ...]');
    process.exit(2);
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const repo = process.env.GITHUB_REPOSITORY ?? 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
  const run = (command, args) =>
    execFileSync(command, args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      timeout: 120000,
    });
  const gh = (path, jq) => run('gh', ['api', `repos/${repo}/${path}`, ...(jq ? ['--jq', jq] : [])]);
  const ids = argv.length
    ? argv
    : gh(
        'actions/workflows/ci.yml/runs?event=schedule&branch=main&status=success&per_page=3',
        '.workflow_runs[].id'
      )
        .split('\n')
        .filter(Boolean);
  const runs = [];
  for (const id of ids) {
    const head = gh(`actions/runs/${id}`, '.head_sha').trim();
    const times = {};
    const jobs = (await runJobs((path) => JSON.parse(gh(path)), id))
      .map((job) => [job.id, job.conclusion, job.name].join('\t'))
      .join('\n');
    for (const job of completeShardJobs(jobs, id))
      Object.assign(
        times,
        parseVitestFileDurations(ghApiText(`repos/${repo}/actions/jobs/${job}/logs`))
      );
    let changed;
    try {
      changed = run('git', ['diff', '--name-only', head, '--', 'server/src']);
    } catch {
      throw new Error(`run ${id}: commit ${head} is not here; run git fetch origin main first`);
    }
    runs.push({
      times,
      changed: new Set(changed.split('\n').map((p) => p.replace(/^server\//, ''))),
    });
  }
  const target = join(root, 'server/src/testing/measuredTestDurations.json');
  const table = JSON.parse(readFileSync(target, 'utf8'));
  const measured = recordedDurations(runs.map((r) => r.times));
  // A pull request runs only the tests it can break (scripts/ci/affected-tests.mjs): its table has holes.
  if (Object.keys(measured).length < Math.max(100, Object.keys(table.files ?? {}).length * 0.8))
    throw new Error('too few measurements, so not a run of every test; the table is unchanged');
  const { SERVER_TEST, readersOf } = await import('../ci/run-docs-readers.mjs');
  const readers = readersOf(
    root,
    ['docs/horse-option-switch-state.json'],
    run('git', ['ls-files', '--', 'server/src'])
      .split('\n')
      .filter((path) => SERVER_TEST.test(path))
  ).map((path) => path.replace(/^server\//, ''));
  const files = mergeDurations(
    table.files ?? {},
    runs,
    (path) => existsSync(join(root, 'server', path)),
    readers
  );
  table.source = `GitHub runs ${ids.join(', ')}: median milliseconds per file, files of one second or more. A file changed since those runs keeps the time recorded before them. theSwitchReaderStepPassesOnTheUnchangedTree carries the time of all the readers it starts, not its own wall time. Refresh with scripts/ops/refresh-server-test-durations.mjs.`;
  table.files = files;
  const calibrated = calibrateReleasePreload(files, table.preload?.RELEASE_TEST_SHARD ?? {});
  const calibratedServer = calibrateServerPreload(files, table.preload?.SERVER_TEST_SHARD ?? {});
  table.preload = {
    ...(table.preload ?? {}),
    RELEASE_TEST_SHARD: calibrated.preload,
    SERVER_TEST_SHARD: calibratedServer.preload,
    REPOSITORY_READER_SHARD: readerPreload(files) ?? table.preload?.REPOSITORY_READER_SHARD ?? {},
  };
  writeFileSync(target, JSON.stringify(table, null, 2) + '\n');
  console.log(`recorded ${Object.keys(files).length} files from ${ids.length} run(s)`);
  for (const obs of calibrated.observations) {
    if (obs.observedMs === null) {
      console.log(
        `preload RELEASE_TEST_SHARD[${obs.shard}]: unchanged at ${obs.previous} (${obs.soloFile} not observed)`
      );
    } else {
      console.log(
        `preload RELEASE_TEST_SHARD[${obs.shard}]: ${obs.previous} -> ${obs.next} (solo ${obs.soloFile} median ${obs.observedMs}ms * ${SOLO_WEIGHT_MULTIPLIER})`
      );
    }
  }
  for (const obs of calibratedServer.observations) {
    if (obs.observedMs === null) {
      console.log(
        `preload SERVER_TEST_SHARD[${obs.shard}]: unchanged at ${obs.previous} (solo files not observed)`
      );
    } else {
      console.log(
        `preload SERVER_TEST_SHARD[${obs.shard}]: ${obs.previous} -> ${obs.next} (solo ${obs.observedMs}ms * ${SOLO_WEIGHT_MULTIPLIER})`
      );
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  await main(process.argv.slice(2));
