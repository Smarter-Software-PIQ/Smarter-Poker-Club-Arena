import { execFileSync } from 'node:child_process';
/**
 * A TEST THAT READS THE CLOCK RUNS AT THE HOURS THAT BREAK IT (2026-12-26).
 *
 * `club-data-rake-refresh` failed for a few minutes at midnight Pacific. Its
 * repair was written in the afternoon, used the UTC day, and failed 15 runs on
 * 14 pull requests from 6:00 PM Chicago, when UTC is already tomorrow. No check
 * could see it: every run that judged the repair ran in the afternoon.
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  chooseClockTests,
  main,
  moments,
  movedClock,
  readsTheClock,
} from '../scripts/ci/clock-tests.mjs';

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
      expect(list.some(({ at }) => day(at, 'America/Chicago').endsWith('12-31'))).toBe(true);
      // And old enough for a fixed date to leave a window of 90 days.
      expect(Math.max(...list.map(({ at }) => +at)) - +now).toBeGreaterThan(40 * 86_400_000);
    }
  );

  it('the clock moves by one constant distance for every process, and time still passes', () => {
    const now = new Date('2026-12-26T20:00:00Z');
    const env = movedClock('/lib/x.so', new Date('2026-12-27T00:30:00Z'), now);
    expect(env.FAKETIME).toBe('+16200s');
    expect(env.LD_PRELOAD).toBe('/lib/x.so');
    expect(env.NO_FAKE_STAT).toBe('1');
  });
});

it('a program a test starts with its own environment gets the moved clock too', () => {
  const child = "require('node:child_process')";
  const print = JSON.stringify(
    'process.stdout.write([process.env.FAKETIME, process.env.A].join())'
  );
  const run = (call: string) =>
    execFileSync(
      process.execPath,
      ['--require', join(process.cwd(), 'scripts/ci/clock-children.cjs'), '-e', call],
      { encoding: 'utf8', env: { PATH: process.env.PATH, FAKETIME: '+5s' } }
    );
  expect(
    run(
      `process.stdout.write(${child}.execFileSync(process.execPath, ['-e', ${print}], { env: { A: '1' } }))`
    )
  ).toBe('+5s,1');
  expect(
    run(
      `require('node:util').promisify(${child}.execFile)(process.execPath, ['-e', ${print}], { env: { A: '2' } }).then((r) => process.stdout.write(r.stdout))`
    )
  ).toBe('+5s,2');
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
      // PostgreSQL's set-up hangs under the moved clock on the test machines.
      mkdirSync(join(root, 'tests/helpers'));
      writeFileSync(join(root, 'tests/helpers/db.ts'), "run('initdb')");
      writeFileSync(join(root, 'tests/db.test.ts'), "import './helpers/db'; new Date()");
      const all = ['tests/a.test.ts', 'tests/unit/b.test.tsx'];
      expect(
        chooseClockTests(root, ['tests/a.test.ts', 'src/x.ts', 'tests/plain.test.ts'])
      ).toEqual(['tests/a.test.ts']);
      expect(chooseClockTests(root, ['tests/gone.test.ts'])).toEqual([]);
      expect(chooseClockTests(root, null)).toEqual(all);
      expect(chooseClockTests(root, ['scripts/ci/clock-tests.mjs'])).toEqual(all);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('a change it cannot read is never a pass', () => {
    expect(main('.', ['--shard=1/8'], {} as NodeJS.ProcessEnv)).toBe(3);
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
