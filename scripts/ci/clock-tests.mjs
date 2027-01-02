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
 * scripts/ci/moved-clock.c moves it below Node, for every process a test starts
 * (a PostgreSQL server too), so fake timers, `Date` and `Intl` all see it; the
 * monotonic clock and file times stay real. The offset is constant: time still
 * passes.
 *
 * On a pull request: the test files it changes that read the clock. On the
 * daily run of main, and when this file changes: every client test that does.
 *
 *   node scripts/ci/clock-tests.mjs --shard=1/8      as CI runs it
 *   node scripts/ci/clock-tests.mjs tests/a.test.ts  those files
 *
 * exit 0 passed or nothing to run; 1 a test failed; 3 could not tell (the clock
 * did not move, unreadable change): never a pass (CLAUDE.md 10.86).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { secondsOf } from './client-test-seconds.mjs';

const DAY = 86_400_000;
/** Changing one of these runs every clock test. */
const CHILDREN = 'scripts/ci/clock-children.cjs';
const CLOCK = 'scripts/ci/moved-clock.c';
const OWN = ['scripts/ci/clock-tests.mjs', CHILDREN, CLOCK];
/** Such a change needs every client machine: on three, 2027-01-01, the hours took over their 20 minutes. */
export const runsEveryClockTest = (paths) => paths.some((path) => OWN.includes(path));

const chicagoHour = (at) =>
  Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(at)
  );

/** The hours, as UTC instants after `now`. Chicago and Pacific differ from UTC by date there. */
export function moments(now) {
  const at = (hour, minute, second = 0) => {
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return new Date(today + DAY + ((hour * 60 + minute) * 60 + second) * 1000);
  };
  return [
    { name: 'the evening in Chicago, already tomorrow in UTC', at: at(0, 30) },
    // The product's own day ends here, and no hour stood at it until 2027-01-01: the favorite
    // reminder test put an event 20 minutes ahead, which is tomorrow from 23:40 on, and stopped
    // two client publications (alert 467027). 4:56 UTC in summer, 5:56 in winter.
    {
      name: 'the last minutes before midnight in Chicago',
      at: [at(4, 56), at(5, 56)].find((time) => chicagoHour(time) === 23),
    },
    { name: 'the last minutes before midnight Pacific in winter', at: at(7, 58, 30) },
    { name: 'the last minutes before midnight UTC', at: at(23, 58, 30) },
    // The first hour of a UTC month, when "an hour ago" is last month's. Until
    // 2026-12-31 this was 3:00 UTC on January 1 of the next year: a fixture that
    // failed from midnight to 1:00 passed it, and the evening the UTC year turned
    // it moved twelve months away, where fixed dates fail for being a year old.
    {
      name: 'the last evening of the month in Chicago, the first minutes of the next in UTC',
      at: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 20)),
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
 * A test that starts a database reads the clock in there: `now()`, and the fixed
 * dates of the functions it loads. Two promo tests with no `Date` of their own
 * failed for everybody at midnight on December 28.
 */
export const startsADatabase = (source) =>
  /\b(?:initdb|pg_ctl|PromoStory|MoneyBook|scratchPostgres\w*)\b/.test(source);

/**
 * A file keeps the real time it was written, whatever the clock says, so a test
 * about the age of a file (a lock, a clean-up by days) means nothing here.
 */
export const judgesFileAge = (source) =>
  /\b(?:utimes|lutimes|mtime|birthtime)|-mmin\b|\btouch -/.test(source);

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
  const every = changed === null || runsEveryClockTest(changed);
  const files = every ? everyClockTest(root) : changed.filter(isClientTest);
  return files
    .filter((path) => existsSync(join(root, path)))
    .filter((path) => {
      const source = readFileSync(join(root, path), 'utf8');
      return (readsTheClock(source) || startsADatabase(source)) && !judgesFileAge(source);
    })
    .sort();
}

/**
 * THE MACHINES SHARE THE TIME, NOT THE NAMES (2027-01-02). Files were dealt by
 * their place in the alphabet and every hour ran the same ones, so one machine
 * ran the 3 minute Cashier file at all six hours beside 130 others: 22 minutes
 * of work in a step that ends at 20, and a red daily run with no failing test
 * (run 53307236786). Now the longest go first, each to the machine with the
 * least, and a machine takes another share at each hour. Every file still runs
 * at every hour, once.
 */
export function dealByTime(files, machines, seconds = secondsOf) {
  const shares = Array.from({ length: machines }, () => ({ files: [], seconds: 0 }));
  const longestFirst = [...files].sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1));
  for (const file of longestFirst) {
    const least = shares.reduce((low, share) => (share.seconds < low.seconds ? share : low));
    least.files.push(file);
    least.seconds += seconds(file);
  }
  return shares.map((share) => share.files.sort());
}

/** The share of machine `machine` (from 1) at the hour numbered `hour` (from 0). */
export const shareAt = (shares, machine, hour) => shares[(machine - 1 + hour) % shares.length];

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

/** Builds the moved clock, and proves a program that preloads it reads another day; null when not. */
export function buildClock(root, folder) {
  const library = join(folder, 'moved-clock.so');
  const built = spawnSync(
    'cc',
    ['-shared', '-fPIC', '-O2', '-Wall', '-o', library, resolve(root, CLOCK), '-ldl'],
    { stdio: ['ignore', 'inherit', 'inherit'] }
  );
  if (built.status !== 0) return null;
  // Tests run as root start PostgreSQL as another user, who must be able to read this. One who
  // cannot is given the real time without a word.
  chmodSync(folder, 0o755);
  const there = new Date(Date.now() + 40 * DAY);
  const read = spawnSync('date', ['-u', '+%F'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...movedClock(library, there) },
  });
  return read.stdout?.trim() === there.toISOString().slice(0, 10) ? library : null;
}

/** The environment that moves every process to `at`. */
export function movedClock(library, at, now = new Date()) {
  return {
    LD_PRELOAD: library,
    CLOCK_MOVED_SECONDS: String(Math.round((at - now) / 1000)),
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
  const [machine, machines] = shard ? [Number(shard[1]), Number(shard[2])] : [1, 1];
  const shares = dealByTime(files, machines);
  const due = moments(new Date())
    .map((moment, hour) => ({ ...moment, files: shareAt(shares, machine, hour) }))
    .filter((moment) => moment.files.length);
  if (!due.length) {
    console.log('No test that reads the clock is due here.');
    return 0;
  }
  const library = buildClock(root, mkdtempSync(join(tmpdir(), 'moved-clock-')));
  if (!library) {
    console.error(
      '::error::clock tests COULD NOT TELL: the clock did not move (this check needs Linux and a C compiler)'
    );
    return 3;
  }
  let failed = 0;
  for (const moment of due) {
    const { files } = moment;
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
