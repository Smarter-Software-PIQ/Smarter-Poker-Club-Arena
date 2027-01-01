// scripts/ops/horse-option-switch-readers.mjs
// THE TESTS THAT READ THE SWITCH SNAPSHOT RUN AGAINST THE TARGET STATE BEFORE THE WRITE (2026-12-24).
//
// docs/horse-option-switch-state.json is the committed copy of the live switch rows, and server laws decide on it
// (productionDecideOpts). Until this file the first time those laws met a new state was AFTER the production write:
// the tool wrote the row, then opened the records PR, and only that PR's checks ran the readers. On 2026-12-24
// holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole was switched on at audit #297 and the records PR (#14218)
// then failed 18 tests in five laws (none a broken property, records27; fixed in #14227). A real violation would have
// been found the same way: live first, red second.
//
// So `preflight` and `set` of a state that makes an option count or act (shadow, on_shadow, on; never off, never a
// rollback) first run every server test that reads the snapshot against the snapshot AS IT WILL BE, and refuse with
// the failing tests named. The step reads git and runs tests; it needs no database and no network:
//   1. the tree of origin/main as this checkout knows it (the records PR is built from it) is laid out in a scratch
//      folder (the paths of horse-option-switch-readers-layout.json, and the heavy docs/ the readers name; never this
//      checkout's working files). The list is one file because the server suite holds every reader to it: a reader
//      that opens a path outside it fails on its own pull request
//      (server/src/testing/everySnapshotReaderStaysInsideTheLayout.ts). Until 2026-12-28 nothing did, and a reader of
//      supabase/migrations (#14035) made this step refuse every switch for four days;
//   2. the snapshot there is rewritten with <option> = <target>;
//   3. the readers (scripts/ci/run-docs-readers.mjs readersOf: the same selection the records PR's check uses) run
//      in RUNS runs at the same time, dealt by recorded time, under one time budget; all must be green. A TIMING LAW that fails there is measured again ALONE, one file in one
//      worker (SERVER_TIMING_LAWS=alone, server/src/testing/timingLaws.ts: the repository's own rule that a cost
//      quotient is never read beside other test files), and its second reading is the verdict. The first direct run
//      of this step, on a machine at load 43, failed two relative-cost laws beside 28 other files and nothing else.
//      Running all 24 timing laws of the selection alone first, as the push gate does, took over four minutes; so
//      only the ones that fail together are measured again. A file that is not a timing law is never run twice: its
//      failure stands. The scratch folder is removed.
// "Could not run" is never "passed" (CLAUDE.md 10.86): a missing ref, missing packages, a timeout, a report that
// cannot be read, or zero readers found all refuse (SNAPSHOT_READERS_NOT_RUN).

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVER_TEST, declaredDocs, docsLiterals, readersOf } from '../ci/run-docs-readers.mjs';
import {
  SWITCH_STATE_FILE,
  applySwitchStateChange,
  formatSwitchStateSnapshot,
} from './horse-option-switch-lib.mjs';

export { SWITCH_STATE_FILE };

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The states whose write the readers must pass first. `off` and every rollback are never held by a test. */
export const READERS_REQUIRED_STATES = Object.freeze(['shadow', 'on_shadow', 'on']);

/**
 * One budget for the whole step; a run that does not finish inside it refuses. MEASURED 2026-12-28 on the lane Mac, four
 * workers, load 22 to 25, 40 readers, nothing switched: 280 s, so the 240 s of 2026-12-24 could not hold them (30 readers
 * took 34 s then, with every core). Four workers is what one lane may use at a time; unset, Vitest takes every core but
 * one. The work grew: two readers younger than that budget are 339 of the 1,169 hosted seconds of all 40
 * (aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead 246, aPlo6DecisionReadsNoPlo45Number 93).
 */
export const SNAPSHOT_READERS_BUDGET_MS = 600_000;

/**
 * Hosted test time (server/src/testing/measuredTestDurations.json, plus 1.2 s a file) that ONE run of four workers works
 * off in one second of the budget: 1,217 hosted seconds in the 280 s above, which was one run. With it the readers' share of the
 * budget is known on every pull request without running them; past HALF of it tests/unit/horseOptionSwitchSnapshotReaders
 * is red, long before a switch is refused for time.
 */
export const HOSTED_SECONDS_PER_BUDGET_SECOND = 1217 / 280;

