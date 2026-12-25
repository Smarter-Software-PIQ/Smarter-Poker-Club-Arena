#!/usr/bin/env node
/**
 * A LISTED CLIENT FILE RUNS THE SERVER TESTS THAT READ IT (2026-12-25).
 *
 * `scripts/ci/server-tests-client-inputs.json` maps each client path a server
 * test reads to the tests that read it. Until this date a change to any listed
 * path ran the whole server side of CI: PostgreSQL accounting on ten machines,
 * every engine test that reads the repository, the Dockerfile smoke and the
 * shared browser build (#14402: 35 minutes, 418 machine minutes, for a change
 * to src/pages/TablePage.tsx that six server tests read).
 *
 * The job `server_listed_client_tests` in ci.yml runs this script instead,
 * when the classifier answers that nothing else server-bound changed
 * (`listedClientServerTests` in scripts/ci/classify-ci-changes.mjs). It gets
 * the changed listed paths, maps them through the list of the tree it has
 * checked out (the pull request merged with main, so a reader main added since
 * the branch was cut runs too), runs exactly those test files the way the
 * shards run them (timing laws alone, then the rest), and then proves from
 * Vitest's own report that every one of them ran and passed. A file that ran
 * nowhere is a failure here, never a pass.
 *
 *   LISTED_CLIENT_PATHS='["src/pages/TablePage.tsx"]' node scripts/ci/run-listed-client-server-tests.mjs
 *   node scripts/ci/run-listed-client-server-tests.mjs --plan   print the tests, run nothing
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isServerTestClientInput, serverTestsClientInputs } from './classify-ci-changes.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_DIR, '../..');

const SERVER_TEST =
  /^server\/src\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\.test\.(?:ts|mjs)$/;

/**
 * The server tests the changed listed paths select, from this tree's list.
 * `{ ok: false, reason }` for anything that is not a clean answer: the caller
 * fails, it never runs a guess.
 */
export function listedTestsFor(rawPaths, root = REPO_ROOT) {
  let paths;
  try {
    paths = JSON.parse(rawPaths);
  } catch {
    return { ok: false, reason: 'LISTED_CLIENT_PATHS is not JSON' };
  }
  if (
    !Array.isArray(paths) ||
    paths.length === 0 ||
    paths.some((p) => typeof p !== 'string' || !p.startsWith('src/') || p.includes('\0'))
  )
    return { ok: false, reason: 'LISTED_CLIENT_PATHS is not a list of client paths' };
  const { readable, files } = serverTestsClientInputs(root);
  if (!readable) return { ok: false, reason: 'the list of client files cannot be read' };
  const tests = new Set();
  const unlisted = [];
  for (const path of paths) {
    const entries = Object.keys(files).filter((entry) => isServerTestClientInput([entry], path));
    // Main no longer lists it: no server test reads it in the tree under test.
    if (entries.length === 0) unlisted.push(path);
    for (const entry of entries) {
      const readers = files[entry];
      if (!Array.isArray(readers) || readers.length === 0)
        return { ok: false, reason: `${entry} names no server test` };
      for (const reader of readers) {
        if (typeof reader !== 'string' || !SERVER_TEST.test(reader))
          return {
            ok: false,
            reason: `${entry} names ${JSON.stringify(reader)}, not a server test`,
          };
        const file = resolve(root, reader);
        if (!existsSync(file) || !statSync(file).isFile())
          return { ok: false, reason: `${entry} names ${reader}, which does not exist` };
        tests.add(reader);
      }
    }
  }
  return { ok: true, tests: [...tests].sort(), unlisted };
}

/**
 * What Vitest's JSON reports say about the expected files. Empty when every
 * expected file ran in one of the reports and passed, and none failed.
 */
export function unprovenTests(expected, reports, root = REPO_ROOT) {
  const status = new Map();
  for (const report of reports) {
    if (!report || !Array.isArray(report.testResults)) return ['a Vitest report could not be read'];
    for (const result of report.testResults) {
      if (typeof result?.name !== 'string') return ['a Vitest report names no test file'];
      const path = relative(root, resolve(result.name)).split(sep).join('/');
      const passed =
        result.status === 'passed' &&
        Array.isArray(result.assertionResults) &&
        result.assertionResults.some((assertion) => assertion?.status === 'passed');
      if (!passed) status.set(path, 'failed');
      else if (!status.has(path)) status.set(path, 'passed');
    }
  }
  const problems = [];
  for (const test of expected) {
    if (!status.has(test)) problems.push(`${test}: did not run`);
    else if (status.get(test) !== 'passed') problems.push(`${test}: did not pass`);
  }
  for (const [path, value] of status) {
    if (value !== 'passed' && !expected.includes(path)) problems.push(`${path}: did not pass`);
  }
  return problems;
}

/**
 * One pass's report. Vitest writes no file at all when the pass selects no test
 * (every change whose readers hold no timing law), so a missing file says "ran
 * nothing", which proves nothing: each expected test must then appear in the
 * other pass's report. A file that is there and cannot be read is null, refused.
 */
export function readReport(file) {
  if (!existsSync(file)) return { testResults: [] };
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const plan = listedTestsFor(process.env.LISTED_CLIENT_PATHS ?? '');
  if (!plan.ok) {
    console.error(`::error::Cannot choose the server tests for this change: ${plan.reason}.`);
    process.exit(1);
  }
  for (const path of plan.unlisted)
    console.log(
      `::notice::${path} is not on the list of the tree under test: no server test reads it there.`
    );
  console.log(`${plan.tests.length} server test file(s) read the changed client file(s):`);
  for (const test of plan.tests) console.log(`  ${test}`);
  if (process.argv.includes('--plan') || plan.tests.length === 0) process.exit(0);

  const server = join(REPO_ROOT, 'server');
  const out = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'listed-client-tests-'));
  const files = plan.tests.map((test) => test.slice('server/'.length));
  const reports = [];
  // Timing laws first and alone, then the rest, as the shards do.
  for (const mode of ['alone', 'apart']) {
    const report = join(out, `${mode}.json`);
    const args = [
      'vitest',
      'run',
      ...files,
      '--passWithNoTests',
      '--reporter=default',
      '--reporter=json',
      `--outputFile.json=${report}`,
    ];
    console.log(`$ SERVER_TIMING_LAWS=${mode} npx ${args.join(' ')}`);
    const run = spawnSync('npx', args, {
      cwd: server,
      stdio: 'inherit',
      env: { ...process.env, SERVER_TIMING_LAWS: mode },
    });
    if (run.status !== 0) {
      console.error(
        `::error::The server tests that read the changed client file did not pass (${mode}).`
      );
      process.exit(run.status || 1);
    }
    reports.push(readReport(report));
  }
  const problems = unprovenTests(plan.tests, reports);
  if (problems.length > 0) {
    console.error(
      '::error::Not every server test that reads the changed client file ran and passed:'
    );
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(`All ${plan.tests.length} server test file(s) ran and passed.`);
}
