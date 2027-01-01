/**
 * LAW: a simple change asks for few machines, never one after another only to repeat an answer; and every required
 * check still tells the truth (2026-12-31).
 *
 * #15365, #15357 and #15333 changed a few files a player sees. Their checks were 11 to 13 minutes of work in 12 jobs
 * and took 33 to 37 minutes: the one machine of tests waited 16 to 19 minutes in a queue made for engine shards, and
 * then three jobs of one second each waited in turn to say what had already been said.
 *
 * The jobs are read from ci.yml and its conditions are run, for every way a run can go. What must hold in each:
 * exactly one job answers under each required name, or GitHub was told the check is not due; a suite that failed, was
 * cancelled, was skipped or never started is never a pass.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { checkName } from './helpers/ciShards';

const ROOT = resolve(__dirname, '..');
const { jobs } = parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
  jobs: Record<string, any>;
};
type Result = 'success' | 'failure' | 'cancelled' | 'skipped';
type Needs = Record<string, { result: Result; outputs: Record<string, string> }>;

const UNIT = 'Client Unit Tests (vitest)';
const BUILD = 'Production Build';
const SERVER = 'Server Engine (typecheck + tests)';
const BROWSER = 'CSS Beat E2E (multi-table + animations)';
const TYPES = 'TypeScript Check';

/** A GitHub expression, run as JavaScript: the operators mean the same for the strings used here. */
const run = (text: string, needs: Needs, cancelled: boolean, matrix: unknown = {}) =>
  new Function(
    'needs',
    'github',
    'cancelled',
    'always',
    'format',
    'matrix',
    'strategy',
    `return ${text.replace(/\bneeds\.([\w-]+)/g, 'needs["$1"]').replace('strategy.job-total', "strategy['job-total']")}`
  )(
    needs,
    {
      event_name: 'pull_request',
      repository: 'o/r',
      event: { schedule: '', pull_request: { number: 1, head: { repo: { full_name: 'o/r' } } } },
    },
    () => cancelled,
    () => true,
    (pattern: string, ...values: unknown[]) =>
      pattern.replace(/\{(\d)\}/g, (_, i) => String(values[+i])),
    matrix,
    { 'job-total': 1 }
  );
const oneLine = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ');

interface Go {
  outputs?: Record<string, string>;
  changes?: Result;
  /** How a job that starts ends; success unless said. */
  ends?: Record<string, Result>;
  /** The run is cancelled when `changes` has ended: before a matrix starts, or while its machines run. */
  cancelled?: 'before' | 'during';
}
/** Every job of one pull request run: its result, the name GitHub shows, and how many machines were waited for in turn. */
function go({ outputs = {}, changes = 'success', ends = {}, cancelled }: Go) {
  const done: Record<string, { result: Result; name: string; turns: number; machine: boolean }> =
    {};
  const needsOf = (job: any): string[] => [job.needs ?? []].flat();
  const settle = (id: string): void => {
    if (done[id]) return;
    const job = jobs[id];
    needsOf(job).forEach(settle);
    const before = needsOf(job).map((name) => done[name]);
    const turns = Math.max(0, ...before.map((one) => one.turns));
    const needs = Object.fromEntries(
      needsOf(job).map((name) => [
        name,
        { result: done[name].result, outputs: name === 'changes' ? outputs : {} },
      ])
    ) as Needs;
    const text = oneLine(job.if);
    const gate = /always\(\)/.test(text);
    // Without a status function GitHub adds success().
    const own =
      /always\(\)|cancelled\(\)/.test(text) || before.every((b) => b.result === 'success');
    const stopped = cancelled !== undefined && id !== 'changes';
    const admitted =
      own && Boolean(text ? run(text, needs, cancelled === 'before' && stopped) : true);
    // A matrix job that never started keeps its name unread (204 runs of December 31, 789 such jobs).
    const unread = () => String(job.name);
    if (!admitted) {
      done[id] = { result: 'skipped', name: unread(), turns, machine: false };
      return;
    }
    const name = String(job.name).replace(/\$\{\{ (.*?) \}\}/g, (_, expression) =>
      String(run(expression, needs, false, { shard: 1, machine: 1 }))
    );
    let result: Result = id === 'changes' ? changes : (ends[id] ?? 'success');
    if (cancelled === 'during' && stopped && !gate) result = 'cancelled';
    done[id] = { result, name, turns: turns + 1, machine: true };
  };
  Object.keys(jobs).forEach(settle);
  return done;
}
const PICTURE = {
  src: 'true',
  tests: 'true',
  server: 'false',
  engine: 'false',
  native_image: 'false',
  listed_client_only: 'false',
  fixture: 'false',
  tier: 'simple',
  browser_tier: 'simple',
  playfield: 'false',
  component_shards: '[]',
  head_current: 'true',
  draft: 'false',
};
const FULL = {
  ...PICTURE,
  tier: 'full',
  browser_tier: 'full',
  component_shards: '[1,2]',
  server: 'true',
  engine: 'true',
};
type Run = ReturnType<typeof go>;
const machines = (all: Run) => Object.keys(all).filter((id) => all[id].machine);
const named = (all: Run, name: string) => Object.keys(all).filter((id) => all[id].name === name);

