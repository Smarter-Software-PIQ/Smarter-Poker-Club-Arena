import { execFileSync } from 'node:child_process';
/**
 * A TEST THAT READS THE CLOCK RUNS AT THE HOURS THAT BREAK IT (2026-12-26).
 *
 * `club-data-rake-refresh` failed for a few minutes at midnight Pacific. Its
 * repair was written in the afternoon, used the UTC day, and failed 15 runs on
 * 14 pull requests from 6:00 PM Chicago, when UTC is already tomorrow. No check
 * could see it: every run that judged the repair ran in the afternoon.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  buildClock,
  chooseClockTests,
  dealByTime,
  main,
  moments,
  movedClock,
  readsTheClock,
  shareAt,
} from '../scripts/ci/clock-tests.mjs';
import { secondsOf } from '../scripts/ci/client-test-seconds.mjs';

const day = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(at);

describe('the hours', () => {
  it.each(['2026-12-26T20:00:00Z', '2026-07-04T02:00:00Z', '2026-12-31T23:59:00Z'])(
    'from %s they are ahead, and hold the ones where the days disagree',
    (iso) => {
      const now = new Date(iso);
      const list = moments(now);
      for (const { at } of list) expect(at.getTime()).toBeGreaterThan(now.getTime());
      const differs = (zone: string) =>
        list.some(({ at }) => day(at, zone) !== at.toISOString().slice(0, 10));
      expect(differs('America/Chicago')).toBe(true);
      expect(differs('America/Los_Angeles')).toBe(true);
      // Two minutes from now it is another day: UTC, and somewhere in the year.
      const crosses = (zone: string) =>
        list.some(({ at }) => day(at, zone) !== day(new Date(at.getTime() + 120_000), zone));
      expect(crosses('UTC')).toBe(true);
      // Minutes from now it is another day in Chicago, in summer and in winter.
      const chicago = list.find(({ name }) => name.endsWith('midnight in Chicago'))!.at;
      const later = new Date(+chicago + 5 * 60_000);
      expect(day(later, 'America/Chicago')).not.toBe(day(chicago, 'America/Chicago'));
      // The first hour of the next UTC month, still the last evening of this one in Chicago, and never a year off.
      const turn = list.find(({ at }) => /-01T00:/.test(at.toISOString()))!;
      expect(day(turn.at, 'America/Chicago').slice(0, 7)).toBe(now.toISOString().slice(0, 7));
      expect(+turn.at - +now).toBeLessThan(32 * 86_400_000);
      // And old enough for a fixed date to leave a window of 90 days.
      expect(Math.max(...list.map(({ at }) => +at)) - +now).toBeGreaterThan(40 * 86_400_000);
    }
  );

  it('the clock moves by one constant distance for every process, and time still passes', () => {
    const now = new Date('2026-12-26T20:00:00Z');
    const env = movedClock('/lib/x.so', new Date('2026-12-27T00:30:00Z'), now);
    expect(env).toEqual({ LD_PRELOAD: '/lib/x.so', CLOCK_MOVED_SECONDS: '16200' });
  });
});

it('a program a test starts with its own environment gets the moved clock too', () => {
  const child = "require('node:child_process')";
  const print = JSON.stringify(
    'process.stdout.write([process.env.CLOCK_MOVED_SECONDS, process.env.A].join())'
  );
  const run = (call: string) =>
    execFileSync(
      process.execPath,
      ['--require', join(process.cwd(), 'scripts/ci/clock-children.cjs'), '-e', call],
      { encoding: 'utf8', env: { PATH: process.env.PATH, CLOCK_MOVED_SECONDS: '5' } }
    );
  expect(
    run(
      `process.stdout.write(${child}.execFileSync(process.execPath, ['-e', ${print}], { env: { A: '1' } }))`
    )
  ).toBe('5,1');
  expect(
    run(
      `require('node:util').promisify(${child}.execFile)(process.execPath, ['-e', ${print}], { env: { A: '2' } }).then((r) => process.stdout.write(r.stdout))`
    )
  ).toBe('5,2');
  expect(readFileSync('scripts/ci/clock-tests.mjs', 'utf8')).toMatch(
    /--require \$\{resolve\(root, CHILDREN\)\}/
  );
});

describe('the tests', () => {
  it.each([
    ['new Date()', true],
    ['Date.now()', true],
    ['vi.setSystemTime(x)', true],
    ['vi.useFakeTimers()', true],
    ["new Date('2026-01-01')", false],
    ['const updated = 1', false],
  ])('%s reads the clock: %s', (source, expected) => expect(readsTheClock(source)).toBe(expected));

  it('a change runs the ones it edits; no known change, or a change to the runner, runs all', () => {
    const root = mkdtempSync(join(tmpdir(), 'clock-tests-'));
    try {
      mkdirSync(join(root, 'tests/unit'), { recursive: true });
      writeFileSync(join(root, 'tests/a.test.ts'), 'new Date()');
      writeFileSync(join(root, 'tests/unit/b.test.tsx'), 'Date.now()');
      writeFileSync(join(root, 'tests/plain.test.ts'), 'expect(1)');
      // A file keeps its real age, so a test of ages is not moved.
      writeFileSync(join(root, 'tests/age.test.ts'), 'utimesSync(p, Date.now() / 1000 - 90, 0)');
      // One that starts a database is moved like any other (left out until December 27).
      mkdirSync(join(root, 'tests/helpers'));
      writeFileSync(join(root, 'tests/helpers/db.ts'), "run('initdb')");
      writeFileSync(join(root, 'tests/db.test.ts'), "import './helpers/db'; new Date()");
      const all = ['tests/a.test.ts', 'tests/db.test.ts', 'tests/unit/b.test.tsx'];
      expect(
        chooseClockTests(root, ['tests/a.test.ts', 'src/x.ts', 'tests/plain.test.ts'])
      ).toEqual(['tests/a.test.ts']);
      expect(chooseClockTests(root, ['tests/gone.test.ts'])).toEqual([]);
      expect(chooseClockTests(root, null)).toEqual(all);
      for (const own of ['clock-tests.mjs', 'clock-children.cjs', 'moved-clock.c'])
        expect(chooseClockTests(root, [`scripts/ci/${own}`])).toEqual(all);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('no test is left out for starting a database', () => {
    const chosen = chooseClockTests(process.cwd(), null);
    for (const file of [
      'tests/unit/vipEntitlement.pg.test.ts',
      'tests/wave7cDbHotpathsAndCrons.pg.test.ts',
      'tests/promo-unlock-rules.law.test.ts',
      // They read it in SQL only (left out until December 28).
      'tests/promo-report-and-cashouts-due.law.test.ts',
      'tests/the-promo-limit-is-one-number.law.test.ts',
    ])
      expect(chosen).toContain(file);
  });

  /**
   * January 2, 2027: one machine had the 3 minute Cashier file at all six hours
   * and 130 others with it, and its step ended at 20 minutes. No test had failed.
   */
  it('every file runs at every hour once, and no machine has more than its time', () => {
    const files = chooseClockTests(process.cwd(), null);
    const hours = moments(new Date());
    const machines = 8;
    const shares = dealByTime(files, machines);
    for (let hour = 0; hour < hours.length; hour += 1) {
      const ran = Array.from({ length: machines }, (_, i) => shareAt(shares, i + 1, hour)).flat();
      expect(ran.sort()).toEqual(files);
    }
    // Four files run side by side, and the longest of them holds its hour.
    const minutes = Array.from({ length: machines }, (_, i) =>
      hours.reduce((sum, _hour, hour) => {
        const each = shareAt(shares, i + 1, hour).map((file: string) => secondsOf(file));
        return sum + Math.max(...each, each.reduce((a, b) => a + b, 0) / 3);
      }, 0)
    ).map((seconds) => seconds / 60);
    const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
    const step = ci.jobs.unit_shards.steps.find((one: { run?: string }) =>
      one.run?.includes('clock-tests.mjs')
    );
    expect(Math.max(...minutes)).toBeLessThan(step['timeout-minutes'] * 0.85);
  });

  it('a change it cannot read is never a pass', () => {
    expect(main('.', ['--shard=1/8'], {} as NodeJS.ProcessEnv)).toBe(3);
  });
});