/** How long the step takes with four workers (the measurement above): what the switch tool plans a switch with. */
export const SNAPSHOT_READERS_EXPECTED_MS = 280_000;

const LAYOUT = JSON.parse(
  readFileSync(resolve(REPO_ROOT, 'scripts/ops/horse-option-switch-readers-layout.json'), 'utf8')
);

/** What is laid out for the readers. A path of it that the tested commit does not hold refuses: never a smaller layout. */
export const LAID_OUT = Object.freeze([...LAYOUT.laidOut]);

/** docs/ folders too large to lay out unasked (33,289 and 7,584 files on 2026-12-24); a reader that names one gets it. */
export const HEAVY_DOCS = Object.freeze([...LAYOUT.heavyDocs]);

export function readersRequired(targetState, isRollback) {
  return READERS_REQUIRED_STATES.includes(targetState) && !isRollback;
}

/** What a reader without a recorded hosted time weighs when the readers are dealt: a slow one, so it starts early. */
const UNTIMED_READER_MS = 60_000;
/** The runner's own cost of one file, as server/src/testing/measuredShards.ts counts it. */
const PER_FILE_MS = 1_200;

/**
 * The runs at the same time. Lead's ruling of 2026-12-28 for a step that passes half of its budget: one more run, all
 * of which must be green; never a lighter form of a law, never a reader left out. Two until 2027-01-01, when the
 * readers' times were measured again: 419 s of the 600 in the heavier of two, where estimates had said less than 300.
 */
export const RUNS = 3;

/**
 * Pure. The readers dealt over RUNS runs of about equal recorded time (the longest first, each to the lightest run):
 * every reader is in exactly one.
 */
export function dealtRuns(files, hostedMs = {}) {
  const weight = (f) => (hostedMs[f.slice('server/'.length)] ?? UNTIMED_READER_MS) + PER_FILE_MS;
  const runs = Array.from({ length: RUNS }, () => ({ files: [], ms: 0 }));
  for (const f of [...files].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1))) {
    const run = runs.reduce((light, one) => (one.ms < light.ms ? one : light));
    run.files.push(f);
    run.ms += weight(f);
  }
  return runs.filter((run) => run.files.length > 0);
}

/**
 * Pure. Null when the files that ran are exactly the selected ones, each once; else what is wrong, by name. Names and
 * not numbers: one reader left out and another run twice is the same number (gate3 on #14870).
 */
export function notEachOnce(selected, ran) {
  const missed = selected.filter((f) => !ran.includes(f));
  const twice = [...new Set(ran.filter((f, i) => ran.indexOf(f) !== i))];
  const unasked = ran.filter((f) => !selected.includes(f));
  if (missed.length + twice.length + unasked.length === 0) return null;
  const say = (what, list) => (list.length > 0 ? `; ${what}: ${list.join(', ')}` : '');
  return (
    `${selected.length - missed.length} of the ${selected.length} selected test files ran` +
    say('not run', missed) +
    say('run twice', twice) +
    say('not selected', unasked)
  );
}

/** Workers of each run: the caller's own VITEST_MAX_FORKS, else its share of the cores but one, so the runs do not crowd. */
export function workersPerRun(env = process.env, cores = availableParallelism()) {
  const asked = Number(env.VITEST_MAX_FORKS);
  return Number.isInteger(asked) && asked > 0 ? asked : Math.max(1, Math.floor((cores - 1) / RUNS));
}

/** The snapshot text with `option` at `targetState`, every other row as committed. Throws on a text it cannot read. */
export function targetSnapshotText(currentText, { option, targetState, nowIso }) {
  const current = JSON.parse(currentText);
  if (!current || typeof current.rows !== 'object' || current.rows === null) {
    throw new Error(`${SWITCH_STATE_FILE} has no rows`);
  }
  return formatSwitchStateSnapshot(
    applySwitchStateChange(current, {
      option,
      state: targetState,
      auditId: null,
      changedAt: nowIso,
    })
  );
}

/** The docs/ paths to lay out for these readers: all of docs/ but the heavy folders, plus what the readers name there. */
export function docsPathsFor(root, readers) {
  const named = new Set();
  for (const test of readers) {
    const source = readFileSync(resolve(root, test), 'utf8');
    for (const p of [...docsLiterals(source), ...declaredDocs(source).reads]) named.add(p);
  }
  const include = [];
  for (const heavy of HEAVY_DOCS) {
    const wanted = [...named].filter(
      (p) => p === 'docs' || p === heavy || p.startsWith(`${heavy}/`)
    );
    if (wanted.some((p) => p === 'docs' || p === heavy)) include.push(heavy);
    else include.push(...wanted);
  }
  return include;
}