/** What the step that decides says, given what the jobs before it said. */
function verdict(id: string, needs: Record<string, Result>, outputs: Record<string, string>) {
  const step = jobs[id].steps.find((s: any) => s.run && !String(s.if ?? '').includes('draft'));
  const all = Object.fromEntries(
    [jobs[id].needs]
      .flat()
      .map((name: string) => [
        name,
        { result: needs[name] ?? 'success', outputs: name === 'changes' ? outputs : {} },
      ])
  ) as Needs;
  const fill = (text: string) =>
    text.replace(/\$\{\{ (.*?) \}\}/g, (_, expression) => String(run(expression, all, false)));
  const env = Object.fromEntries(
    Object.entries(step.env ?? {}).map(([key, value]) => [key, fill(String(value))])
  );
  return spawnSync('bash', ['-e', '-c', fill(step.run)], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH!, GITHUB_STEP_SUMMARY: '/dev/null', ...env },
  }).status;
}

describe('a simple change', () => {
  it('starts nine machines, and no required check waits for more than two in a row', () => {
    const all = go({ outputs: PICTURE });
    expect(machines(all).sort()).toEqual(
      [
        'build',
        'changes',
        'credential_gate',
        'css-beats-gate',
        'retire_superseded',
        'server',
        'typecheck',
        'typecheck_compile',
        'unit_shards',
      ].sort()
    );
    for (const id of machines(all)) expect(all[id].turns, id).toBeLessThanOrEqual(2);
    expect(all.unit_shards.name).toBe(UNIT);
    expect(all.build.name).toBe(BUILD);
  });

  it('never queues for a heavy slot: heavy-slots.mjs gives none to a run of three shards or fewer', async () => {
    const { FEW, dueShards, heavySlots } = await import('../scripts/ci/heavy-slots.mjs');
    const due = dueShards({ ...PICTURE, unit_shards: '[1]' });
    expect(Object.values(due).flat()).toHaveLength(1);
    expect(heavySlots({ waited: 9999, runNumber: 1, due })).toBeNull();
    expect(FEW).toBe(3);
  });

  it('runs the tests and the build of every other change, by the same steps', () => {
    // One definition of each. A second copy of the steps would drift from the first.
    const ran = Object.entries(jobs).flatMap(([id, job]) =>
      (job.steps ?? []).map((step: any) => [id, String(step.run ?? '')])
    );
    expect(
      ran.filter(([, text]) => text.includes('ui-test-selection.mjs unit')).map(([id]) => id)
    ).toEqual(['unit_shards']);
    const budgets = ran.filter(([, text]) => text.includes('bundle-size.mjs')).map(([id]) => id);
    expect(budgets).toEqual(['build']);
    const step = jobs.build.steps.find((s: any) => s.run === 'node scripts/ci/bundle-size.mjs');
    expect(oneLine(step.if)).not.toContain('tier');
  });
});

describe('a required name', () => {
  const answers = (id: string) => [
    ['tests', { [id]: 'success' }],
    ['tests fail', { [id]: 'failure' }],
    ['tests cancelled', { [id]: 'cancelled' }],
  ];
  it.each([
    ['unit_shards', 'unit', UNIT],
    ['build', 'build_gate', BUILD],
  ])('of a simple change: %s, or else %s, and never both ways', (work, gate, name) => {
    for (const [, ends] of answers(work) as Array<[string, Record<string, Result>]>)
      for (const cancelled of [undefined, 'before', 'during'] as const) {
        const all = go({ outputs: PICTURE, ends, cancelled });
        const who = named(all, name);
        const label = JSON.stringify({ ends, cancelled });
        // Somebody always answers, and nobody who was skipped has the name.
        expect(who.length, label).toBeGreaterThan(0);
        for (const id of who) expect(all[id].result, `${label} ${id}`).not.toBe('skipped');
        const good = all[work].result === 'success';
        if (good) expect(who, label).toEqual([work]);
        else if (who.includes(gate))
          expect(verdict(gate, { [work]: all[work].result }, PICTURE), label).toBe(1);
        else expect(all[work].result, label).toBe('failure');
      }
  });

  it('is the gate for every other change, including non-client changes, and for one that could not be read', () => {
    const NON_CLIENT = {
      ...FULL,
      src: 'false',
      tests: 'false',
      browser_tier: 'none',
      component_shards: '[]',
    };
    for (const outputs of [FULL, NON_CLIENT, {}]) {
      const all = go({
        outputs,
        changes: outputs === FULL || outputs === NON_CLIENT ? 'success' : 'failure',
      });
      expect(named(all, UNIT)).toEqual(['unit']);
      expect(named(all, BUILD)).toEqual(['build_gate']);
      expect(named(all, SERVER)).toEqual(['server']);
      expect(named(all, BROWSER)).toEqual(['css-beats-gate']);
      for (const id of ['unit', 'build_gate', 'server']) expect(all[id].machine, id).toBe(true);
    }
    expect(verdict('unit', { unit_shards: 'skipped' }, NON_CLIENT)).toBe(0);
    expect(verdict('build_gate', { build: 'skipped' }, NON_CLIENT)).toBe(0);
    for (const result of ['failure', 'cancelled', 'skipped'] as const) {
      expect(verdict('unit', { unit_shards: result }, FULL)).toBe(1);
      expect(verdict('build_gate', { build: result }, FULL)).toBe(1);
    }
  });

  it('of a draft is red, simple or not', () => {
    for (const outputs of [PICTURE, FULL]) {
      const all = go({ outputs: { ...outputs, draft: 'true' } });
      expect(named(all, UNIT)).toEqual(['unit']);
      expect(named(all, BUILD)).toEqual(['build_gate']);
      expect(verdict('unit', { unit_shards: all.unit_shards.result }, outputs)).toBe(1);
      expect(verdict('build_gate', { build: all.build.result }, outputs)).toBe(1);
    }
  });

  it('is judged for a change that was not read, whatever its answers say', () => {
    for (const changes of ['failure', 'cancelled', 'skipped'] as const) {
      const all = go({ outputs: PICTURE, changes });
      for (const id of ['unit', 'server', 'build_gate', 'css-beats-gate', 'typecheck'])
        expect(all[id].machine, `${id} ${changes}`).toBe(true);
    }
  });

  it('is one text in the workflow for each job that can carry it', () => {
    for (const name of [SERVER, BROWSER, TYPES])
      expect(Object.values(jobs).filter((job) => checkName(job.name ?? '') === name)).toHaveLength(
        1
      );
    // GitHub shows the text of a matrix job that never started as it stands.
    for (const id of ['unit_shards', 'build']) {
      expect(jobs[id].strategy.matrix, id).toBeTruthy();
      expect(jobs[id].name, id).toMatch(/^\$\{\{ .*matrix\..* \}\}$/);
    }
    expect(jobs.build.strategy.matrix).toEqual({ machine: [1] });
  });
});

