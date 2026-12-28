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
//      together under one time budget. A TIMING LAW that fails there is measured again ALONE, one file in one
//      worker (SERVER_TIMING_LAWS=alone, server/src/testing/timingLaws.ts: the repository's own rule that a cost
//      quotient is never read beside other test files), and its second reading is the verdict. The first direct run
//      of this step, on a machine at load 43, failed two relative-cost laws beside 28 other files and nothing else.
//      Running all 24 timing laws of the selection alone first, as the push gate does, took over four minutes; so
//      only the ones that fail together are measured again. A file that is not a timing law is never run twice: its
//      failure stands. The scratch folder is removed.
// "Could not run" is never "passed" (CLAUDE.md 10.86): a missing ref, missing packages, a timeout, a report that
// cannot be read, or zero readers found all refuse (SNAPSHOT_READERS_NOT_RUN).

import { execFileSync, spawnSync } from 'node:child_process';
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
import { tmpdir } from 'node:os';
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
 * Hosted test time (server/src/testing/measuredTestDurations.json, plus 1.2 s a file) that the step works off in one
 * second of its budget with four workers: 1,217 hosted seconds in the 280 s above. With it the readers' share of the
 * budget is known on every pull request without running them; past HALF of it tests/unit/horseOptionSwitchSnapshotReaders
 * is red, long before a switch is refused for time.
 */
export const HOSTED_SECONDS_PER_BUDGET_SECOND = 1217 / 280;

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

/** The failing tests of a vitest JSON report, by file. Throws when the report is not one. */
export function failuresOfReport(report, stripPrefix = '') {
  if (!report || !Array.isArray(report.testResults) || typeof report.numTotalTests !== 'number') {
    throw new Error('the test report is not a vitest JSON report');
  }
  const failed = [];
  for (const file of report.testResults) {
    if (file.status === 'passed') continue;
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
export function defaultRunSnapshotReaders({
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
      const tar = spawnSync(
        'sh',
        [
          '-c',
          'git archive "$0" -- "$@" | tar -x -C "$SCRATCH"',
          commit,
          ...present,
          ...excludes.map((p) => `:(exclude)${p}`),
        ],
        { cwd: repoRoot, env: { ...process.env, SCRATCH: scratch }, timeout: Math.max(1, left()) }
      );
      if (tar.status !== 0) {
        throw new Error(
          `laying out ${present.slice(0, 3).join(', ')} failed: ${String(tar.stderr ?? tar.error ?? '').slice(0, 200)}`
        );
      }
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
    return runLaidOut();

    function runLaidOut() {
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
      const args = files.map((f) => f.slice('server/'.length));
      // one Vitest process on the named files: its report, or the reason it gave none
      const runOnce = (label, timingLaws, fileArgs) => {
        const reportFile = resolve(scratch, `snapshot-readers-${label}.json`);
        const run = spawnSync(
          process.execPath,
          [vitestBin, 'run', ...fileArgs, '--reporter=json', `--outputFile=${reportFile}`],
          {
            cwd: resolve(scratch, 'server'),
            timeout: Math.max(1, left()),
            killSignal: 'SIGKILL',
            encoding: 'utf8',
            maxBuffer: 1 << 28,
            env: {
              ...process.env,
              CI: process.env.CI ?? '1',
              ...(timingLaws ? { SERVER_TIMING_LAWS: timingLaws } : {}),
            },
          }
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
          return { summary: { total: 0, passed: 0, failed: [], ranFiles: 0, files: [] } };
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
      const first = runOnce('together', '', args);
      if (first.notRun)
        return {
          ran: false,
          commit,
          files,
          durationMs: Date.now() - started,
          reason: first.notRun,
        };
      // every selected file ran: a run that silently selected fewer is not a pass of the files it left out
      if (first.summary.ranFiles !== files.length)
        return {
          ran: false,
          commit,
          files,
          durationMs: Date.now() - started,
          reason: `${first.summary.ranFiles} of the ${files.length} selected test files ran`,
        };
      let failed = first.summary.failed;
      const remeasuredAlone = [];
      // A timing law that failed beside the others is measured alone; only a tree that carries the rule can do it.
      if (
        failed.length > 0 &&
        existsSync(resolve(scratch, 'server', 'src', 'testing', 'timingLaws.ts'))
      ) {
        const again = runOnce(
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
        failed = failed.flatMap((f) => {
          if (!measured.has(f.file)) return [f];
          if (stillFailing.has(f.file)) return [stillFailing.get(f.file)];
          remeasuredAlone.push(f.file);
          return [];
        });
      }
      const durationMs = Date.now() - started;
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
    if (scratch && !keepScratch) {
      try {
        rmSync(scratch, { recursive: true, force: true });
      } catch {
        /* the scratch folder is under a temp root; a failed removal never changes the verdict */
      }
    }
  }
}