/**
 * The failing tests of a vitest JSON report, by file, and the tests of its green files that did not run: skipped, todo,
 * pending, or any word but "passed". A skipped test is not a passed one (gate3 on #14870). In a red file they are left
 * out, because a failed beforeAll skips the tests behind it and the file is refused as failed anyway. Throws when the
 * report is not one.
 */
export function failuresOfReport(report, stripPrefix = '') {
  if (!report || !Array.isArray(report.testResults) || typeof report.numTotalTests !== 'number') {
    throw new Error('the test report is not a vitest JSON report');
  }
  const failed = [];
  const skipped = [];
  for (const file of report.testResults) {
    if (file.status === 'passed') {
      const name = String(file.name ?? '');
      for (const a of file.assertionResults ?? [])
        if (a.status !== 'passed')
          skipped.push(
            `${stripPrefix && name.startsWith(stripPrefix) ? name.slice(stripPrefix.length) : name}: ` +
              `${String(a.fullName ?? a.title ?? '').trim()} (${a.status})`
          );
      continue;
    }
    const tests = (file.assertionResults ?? [])
      .filter((a) => a.status === 'failed')
      .map((a) => String(a.fullName ?? a.title ?? '').trim());
    const name = String(file.name ?? '');
    failed.push({
      file: stripPrefix && name.startsWith(stripPrefix) ? name.slice(stripPrefix.length) : name,
      tests,
      // a file that fails with no failed test did not load: say what it said
      message: tests.length === 0 ? String(file.message ?? '').slice(0, 300) : '',
    });
  }
  return {
    total: report.numTotalTests,
    passed: report.numPassedTests ?? 0,
    failed,
    skipped,
    ranFiles: report.testResults.length,
    seconds: Object.fromEntries(
      report.testResults
        .map((r) => {
          const name = String(r.name ?? '');
          const file =
            stripPrefix && name.startsWith(stripPrefix) ? name.slice(stripPrefix.length) : name;
          return [file, Math.round((Number(r.endTime) - Number(r.startTime)) / 100) / 10 || 0];
        })
        .sort((a, b) => b[1] - a[1])
    ),
    files: report.testResults.map((r) => {
      const name = String(r.name ?? '');
      return stripPrefix && name.startsWith(stripPrefix) ? name.slice(stripPrefix.length) : name;
    }),
  };
}

/** Pure. The runs read as one report. */
export function mergeSummaries(summaries) {
  const sum = (key) => summaries.reduce((n, s) => n + s[key], 0);
  return {
    total: sum('total'),
    passed: sum('passed'),
    ranFiles: sum('ranFiles'),
    failed: summaries.flatMap((s) => s.failed),
    skipped: summaries.flatMap((s) => s.skipped ?? []),
    files: summaries.flatMap((s) => s.files),
    seconds: Object.fromEntries(
      summaries.flatMap((s) => Object.entries(s.seconds ?? {})).sort((a, b) => b[1] - a[1])
    ),
  };
}

/**
 * Pure. What the step's outcome means for the switch: null (nothing to refuse) or one { code, reason }.
 * Only { ran: true, total > 0, failed: [] } passes.
 */
