#!/usr/bin/env node
/**
 * A TEST THAT READS THE CLOCK RUNS AT THE HOURS THAT BREAK IT (2026-12-26).
 *
 * A test about dates passes all day and fails for a few hours: when it is
 * already tomorrow in UTC and still today in California, or in the two minutes
 * before a midnight. `club-data-rake-refresh` failed at midnight Pacific; its
 * repair (#14626) was written and checked in the afternoon, pinned the wrong
 * day, and at 6:00 PM Chicago failed 15 runs on 14 pull requests.
 *
 * So the same tests run again with the machine's clock moved to those hours.
 * libfaketime moves it below Node, for every process a test starts, so fake
 * timers, `Date` and `Intl` all see it; the monotonic clock and file times stay
 * real. The offset is constant: time still passes.
 *
 * On a pull request: the test files it changes that read the clock. On the
 * daily run of main, and when this file changes: every client test that does.
 *
 *   node scripts/ci/clock-tests.mjs --shard=1/8      as CI runs it
 *   node scripts/ci/clock-tests.mjs tests/a.test.ts  those files
 *
 * exit 0 passed or nothing to run; 1 a test failed; 3 could not tell (no
 * libfaketime, unreadable change): never a pass (CLAUDE.md 10.86).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY = 86_400_000;
const LIBRARIES = [
  '/usr/lib/x86_64-linux-gnu/faketime/libfaketimeMT.so.1',
  '/usr/lib/aarch64-linux-gnu/faketime/libfaketimeMT.so.1',
];
/** Changing one of these runs every clock test. */
const CHILDREN = 'scripts/ci/clock-children.cjs';
const OWN = ['scripts/ci/clock-tests.mjs', CHILDREN];

/** The hours, as UTC instants after `now`. Chicago and Pacific differ from UTC by date there. */
export function moments(now) {
  const at = (hour, minute, second = 0) => {
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return new Date(today + DAY + ((hour * 60 + minute) * 60 + second) * 1000);
  };
  return [
    { name: 'the evening in Chicago, already tomorrow in UTC', at: at(0, 30) },
    { name: 'the last minutes before midnight Pacific in winter', at: at(7, 58, 30) },
    { name: 'the last minutes before midnight UTC', at: at(23, 58, 30) },
    {
      name: 'the last evening of the year in Chicago',
      at: new Date(Date.UTC(now.getUTCFullYear() + 1, 0, 1, 3, 0)),
    },
    // A fixed date in a fixture, read by a page that takes the past 90 days.
    {
      name: 'six weeks from now, when a fixture has grown old',
      at: new Date(+at(20, 0) + 42 * DAY),
    },
  ];
}

export const readsTheClock = (source) =>
  /\bnew Date\(\s*\)|\bDate\.now\b|setSystemTime|useFakeTimers|Intl\.DateTimeFormat\([^)]*\)\s*\.format\(\s*\)/.test(
    source
  );

/**
 * A file keeps the real time it was written, whatever the clock says, so a test
 * about the age of a file (a lock, a clean-up by days) means nothing here.
 */
export const judgesFileAge = (source) =>
  /\b(?:utimes|lutimes|mtime|birthtime)|-mmin\b|\btouch -/.test(source);

/**
 * PostgreSQL's set-up never returns under the moved clock on the test machines
 * (Ubuntu 26.04, `initdb` waiting on `locale`; December 27, five of eight
 * machines stood still), so a test that starts a database of its own, itself or
 * through the files it names, is not moved. Its dates are the database's.
 */
export function startsADatabase(root, path, source, depth = 2) {
  const DATABASE = /\binitdb\b|\bpg_ctl\b/;
  if (DATABASE.test(source)) return true;
  const names = source.match(/(?:\.{1,2}\/|scripts\/|tests\/|infra\/|server\/)[\w./-]+/g) ?? [];
  if (!depth) return false;
  return [...new Set(names)].some((name) => {
    const from = name.startsWith('.') ? join(dirname(path), name) : name;
    return ['', '.ts', '.tsx', '.mjs', '.js']
      .map((end) => from + end)
      .filter((file) => existsSync(join(root, file)) && statSync(join(root, file)).isFile())
      .some((file) =>
        startsADatabase(root, file, readFileSync(join(root, file), 'utf8'), depth - 1)
      );
  });
}

const isClientTest = (path) => /^tests\/(?!_archive\/).*\.test\.tsx?$/.test(path);

export function everyClockTest(root) {
  const walk = (dir) =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? walk(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`]
    );
  return walk('tests').filter(isClientTest);
}

/** The files to run: `changed` is null when every clock test is due. */
export function chooseClockTests(root, changed) {
  const every = changed === null || changed.some((path) => OWN.includes(path));
  const files = every ? everyClockTest(root) : changed.filter(isClientTest);
  return files
    .filter((path) => existsSync(join(root, path)))
    .filter((path) => {
      const source = readFileSync(join(root, path), 'utf8');
      return (
        readsTheClock(source) && !judgesFileAge(source) && !startsADatabase(root, path, source)
      );
    })
    .sort();
}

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

function clockLibrary(root, env) {
  const find = () => LIBRARIES.find((path) => existsSync(path));
  if (!find() && env.CI)
    spawnSync('bash', ['scripts/ci/ubuntu-apt.sh', 'install', 'faketime'], {
      cwd: root,
      env,
      stdio: 'inherit',
    });
  return find();
}

/** The environment that moves every process to `at`. */
export function movedClock(library, at, now = new Date()) {
  return {
    LD_PRELOAD: library,
    FAKETIME: `+${Math.round((at - now) / 1000)}s`,
    FAKETIME_DONT_FAKE_MONOTONIC: '1',
    DONT_FAKE_MONOTONIC: '1',
    NO_FAKE_STAT: '1',
  };
}

export function main(root, argv, env = process.env) {
  const shard = /^--shard=(\d+)\/(\d+)$/.exec(argv.find((arg) => arg.startsWith('--shard=')) ?? '');
  const named = argv.filter((arg) => !arg.startsWith('--'));
  let files;
  try {
    files = named.length ? named : chooseClockTests(root, changedPaths(root, env));
  } catch (error) {
    console.error(`::error::clock tests COULD NOT TELL: ${error.message}`);
    return 3;
  }
  if (shard) files = files.filter((_, i) => i % Number(shard[2]) === Number(shard[1]) - 1);
  if (!files.length) {
    console.log('No test that reads the clock is due here.');
    return 0;
  }
  const library = clockLibrary(root, env);
  if (!library) {
    console.error(
      '::error::clock tests COULD NOT TELL: libfaketime is not installed (Ubuntu package faketime; there is none for this check on a Mac)'
    );
    return 3;
  }
  let failed = 0;
  for (const moment of moments(new Date())) {
    const when = moment.at.toISOString();
    console.log(`\n${files.length} test files as if it were ${when}: ${moment.name}`);
    const run = spawnSync(resolve(root, 'node_modules/.bin/vitest'), ['run', ...files], {
      cwd: root,
      env: {
        ...env,
        ...movedClock(library, moment.at),
        NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --require ${resolve(root, CHILDREN)}`.trim(),
      },
      stdio: 'inherit',
    });
    if (run.status === 0) continue;
    failed++;
    console.error(
      `::error::A test above fails at ${when} (${moment.name}). It is not random: it will fail for everybody at that hour. Pin the clock with vi.setSystemTime to the date its fixture uses.`
    );
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.cwd(), process.argv.slice(2));
