/**
 * A RED MAIN IS PAGED (2026-12-23).
 *
 * Main broke a law from 7:10 to 10:11 AM Chicago. ci.yml does not run on a push
 * to main, the laws check leaves main's own red out of a pull request's verdict
 * and reports it nowhere, and check-main-is-green waits six hours. This replays
 * that morning against scripts/ci/red-main-is-paged.mjs and its workflow.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import {
  ALERT_NAME,
  LAWS_PER_SHARD,
  MAX_SHARDS,
  SOURCES,
  combine,
  decide,
  judgeMain,
  lawsAtRisk,
  namesOf,
  seenFrom,
  shardsFor,
  shareOf,
} from '../scripts/ci/red-main-is-paged.mjs';
import { FLEET_TASK_ID } from '../scripts/ci/merge-window-watch.mjs';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const sources = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((file) =>
    /\.law\.test\.tsx?$/.test(file)
  );
const [GOOD, RED, FIXED] = ['a', 'b', 'c'].map((c) => c.repeat(40)) as [string, string, string];
const LAW = 'server/src/engine/aTrialArmAndShareAreFixedAndCapped.law.test.ts';
const OTHER = 'tests/a-button-keeps-its-label.law.test.ts';
const DROPPED =
  'supabase/migrations/20261223065841_horse_option_trial_refuses_the_own_history_read_option.sql';

describe('1. the laws a push can have broken', () => {
  const laws = [LAW, OTHER].map((path) => ({
    path,
    text: path === LAW ? read(LAW) : "read('src/components/Button.tsx')",
  }));
  const at = (changed: string[], sql = '') =>
    lawsAtRisk({ changed, laws, sqlOf: () => sql }) as string[];

  it('takes the law of December 23 from the migration alone: no pull request had to touch it', () => {
    expect(at([DROPPED], read(DROPPED))).toEqual([LAW]);
  });

  it('takes a law that changed, that imports a changed file, or that names its path', () => {
    expect(at([OTHER])).toEqual([OTHER]);
    expect(at(['server/src/engine/HorseOptionTrial.ts'])).toEqual([LAW]);
    expect(at(['src/components/Button.tsx'])).toEqual([OTHER]);
    expect(at(['docs/README.md', 'src/index.ts'])).toEqual([]);
  });

  it('a file name that names nothing selects nothing by itself', () => {
    expect(namesOf('src/pages/index.ts')).toEqual(['src/pages/index.ts']);
    expect(namesOf('src/HorseLogic.ts')).toContain('HorseLogic');
  });
});

describe('2. only what is main`s own and new counts', () => {
  const judge = (fails: Record<string, string[]>, laws = [LAW, OTHER]) => {
    let where = 'first';
    const runs: string[] = [];
    const verdict = judgeMain({
      main: RED,
      base: GOOD,
      laws,
      runLaws: (list: string[]) => {
        const seen = where;
        if (where === 'first') where = 'second';
        runs.push(seen);
        return list.filter((law) => (fails[seen] ?? []).includes(law));
      },
      checkout: () => (where = 'base'),
      existsAt: () => true,
    });
    return { ...verdict, runs };
  };

  it('a law that fails twice on main and passes on the last good main is red', () => {
    expect(judge({ first: [LAW], second: [LAW] }).failing).toEqual([LAW]);
  });

  it('a law that fails once, or that this job cannot run at all, is not', () => {
    expect(judge({ first: [LAW] })).toMatchObject({ failing: [], flaky: [LAW] });
    expect(judge({ first: [LAW], second: [LAW], base: [LAW] })).toMatchObject({
      failing: [],
      cannotRunHere: [LAW],
    });
  });

  it('a good main costs one run', () => {
    expect(judge({}).runs).toEqual(['first']);
  });
});

describe('3. one alert while main is red, and it ends when main is good', () => {
  const laws = (main: string, failing: string[]) =>
    seenFrom({ kind: 'laws', verdict: JSON.stringify({ main, base: GOOD, failing }) })!;
  const firing = (event_key: string) => ({
    event_key,
    status: 'firing',
    investigation_status: null,
  });

  it('fires to the fleet with the law, the range and the fix', () => {
    const fire = decide(laws(RED, [LAW]), undefined);
    expect(fire).toMatchObject({ action: 'fire', eventKey: `laws:${RED}` });
    expect(fire.payload).toMatchObject({
      target_task_id: FLEET_TASK_ID,
      failing_laws: [LAW],
      last_good_main: GOOD,
    });
    expect(ALERT_NAME).toBe('MainIsRed');
  });

  it('a later push that is still red keeps the same alert, and a good one resolves it', () => {
    const open = firing(`laws:${RED}`);
    expect(decide(laws(FIXED, [LAW]), open).eventKey).toBe(`laws:${RED}`);
    expect(decide(laws(FIXED, []), open)).toMatchObject({
      action: 'resolve',
      eventKey: `laws:${RED}:resolved`,
    });
    expect(decide(laws(FIXED, []), undefined).action).toBe('none');
    expect(
      decide(laws(FIXED, []), { ...open, investigation_status: 'verified_fixed' }).action
    ).toBe('none');
  });

  it('a failed scheduled run of ci.yml fires its own alert: the run of 8:13 AM told nobody', () => {
    const run = { id: '51353067763', head: RED, conclusion: 'failure' };
    const fire = decide(seenFrom({ kind: 'ci', run })!, undefined);
    expect(fire).toMatchObject({ action: 'fire', eventKey: 'ci:51353067763' });
    expect(fire.payload.fix).toContain('gh run view 51353067763');
    const good = seenFrom({ kind: 'ci', run: { ...run, id: '9', conclusion: 'success' } })!;
    expect(decide(good, firing('ci:51353067763')).action).toBe('resolve');
    expect(SOURCES.ci).not.toBe(SOURCES.laws);
  });

  it('an answer it cannot read is no answer', () => {
    for (const verdict of ['', 'null', '{}', JSON.stringify({ main: RED, failing: ['../x'] })])
      expect(seenFrom({ kind: 'laws', verdict })).toBeNull();
    const run = { id: '9', head: RED, conclusion: 'cancelled' };
    expect(seenFrom({ kind: 'ci', run })).toBeNull();
    expect(seenFrom({ kind: '' })).toBeNull();
  });
});

describe('4. the answer is always in reach (487 runs in a row gave none, December 28 to 31)', () => {
  const laws = Array.from({ length: 2574 }, (_, i) => `tests/law-${i}.law.test.ts`);
  const answer = (shard: number, shards: number, failing: string[] = [], main = RED) =>
    JSON.stringify({ main, base: GOOD, failing, shard, shards });

  it('an ordinary push takes one machine, and the range that never ended takes as many as it needs', () => {
    expect([0, 1, 26, LAWS_PER_SHARD].map(shardsFor)).toEqual([1, 1, 1, 1]);
    expect(shardsFor(LAWS_PER_SHARD + 1)).toBe(2);
    expect(laws.length / shardsFor(laws.length)).toBeLessThanOrEqual(LAWS_PER_SHARD);
    expect(shardsFor(1e6)).toBe(MAX_SHARDS);
  });

  it('every law there is fits: the range can grow no further than that', () => {
    const every = [...sources(join(ROOT, 'tests')), ...sources(join(ROOT, 'server/src'))];
    expect(every.length).toBeGreaterThan(2000);
    // Twice the ordinary share still ends inside the job's 40 minutes.
    expect(every.length / MAX_SHARDS).toBeLessThanOrEqual(2 * LAWS_PER_SHARD);
  });

  it('every law is in exactly one share', () => {
    const shards = shardsFor(laws.length);
    const dealt = Array.from({ length: shards }, (_, i) => shareOf(laws, i + 1, shards)).flat();
    expect(dealt.sort()).toEqual([...laws].sort());
    for (const bad of [0, 3, NaN]) expect(() => shareOf(laws, bad, 2)).toThrow();
  });

  it('one answer is every share`s answer, and a missing share is no answer', () => {
    expect(combine([answer(2, 2, [LAW]), answer(1, 2)], 2)).toEqual({
      main: RED,
      base: GOOD,
      failing: [LAW],
    });
    for (const shares of [
      [],
      [answer(1, 2)],
      [answer(1, 2), answer(1, 2)],
      [answer(1, 2), answer(2, 2, [], FIXED)],
      [answer(1, 2), 'not json'],
      [answer(1, 3), answer(2, 3)],
    ])
      expect(combine(shares, 2)).toBeNull();
    expect(combine([], NaN)).toBeNull();
    expect(seenFrom({ kind: 'laws', verdict: JSON.stringify(null) })).toBeNull();
  });
});

describe('5. the workflow', () => {
  const wf = parse(read('.github/workflows/a-red-main-is-paged.yml'));
  const { base, plan, laws, page } = wf.jobs;

  it('runs on every push to main and on the end of ci.yml, never on a timer', () => {
    expect(Object.keys(wf.on)).toEqual(['push', 'workflow_run']);
    expect(wf.on.push).toEqual({ branches: ['main'] });
    expect(wf.on.workflow_run.workflows).toEqual([parse(read('.github/workflows/ci.yml')).name]);
    expect(wf.concurrency['cancel-in-progress']).toBe(false);
  });

  it('the job that runs the laws holds no secret, and only the page job reads the database', () => {
    expect(JSON.stringify(laws)).not.toMatch(/secrets\.|github\.token/);
    expect(laws.environment).toBeUndefined();
    expect(laws.permissions).toEqual({ contents: 'read' });
    expect(JSON.stringify(base)).not.toContain('secrets.');
    for (const job of [base, plan, laws, page])
      expect(job.steps[0].with['persist-credentials']).toBe(false);
    expect(page.environment).toBe('ci-main');
    expect(page.steps.at(-1).env.DATABASE_URL).toBe('${{ secrets.DATABASE_URL }}');
  });

  it('splits the laws, and one share that ends without an answer never cancels or replaces another', () => {
    expect(laws.strategy).toEqual({
      'fail-fast': false,
      matrix: { shard: '${{ fromJSON(needs.plan.outputs.list) }}' },
    });
    const step = (
      job: { steps: { uses?: string; with?: Record<string, unknown> }[] },
      use: string
    ) => job.steps.find(({ uses }) => uses?.startsWith(use))!.with!;
    expect(step(laws, 'actions/upload-artifact@')).toMatchObject({
      name: 'red-main-verdict-${{ matrix.shard }}',
      'if-no-files-found': 'error',
    });
    expect(step(page, 'actions/download-artifact@').pattern).toBe('red-main-verdict-*');
    expect(page.steps.at(-1).env.SHARDS).toBe('${{ needs.plan.outputs.shards }}');
    expect(page.if).toContain("needs.laws.result == 'success'");
  });

  it('asks this workflow`s own last good run, by the file name it has', () => {
    expect(read('scripts/ci/red-main-is-paged.mjs')).toContain(
      'workflows/a-red-main-is-paged.yml/runs?branch=main&event=push&status=success'
    );
  });
});
