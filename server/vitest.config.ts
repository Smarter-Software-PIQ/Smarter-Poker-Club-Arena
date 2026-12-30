import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { configDefaults, defineConfig } from 'vitest/config';
import { BaseSequencer, type WorkspaceSpec } from 'vitest/node';

import {
  assignMeasuredShards,
  assignSoloFiles,
  longestFirst,
  parseMeasuredDurations,
  preloadFor,
  preloadWithSoloFiles,
} from './src/testing/measuredShards';
import { sayEvidenceNotice } from './src/testing/evidenceNotCheckedOut';
import { readersOnly, repositoryReaderFiles } from './src/testing/repositoryReaders';
import { timingLawFiles, timingLawsMode } from './src/testing/timingLaws';
import { HOOK_TIMEOUT_MS, TEST_TIMEOUT_MS } from './src/testing/waitBudget';

// This directory, from the module's own address as text (a URL object is not Node's own under every test
// environment that loads this file, and fileURLToPath refuses one that is not).
const SERVER_ROOT = dirname(fileURLToPath(import.meta.url));

sayEvidenceNotice(dirname(SERVER_ROOT));

// A TIMING LAW IS MEASURED ALONE (2026-12-11, src/testing/timingLaws.ts). SERVER_TIMING_LAWS=alone runs only the
// files that measure real time, one at a time in one worker; =apart runs everything else in parallel, as before.
// A gate runs the two one after the other, so a cost quotient is never read while other workers of the same
// shard compete for the runner. Unset, every file runs together, as before.
const timingMode = timingLawsMode(process.env);
const timingLaws = timingMode === 'together' ? [] : timingLawFiles(SERVER_ROOT);

// A CHANGE OUTSIDE server/ RUNS THE TESTS THAT READ OUTSIDE server/ (2026-12-24,
// src/testing/repositoryReaders.ts). SERVER_TEST_SCOPE=repository-readers narrows
// either half of the gate, or the whole suite, to those files. Unset changes nothing.
const inScope = readersOnly(process.env) ? repositoryReaderFiles(SERVER_ROOT) : null;