export function evaluateSnapshotReaders(outcome, { option, targetState }) {
  if (!outcome || outcome.ran !== true) {
    return {
      code: 'SNAPSHOT_READERS_NOT_RUN',
      reason:
        `the tests that read ${SWITCH_STATE_FILE} were not run against ${option} = ${targetState}` +
        ` (${outcome?.reason ?? 'no runner'}): a switch is never written on tests that did not run`,
    };
  }
  if (!Number.isInteger(outcome.total) || outcome.total <= 0 || !Array.isArray(outcome.failed)) {
    return {
      code: 'SNAPSHOT_READERS_NOT_RUN',
      reason: `the readers of ${SWITCH_STATE_FILE} ran no test (${outcome.files?.length ?? 0} file(s) selected): not a pass`,
    };
  }
  if (outcome.failed.length === 0) return null;
  const names = outcome.failed
    .map(
      (f) =>
        `${f.file}: ` +
        (f.tests.length > 0 ? f.tests.join(' | ') : `did not load (${f.message || 'no message'})`)
    )
    .join('; ');
  const count = outcome.failed.reduce((n, f) => n + Math.max(1, f.tests.length), 0);
  return {
    code: 'SNAPSHOT_READER_FAILS_ON_TARGET_STATE',
    reason:
      `${count} test(s) in ${outcome.failed.length} file(s) that read ${SWITCH_STATE_FILE} fail with ${option} = ${targetState}` +
      ` (tree ${String(outcome.commit ?? '').slice(0, 11)}; they pass or fail there before any write): ${names}.` +
      ` Read each: a law that takes a switch state from the live file states it instead (server/src/engine/testing/knockoutHeadSwitchStates.ts);` +
      ` a broken property is a reason not to switch. Fix on main first, then run the preflight again`,
  };
}

/** What stops each run that is under way, for a tool that is itself being stopped. */
const underWay = new Set();
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/** One Node process, stopped with everything it started when its time is up: { status, signal, error, stdout, stderr }. */
function runToEnd(args, { cwd, env }, timeoutMs) {
  return new Promise((done) => {
    const out = { status: null, signal: null, error: undefined, stdout: '', stderr: '' };
    // its own process group, so that the test workers it starts are stopped with it
    const child = spawn(process.execPath, args, {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stop = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* it has ended */
      }
    };
    const timer = setTimeout(
      () => {
        out.error = Object.assign(new Error('out of time'), { code: 'ETIMEDOUT' });
        stop();
      },
      Math.max(1, timeoutMs)
    );
    process.once('exit', stop);
    underWay.add(stop);
    child.stdout.on('data', (d) => (out.stdout += d));
    child.stderr.on('data', (d) => (out.stderr += d));
    child.once('error', (e) => (out.error ??= e));
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      process.removeListener('exit', stop);
      underWay.delete(stop);
      done({ ...out, status, signal });
    });
  });
}

function git(cwd, args, opts = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  });
}

/**
 * Runs the step for real. Never throws: every way it can fail to run is { ran: false, reason }.
 *   repoRoot        the checkout whose git objects and server/node_modules are used
 *   ref             the tree to test (default origin/main as this checkout knows it; nothing is fetched)
 *   serverModules   a server/node_modules holding vitest (default <repoRoot>/server/node_modules)
 *   scratchParent   where the scratch folder is made (default $CA_PREFLIGHT_ROOT, else the system temp folder)
 */