/**
 * libfaketime hung PostgreSQL's set-up on a lock its processes shared, and gave
 * the real time to a timer that went off during a wait, so `lock_timeout` set
 * itself again for hours later (December 27).
 */
describe.runIf(process.platform === 'linux')('the moved clock itself', () => {
  const folder = mkdtempSync(join(tmpdir(), 'moved-clock-law-'));
  const library = buildClock(process.cwd(), folder);
  const env = { PATH: process.env.PATH, LD_PRELOAD: library!, CLOCK_MOVED_SECONDS: '3456000' };
  const compile = (name: string, source: string) => {
    writeFileSync(join(folder, `${name}.c`), source);
    execFileSync('cc', ['-o', join(folder, name), join(folder, `${name}.c`), '-lpthread']);
    return join(folder, name);
  };
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it('is built, and shares nothing a process could wait for', () => {
    expect(library).toBeTruthy();
    // Another user's database reads it too, or runs at the real time without a word.
    expect(statSync(folder).mode & 0o055).toBe(0o055);
    expect(readFileSync('scripts/ci/moved-clock.c', 'utf8')).not.toMatch(
      /\b(?:sem_open|shm_open|mmap|pthread_mutex_lock|sem_wait)\b/
    );
  });

  it('a timer that goes off during a wait reads the moved time', () => {
    const program = compile(
      'timer',
      `#include <signal.h>
       #include <poll.h>
       #include <stdio.h>
       #include <sys/time.h>
       static struct timeval began, rang;
       static void ring(int s) { (void)s; gettimeofday(&rang, 0); }
       int main(void) {
         struct itimerval in = {{0, 0}, {0, 200000}};
         signal(SIGALRM, ring);
         gettimeofday(&began, 0);
         setitimer(ITIMER_REAL, &in, 0);
         poll(0, 0, 5000);
         printf("%ld", (rang.tv_sec - began.tv_sec) * 1000 + (rang.tv_usec - began.tv_usec) / 1000);
       }`
    );
    const waited = Number(execFileSync(program, { encoding: 'utf8', env }));
    expect(waited).toBeGreaterThanOrEqual(199);
    expect(waited).toBeLessThan(5000);
  });

  it('a wait until a time of day ends then, not forty days later', () => {
    const program = compile(
      'until',
      `#include <errno.h>
       #include <pthread.h>
       #include <semaphore.h>
       #include <time.h>
       int main(void) {
         struct timespec at;
         sem_t sem;
         pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;
         pthread_cond_t c = PTHREAD_COND_INITIALIZER;
         sem_init(&sem, 0, 0);
         clock_gettime(CLOCK_REALTIME, &at);
         at.tv_sec += 1;
         if (clock_nanosleep(CLOCK_REALTIME, TIMER_ABSTIME, &at, 0)) return 1;
         if (sem_timedwait(&sem, &at) != -1 || errno != ETIMEDOUT) return 2;
         pthread_mutex_lock(&m);
         return pthread_cond_timedwait(&c, &m, &at) == ETIMEDOUT ? 0 : 3;
       }`
    );
    const began = performance.now();
    execFileSync(program, { env, timeout: 10_000 });
    expect(performance.now() - began).toBeGreaterThan(900);
  });
});

it('the required client test job does it on every machine, on pull requests and on the daily run', () => {
  const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
  const steps = ci.jobs.unit_shards.steps.filter((step: { run?: string }) =>
    step.run?.includes('scripts/ci/clock-tests.mjs')
  );
  expect(steps).toHaveLength(1);
  expect(steps[0].run).toBe(
    'node scripts/ci/clock-tests.mjs --shard=${{ matrix.shard }}/${{ strategy.job-total }}'
  );
  expect(steps[0].if).toBeUndefined();
  expect(steps[0]['continue-on-error']).toBeUndefined();
  expect(ci.jobs.unit_shards.if).toContain("github.event_name == 'schedule'");
  expect(ci.jobs.unit.needs).toContain('unit_shards');
});
