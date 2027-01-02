#!/usr/bin/env node
/**
 * A TEST NOBODY RUNS IS NOT A TEST (2027-01-02).
 *
 * Vitest finds its own files. A `node --test` file runs only when a workflow
 * names it, and about twenty were named by none: the shared GitHub feed, the
 * money trigger's recovery, the digest that says a cutover is ready. One had
 * failed since the guard it tests was deleted, and nobody could know. Two folders
 * of Python tests were run in part or not at all.
 *
 * So this asks the repository which `*.test.mjs` files no workflow, package
 * script or other test runs, and runs them: a new one is run from its first day
 * without anybody adding a line. On a pull request, the ones the change can
 * break: a file it edits, or one that names a file it edits. On the daily run of
 * main, and when this file changes: all of them.
 *
 *   node scripts/ci/tests-nobody-runs.mjs          as CI runs it
 *   node scripts/ci/tests-nobody-runs.mjs --list   only names them
 *
 * exit 0 passed or none due; 1 a test failed; 3 could not tell which are due.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OWN = 'scripts/ci/tests-nobody-runs.mjs';
/** Folders of Python tests that need neither a database nor a package. */
export const PYTHON_FOLDERS = ['scripts/ops', 'ops/tournament-monitor'];

/** Vitest's own (server/vitest.config.ts), and retired ones. */
const notNodeTest = (path) =>
  path.startsWith('server/src/testing/horseRegression/') || path.startsWith('tests/_archive/');

const lines = (text) => text.split('\n').filter((line) => !/^\s*(?:#|\/\/|\*)/.test(line));

/** What `tracked` holds that nothing runs. `read(path)` gives a file's text. */
export function nobodyRuns(tracked, read) {
  const nodeTests = tracked.filter((path) => path.endsWith('.test.mjs') && !notNodeTest(path));
  const named = lines(
    tracked
      .filter((path) => /^\.github\/workflows\/.*\.ya?ml$|(?:^|\/)package\.json$/.test(path))
      .map(read)
      .join('\n')
  ).join('\n');
  // operations/release/fixture/representative/*.test.mjs
  const folders = [...named.matchAll(/([\w./-]+)\/\*\.test\.mjs/g)].map((found) => found[1]);
  const run = new Set(
    nodeTests.filter((path) => named.includes(basename(path)) || folders.includes(dirname(path)))
  );
  const starts = (path) => {
    const text = lines(read(path));
    // spawnSync(node, ['--test', ...files]) is written over several lines.
    const spawns = /\.test\.tsx?$/.test(path) && text.some((line) => /['"]--test['"]/.test(line));
    const wanted = spawns ? text : text.filter((line) => /--test\b|^\s*import\s+['"]/.test(line));
    for (const test of nodeTests)
      if (!run.has(test) && wanted.some((line) => line.includes(basename(test)))) {
        run.add(test);
        starts(test);
      }
  };
  for (const path of tracked) {
    const isRun =
      (/\.test\.tsx?$/.test(path) && !path.startsWith('tests/_archive/')) ||
      run.has(path) ||
      (/^scripts\/.*\.(?:mjs|sh|py)$/.test(path) && named.includes(basename(path)));
    if (isRun) starts(path);
  }
  return nodeTests.filter((path) => !run.has(path)).sort();
}

/** The ones a change can break; all of them when `changed` is null or is about this file. */
export function dueFor(tests, changed, read) {
  if (changed === null || changed.includes(OWN)) return tests;
  const names = changed.map((path) => basename(path));
  return tests.filter(
    (test) => changed.includes(test) || names.some((name) => read(test).includes(name))
  );
}

export const pythonDueFor = (changed) =>
  PYTHON_FOLDERS.filter(
    (folder) =>
      changed === null ||
      changed.includes(OWN) ||
      changed.some((path) => dirname(path) === folder && path.endsWith('.py'))
  );

function changedPaths(root, env) {
  if (env.GITHUB_EVENT_NAME === 'schedule') return null;
  const [base, head] = [env.CI_BASE_SHA, env.CI_HEAD_SHA];
  if (!/^[0-9a-f]{40}$/.test(base ?? '') || !/^[0-9a-f]{40}$/.test(head ?? ''))
    throw Error('the base and head of the change are not known');
  return execFileSync('git', ['diff', '--name-only', '--no-renames', `${base}...${head}`], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  })
    .split('\n')
    .filter(Boolean);
}

export function main(root, argv, env = process.env) {
  const tracked = execFileSync('git', ['ls-files'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 27,
  })
    .split('\n')
    .filter((path) => path && existsSync(join(root, path)));
  const read = (path) => readFileSync(join(root, path), 'utf8');
  const tests = nobodyRuns(tracked, read);
  if (argv.includes('--list')) {
    console.log(tests.join('\n'));
    return 0;
  }
  let changed;
  try {
    changed = changedPaths(root, env);
  } catch (error) {
    console.error(`::error::tests nobody runs COULD NOT TELL: ${error.message}`);
    return 3;
  }
  const due = dueFor(tests, changed, read);
  const python = pythonDueFor(changed);
  console.log(
    `${due.length} of ${tests.length} node tests and ${python.length} Python folders due`
  );
  const run = (command, args, cwd = root) =>
    spawnSync(command, args, { cwd, stdio: 'inherit' }).status === 0;
  // One asks the engine's own Vitest, which this machine has no copy of.
  const server = join(root, 'server');
  const asksTheEngine = due.some((test) => read(test).includes("new URL('../../server/',"));
  const ready =
    !asksTheEngine ||
    existsSync(join(server, 'node_modules')) ||
    run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], server);
  const passed = [
    ready,
    ...(due.length ? [run(process.execPath, ['--test', ...due])] : []),
    ...python.map((folder) =>
      run('python3', ['-B', '-m', 'unittest', 'discover', '-s', folder, '-p', 'test_*.py'])
    ),
  ];
  return passed.every(Boolean) ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.cwd(), process.argv.slice(2));