// A CHANGE RUNS THE TESTS IT CAN BREAK (2026-12-28, scripts/ci/affected-tests.mjs). SERVER_TEST_FILES names a
// file that lists them, one repository path to a line. Unset runs everything; an empty or unreadable list is
// refused, because a run of no tests is not a pass.
const chosen = process.env.SERVER_TEST_FILES
  ? readFileSync(process.env.SERVER_TEST_FILES, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((path) => path.replace(/^server\//, ''))
  : null;
if (chosen !== null && chosen.length === 0) throw new Error('SERVER_TEST_FILES names no test');
// Chosen files may leave one machine none (passWithNoTests below), so a name that is no file must stop the run.
for (const file of chosen ?? [])
  if (!existsSync(join(SERVER_ROOT, file)))
    throw new Error(`SERVER_TEST_FILES names ${file}, which is not here`);
const readers =
  chosen === null ? inScope : (inScope ?? chosen).filter((file) => chosen.includes(file));
const soloHere =
  readers === null ? timingLaws : timingLaws.filter((file) => readers.includes(file));
if (timingMode === 'alone') {
  // Vitest gives VITEST_MAX_FORKS / VITEST_MIN_FORKS precedence over this file (kept for every other mode, below).
  // One worker is the whole of this mode, so a worker budget inherited from a hook or a shell does not widen it.
  delete process.env.VITEST_MAX_FORKS;
  delete process.env.VITEST_MIN_FORKS;
}

// A sharded run places each file by its measured duration, not by a hash of
// its name, so the eight shards carry equal work (src/testing/measuredShards.ts
// has the measurement). An unreadable table keeps Vitest's own split: all eight
// jobs of a run read the same commit, so they still agree with each other.
class MeasuredShardSequencer extends BaseSequencer {
  private table(): { text: string; durations: ReturnType<typeof parseMeasuredDurations> } {
    try {
      const text = readFileSync(
        join(SERVER_ROOT, 'src/testing/measuredTestDurations.json'),
        'utf8'
      );
      return { text, durations: parseMeasuredDurations(text) };
    } catch {
      return { text: '', durations: null };
    }
  }

  private path(spec: WorkspaceSpec): string {
    return relative(this.ctx.config.root, spec.moduleId).split(sep).join('/');
  }

  async shard(files: WorkspaceSpec[]): Promise<WorkspaceSpec[]> {
    const { shard } = this.ctx.config;
    const { text, durations } = this.table();
    if (!shard || durations === null) return super.shard(files);
    const paths = files.map((spec) => this.path(spec));
    const preload = preloadFor(text, process.env);
    // The solo pass places the timing laws; the parallel pass starts each shard fuller by the ones it was handed.
    const assigned =
      timingMode === 'alone'
        ? assignSoloFiles(paths, shard.count, durations, preload)
        : timingMode === 'apart'
          ? assignMeasuredShards(
              paths,
              shard.count,
              durations,
              preloadWithSoloFiles(soloHere, shard.count, durations, preload)
            )
          : assignMeasuredShards(paths, shard.count, durations, preload);
    return files.filter((spec) => assigned.get(this.path(spec)) === shard.index);
  }

  // The longest files start first: a run cannot end before its longest file
  // does (src/testing/measuredShards.ts, longestFirst).
  async sort(files: WorkspaceSpec[]): Promise<WorkspaceSpec[]> {
    const { durations } = this.table();
    if (durations === null) return super.sort(files);
    const byPath = new Map<string, WorkspaceSpec[]>();
    for (const spec of files) {
      const path = this.path(spec);
      byPath.set(path, [...(byPath.get(path) ?? []), spec]);
    }
    return longestFirst([...byPath.keys()], durations).flatMap((path) => byPath.get(path)!);
  }
}

const requestedWorkers = process.env.VITEST_MAX_THREADS;
const requestedForks =
  requestedWorkers && /^[1-9]\d*$/.test(requestedWorkers) ? Number(requestedWorkers) : NaN;
const forkBudget = Number.isSafeInteger(requestedForks) ? requestedForks : undefined;

export default defineConfig({
  test: {
    // Vitest 2 defaults to forks; VITEST_MAX_THREADS only limits its thread
    // pools. Honor the existing explicit budget without changing unset runs.
    // Native VITEST_MAX_FORKS / VITEST_MIN_FORKS retain Vitest's precedence.
    ...(timingMode === 'alone'
      ? { fileParallelism: false, poolOptions: { forks: { maxForks: 1, minForks: 1 } } }
      : forkBudget === undefined
        ? {}
        : { poolOptions: { forks: { maxForks: forkBudget, minForks: 1 } } }),
    // A few chosen files can leave a machine, or one half of the gate, with none.
    passWithNoTests: chosen !== null,
    sequence: { sequencer: MeasuredShardSequencer },
    globals: false,
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/testing/horseRegression/**/*.test.mjs'],
    // The two halves of a gate (see timingMode above): `alone` narrows the project to the timing laws, `apart`
    // leaves exactly those out. Together they are the line above, and unset it stands as written.
    ...(timingMode === 'alone' ? { include: timingLaws } : {}),
    ...(readers === null
      ? {}
      : {
          include: timingMode === 'alone' ? soloHere : readers,
        }),
    ...(timingMode === 'apart' ? { exclude: [...configDefaults.exclude, ...timingLaws] } : {}),
    // ONE definition, imported. It used to be a literal 10_000 here, and two
    // tests independently chose 10_000 as their own wall-clock wait budget -
    // the same number as the ceiling, so the wait could never finish before
    // vitest killed it and the failure printed "Test timed out in 10000ms"
    // with no cause attached. src/testing/waitBudget.ts holds the pair apart
    // and theWaitBudgetFitsUnderTheCeiling.law.test.ts keeps them apart.
    testTimeout: TEST_TIMEOUT_MS,
    hookTimeout: HOOK_TIMEOUT_MS,
    // 68 files here read engine source through process.cwd(), which is right
    // only when vitest is started from inside `server/`. This refuses to run
    // from anywhere else and says so, instead of letting every one of them
    // fail with an ENOENT that names no cause. See the file's header.
    setupFiles: [
      './src/testing/theSuiteRunsFromTheServerDirectory.ts',
      // One process-wide scheduler, stopped after every test so that no tick
      // loop and no deadline crosses from one test into the next. See the file.
      './src/testing/theSchedulerStopsBetweenTests.ts',
      // Every horse decision runs in one fixed mood hour, so no horse
      // measurement moves with the hour CI runs in. See the file.
      './src/testing/theHorseMoodHourIsPinned.ts',
      // A test that reads client source (<repo>/src) must be on the list the
      // CI classifier reads, or a client-only pull request can break it with
      // every check green (2026-12-06, #12814). See the file.
      './src/testing/aServerTestThatReadsClientSourceIsRegistered.ts',
      // A test that reads the switch snapshot opens only what the switch tool
      // lays out for it, or every switch is refused (2026-12-28). See the file.
      './src/testing/everySnapshotReaderStaysInsideTheLayout.ts',
      // A test that reads anything outside server/ is in the set a change
      // outside server/ runs, or it fails and says so. See the file.
      './src/testing/everyRepositoryReaderIsKnown.ts',
    ],
    // The equity load governor reads the live event loop; a busy test runner
    // must not shrink the samples the precision tests depend on.
    env: {
      EQUITY_GOVERNOR: 'off',
      // Unmocked imports previously used the production URL with a placeholder
      // key, sending real rejected requests during CI. Override inherited
      // credentials too: unit tests never need the live database. Vitest sets
      // these before setup files and application imports in each worker.
      SUPABASE_URL: 'https://supabase.invalid',
      SUPABASE_SERVICE_ROLE_KEY: 'unit-test-placeholder-key',
    },
  },
});