export async function defaultRunSnapshotReaders({
  option,
  targetState,
  nowIso = new Date().toISOString(),
  repoRoot = REPO_ROOT,
  ref = 'origin/main',
  serverModules = process.env.CA_PREFLIGHT_SERVER_NODE_MODULES ||
    resolve(repoRoot, 'server', 'node_modules'),
  scratchParent = process.env.CA_PREFLIGHT_ROOT || tmpdir(),
  budgetMs = SNAPSHOT_READERS_BUDGET_MS,
  keepScratch = false,
} = {}) {
  const started = Date.now();
  const left = () => budgetMs - (Date.now() - started);
  let scratch = null;
  // the runs are process groups of their own, so Ctrl-C or a stop of the tool does not reach them: it stops them itself,
  // removes the scratch folder, and then ends as the signal asks
  const onSignal = (signal) => {
    for (const stop of underWay) stop();
    if (scratch && !keepScratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
    for (const s of SIGNALS) process.removeListener(s, onSignal);
    process.kill(process.pid, signal);
  };
  for (const s of SIGNALS) process.on(s, onSignal);
  try {
    let commit;
    try {
      commit = git(repoRoot, ['rev-parse', '--verify', `${ref}^{commit}`]).trim();
    } catch {
      return { ran: false, reason: `${ref} is not a commit in ${repoRoot}` };
    }
    if (!existsSync(resolve(serverModules, 'vitest'))) {
      return {
        ran: false,
        commit,
        reason: `${serverModules} holds no vitest: run npm ci in server/ of this checkout (or set CA_PREFLIGHT_SERVER_NODE_MODULES)`,
      };
    }
    mkdirSync(scratchParent, { recursive: true });
    // the real path: Vitest reports real paths, and the default temp folder of a Mac is a link. Unresolved, no failing
    // file was recognised as one of the readers, so a timing law was never measured again alone
    scratch = realpathSync(mkdtempSync(join(scratchParent, 'horse-switch-readers-')));
    const inCommit = (p) => {
      try {
        git(repoRoot, ['cat-file', '-e', `${commit}:${p}`]);
        return true;
      } catch {
        return false;
      }
    };
    const missing = LAID_OUT.filter((p) => !inCommit(p));
    if (missing.length > 0) {
      return {
        ran: false,
        commit,
        reason: `${missing.join(', ')} is not in ${commit.slice(0, 11)}: the readers cannot be laid out as they run on main`,
      };
    }
    const layOut = (paths, excludes = []) => {
      const present = paths.filter(inCommit);
      if (present.length === 0) return;
      // Two processes, one after the other, and no shell: a time limit stops only the process it is set on. Until
      // 2026-12-30 it stopped the shell of `git archive | tar`, and the two went on writing into the scratch folder
      // while it was being removed, so the folder stayed.
      const archive = join(scratch, 'laid-out.tar');
      const step = (command, args) => {
        const ended = spawnSync(command, args, { cwd: repoRoot, timeout: Math.max(1, left()) });
        if (ended.status !== 0) {
          throw new Error(
            `laying out ${present.slice(0, 3).join(', ')} failed: ` +
              String(ended.error?.message || ended.stderr || '').slice(0, 200)
          );
        }
      };
      const excluded = excludes.map((path) => `:(exclude)${path}`);
      step('git', ['archive', `--output=${archive}`, commit, '--', ...present, ...excluded]);
      step('tar', ['-x', '-f', archive, '-C', scratch]);
      rmSync(archive);
    };
    layOut(LAID_OUT, HEAVY_DOCS);
    const listed = git(repoRoot, ['ls-tree', '-r', '--name-only', commit, '--', 'server/src'])
      .split('\n')
      .filter((f) => SERVER_TEST.test(f));
    const files = readersOf(scratch, [SWITCH_STATE_FILE], listed);
    if (files.length === 0) {
      return {
        ran: false,
        commit,
        reason: `no server test reads ${SWITCH_STATE_FILE} at ${commit.slice(0, 11)}: the selection is broken, not empty`,
      };
    }
    layOut(docsPathsFor(scratch, files));
    return await runLaidOut();

    async function runLaidOut() {
      const stateFile = resolve(scratch, SWITCH_STATE_FILE);
      if (!existsSync(stateFile)) {
        return {
          ran: false,
          commit,
          files,
          reason: `${SWITCH_STATE_FILE} is not in ${commit.slice(0, 11)}`,
        };
      }
      writeFileSync(
        stateFile,
        targetSnapshotText(readFileSync(stateFile, 'utf8'), { option, targetState, nowIso })
      );
      // a reader may ask git which commit it runs on: the scratch folder answers with the tested commit and holds no
      // objects of its own
      git(scratch, ['init', '-q']);
      writeFileSync(
        resolve(scratch, '.git', 'objects', 'info', 'alternates'),
        `${git(repoRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim()}/objects\n`
      );
      git(scratch, ['update-ref', '--no-deref', 'HEAD', commit]);
      git(scratch, ['read-tree', commit]);
      symlinkSync(serverModules, resolve(scratch, 'server', 'node_modules'));
      const vitestBin = resolve(serverModules, 'vitest', 'vitest.mjs');
      // one Vitest process on the named files: its report, or the reason it gave none
      const runOnce = async (label, timingLaws, fileArgs) => {
        const reportFile = resolve(scratch, `snapshot-readers-${label}.json`);
        const run = await runToEnd(
          [vitestBin, 'run', ...fileArgs, '--reporter=json', `--outputFile=${reportFile}`],
          {
            cwd: resolve(scratch, 'server'),
            env: {
              ...process.env,
              CI: process.env.CI ?? '1',
              VITEST_MAX_FORKS: String(workersPerRun()),
              VITEST_MIN_FORKS: '1',
              ...(timingLaws ? { SERVER_TIMING_LAWS: timingLaws } : {}),
            },
          },
          left()
        );
        if (run.error || run.signal)
          return {
            notRun:
              run.error?.code === 'ETIMEDOUT' || run.signal
                ? `the readers did not finish inside ${Math.round(budgetMs / 1000)} s`
                : `the readers could not be started (${String(run.error?.message ?? run.signal).slice(0, 160)})`,
          };
        // a half of the gate that selects no file writes no report and says so: that half is empty, not failed
        if (/No test files found/.test(`${run.stdout}${run.stderr}`))
          return {
            summary: { total: 0, passed: 0, failed: [], skipped: [], ranFiles: 0, files: [] },
          };
        let summary;
        try {
          summary = failuresOfReport(
            JSON.parse(readFileSync(reportFile, 'utf8')),
            `${resolve(scratch)}/`
          );
        } catch (e) {
          return {
            notRun: `the readers wrote no report that can be read (${label}, exit ${run.status}; ${String(e?.message ?? e).slice(0, 120)})`,
          };
        }
        // a half that ran no file is empty whatever it exited with; every selected file is counted below
        if (summary.ranFiles === 0) return { summary };
        if (summary.failed.length === 0 && run.status !== 0)
          return {
            notRun: `the readers exited ${run.status} with no failing test in their report (${label})`,
          };
        return { summary };
      };
      const hostedMs = existsSync(resolve(scratch, 'server/src/testing/measuredTestDurations.json'))
        ? JSON.parse(
            readFileSync(resolve(scratch, 'server/src/testing/measuredTestDurations.json'), 'utf8')
          ).files
        : {};
      const runs = await Promise.all(
        dealtRuns(files, hostedMs).map((run, i) =>
          runOnce(
            `run-${i + 1}`,
            '',
            run.files.map((f) => f.slice('server/'.length))
          )
        )
      );
      // every run must have run: one that did not makes the step not run, whatever the others say
      const notRun = runs.find((run) => run.notRun);
      if (notRun)
        return {
          ran: false,
          commit,
          files,
          durationMs: Date.now() - started,
          reason: notRun.notRun,
        };
      const first = { summary: mergeSummaries(runs.map((run) => run.summary)) };
      // every selected file ran: a run that silently selected fewer is not a pass of the files it left out
      const uneven = notEachOnce(files, first.summary.files);
      if (uneven)
        return { ran: false, commit, files, durationMs: Date.now() - started, reason: uneven };
      let skipped = first.summary.skipped;
      let failed = first.summary.failed;
      const remeasuredAlone = [];
      // A timing law that failed beside the others is measured alone; only a tree that carries the rule can do it.
      if (
        failed.length > 0 &&
        existsSync(resolve(scratch, 'server', 'src', 'testing', 'timingLaws.ts'))
      ) {
        const again = await runOnce(
          'timing-alone',
          'alone',
          failed.map((f) => f.file.slice('server/'.length))
        );
        if (again.notRun)
          return {
            ran: false,
            commit,
            files,
            durationMs: Date.now() - started,
            reason: again.notRun,
          };
        // the alone half holds only the timing laws among the failed files; each is judged by this second reading
        const stillFailing = new Map(again.summary.failed.map((f) => [f.file, f]));
        const measured = new Set(again.summary.files);
        skipped = [...skipped, ...again.summary.skipped];
        failed = failed.flatMap((f) => {
          if (!measured.has(f.file)) return [f];
          if (stillFailing.has(f.file)) return [stillFailing.get(f.file)];
          remeasuredAlone.push(f.file);
          return [];
        });
      }
      const durationMs = Date.now() - started;
      // a failure is named first; with none, a test that did not run makes the step not run
      if (failed.length === 0 && skipped.length > 0)
        return {
          ran: false,
          commit,
          files,
          durationMs,
          reason: `${skipped.length} test(s) of the readers were skipped, and a skipped test is not a passed one: ${skipped.join('; ')}`,
        };
      const summary = {
        total: first.summary.total,
        passed: first.summary.total - failed.reduce((n, f) => n + Math.max(1, f.tests.length), 0),
        failed,
        remeasuredAlone,
        // seconds of test time per file, slowest first: what the step's budget is spent on
        seconds: first.summary.seconds,
      };
      return { ran: true, commit, files, durationMs, ...summary };
    }
  } catch (e) {
    return { ran: false, reason: String(e?.message ?? e).slice(0, 300) };
  } finally {
    for (const s of SIGNALS) process.removeListener(s, onSignal);
    if (scratch && !keepScratch) {
      try {
        rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
      } catch {
        /* the scratch folder is under a temp root; a failed removal never changes the verdict */
      }
    }
  }
}