describe('the report at the end', () => {
  it('is left out only for a simple change whose suites passed', () => {
    expect(go({ outputs: PICTURE }).verdict.machine).toBe(false);
    expect(go({ outputs: FULL }).verdict.machine).toBe(true);
    for (const ends of [
      { unit_shards: 'failure' },
      { typecheck: 'failure' },
      { unit_shards: 'cancelled' },
    ] as Array<Record<string, Result>>)
      expect(go({ outputs: PICTURE, ends }).verdict.machine, JSON.stringify(ends)).toBe(true);
    expect(go({ outputs: PICTURE, changes: 'failure' }).verdict.machine).toBe(true);
  });
});

describe('a change that cannot pass hears of it early', () => {
  const steps: any[] = jobs.typecheck_compile.steps;
  const at = (start: string) => {
    const found = steps.findIndex((step) => String(step.name).startsWith(start));
    expect(found, start).toBeGreaterThan(-1);
    return found;
  };

  it('what judges the change runs before the long part: the compiler and the proofs of our own tools', () => {
    // On December 31 the 25 pull requests refused here heard of it 7 to 13 minutes in, with 40 jobs running.
    const long = Math.min(
      ...[
        'TypeScript Check',
        'Engine promises are never dropped',
        'Heavy-job queue serializes',
        'UI selection proves',
        'Actual client runtime retention',
        'Evaluate real SLO',
        'Phase14 publication',
        'Native fixture gate rejects',
      ].map(at)
    );
    const judges = steps.filter((step) =>
      /^(?:Supabase Invariants|Invariant guards|Every source pin|The changed client files|Every changed picture|Bus Wiring|Route Targets|Rake Config|Nothing here may deploy|No bare stubs|Every action is pinned)/.test(
        String(step.name)
      )
    );
    expect(judges.length).toBeGreaterThan(20);
    for (const step of judges) expect(steps.indexOf(step), step.name).toBeLessThan(long);
    expect(steps.at(-1).name).toBe('sensitive-paths-reviewed');
  });

  it('it restores a node_modules somebody saves on main, and saves none itself', () => {
    // Its own key was never saved on main, where it does not run: 62 seconds of installing in every pull request.
    const daily = Object.values(jobs).filter((job) => /schedule/.test(oneLine(job.if)));
    const saved = daily.flatMap((job) =>
      (job.steps ?? [])
        .filter((step: any) => /^actions\/cache@/.test(String(step.uses)))
        .map((step: any) => `${step.with.path} ${step.with.key}`)
    );
    for (const id of [
      'typecheck_compile',
      'typecheck_chip_journal',
      'typecheck_fleet_throughput',
    ]) {
      const trees = jobs[id].steps.filter((step: any) =>
        /node_modules$/.test(step.with?.path ?? '')
      );
      expect(trees.length, id).toBeGreaterThan(0);
      for (const step of trees) {
        expect(step.uses, id).toMatch(/^actions\/cache\/restore@/);
        expect(saved, id).toContain(`${step.with.path} ${step.with.key}`);
      }
    }
  });
});
