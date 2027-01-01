/**
 * LAW: a pull request run that can no longer pass ends at once, can be re-run,
 * and still reports red; and no fetch can hold a job open.
 *
 * Until 2026-12-25 a run whose compilation failed after ninety seconds kept 40
 * to 60 other jobs going (median 23 more minutes and 249 machine minutes over
 * 39 such runs), and GitHub does not re-run a failed job while its run is still
 * going. One accounting shard also sat 39 minutes in a `git fetch` that had
 * received nothing (run 51824541460).
 *
 * Pinned here: each early required job has one job that cancels THIS run, and
 * only when that job failed; the write token never meets pull request code; no
 * other place in ci.yml cancels a run; every required check refuses a cancelled
 * or skipped suite; every checkout has a time limit and gives up on a silent
 * connection.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { checkName, admission } from './helpers/ciShards';
import { checkedOutOnce } from './support/checkoutTwice';

const ROOT = resolve(__dirname, '..');
const source = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const ci = parse(source);
const jobs = ci.jobs as Record<string, any>;
const oneLine = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ');

/** The jobs that stop the run when they fail, and the required check each one feeds. */
const EARLY: Record<string, string> = {
  typecheck_compile: 'typecheck',
  credential_gate: 'typecheck',
  typecheck_chip_journal: 'typecheck',
  typecheck_fleet_throughput: 'typecheck',
  fixture_native: 'typecheck',
  unit_shards: 'unit',
  build: 'build_gate',
};
const stops = Object.entries(jobs).filter(([name]) => name.startsWith('stop_on_'));
const watched = (job: any) => (job.needs as string[]).filter((name) => name !== 'changes');

const event = (over: Record<string, unknown> = {}) => ({
  event_name: 'pull_request',
  repository: 'o/r',
  event: { schedule: '', pull_request: { head: { repo: { full_name: 'o/r' } } } },
  ...over,
});
const admits = (job: any, needs: Record<string, any>, github = event(), runCancelled = false) =>
  new Function(
    'needs',
    'github',
    'cancelled',
    'always',
    `return Boolean(${oneLine(job.if).replace(/needs\.([\w-]+)/g, 'needs["$1"]')});`
  )(
    needs,
    github,
    () => runCancelled,
    () => true
  );

describe('a failed required job ends its run', () => {
  it('one stop for each early required job, and that job feeds a required check', () => {
    expect(stops.map(([, job]) => watched(job)).sort()).toEqual(
      Object.keys(EARLY)
        .map((name) => [name])
        .sort()
    );
    for (const [name, gate] of Object.entries(EARLY)) {
      expect(jobs[gate].needs, name).toContain(name);
      expect(oneLine(jobs[gate].if), gate).toMatch(/^always\(\)/);
    }
  });

  it('acts on a failure of its own job and on nothing else', () => {
    for (const [id, job] of stops) {
      const [source] = watched(job);
      const needs = (result: string, changes = 'success') => ({
        changes: { result: changes, outputs: {} },
        [source]: { result },
      });
      expect(admits(job, needs('failure')), id).toBe(true);
      for (const result of ['success', 'skipped', 'cancelled'])
        expect(admits(job, needs(result)), `${id} ${result}`).toBe(false);
      expect(admits(job, needs('failure', 'failure')), `${id}: jobs not admitted yet`).toBe(false);
      expect(admits(job, needs('failure'), event(), true), `${id}: already cancelled`).toBe(false);
      for (const event_name of ['schedule', 'merge_group'])
        expect(admits(job, needs('failure'), event({ event_name })), event_name).toBe(false);
      const fork = event({ event: { pull_request: { head: { repo: { full_name: 'f/r' } } } } });
      expect(admits(job, needs('failure'), fork), `${id} from a fork`).toBe(false);
    }
  });

  it('cancels this run and no other, with a token that meets no pull request code', () => {
    const bodies = new Set<string>();
    for (const [id, job] of stops) {
      expect(job.permissions, id).toEqual({ actions: 'write' });
      expect(job.steps, id).toHaveLength(1);
      const [step] = job.steps;
      expect(step.uses, id).toBeUndefined();
      expect(Object.keys(step.env).sort(), id).toEqual(['FAILED_JOB', 'GH_TOKEN']);
      expect(step.env.GH_TOKEN, id).toBe('${{ github.token }}');
      expect(step.run, id).not.toContain('${{');
      expect(JSON.stringify(job), id).not.toContain('secrets.');
      const named = checkName(jobs[watched(job)[0]].name).replace(/ shard .*$/, '');
      expect(step.env.FAILED_JOB, id).toBe(named);
      bodies.add(step.run);
    }
    expect(bodies.size).toBe(1);
    const cancels = source
      .split('\n')
      .filter(
        (line) => !line.trim().startsWith('#') && /\/(?:force-)?cancel\b|run cancel/.test(line)
      );
    expect(cancels).toHaveLength(stops.length);
    const writers = Object.entries(jobs)
      .filter(([, job]) => job.permissions?.actions === 'write')
      .map(([name]) => name);
    expect(writers.sort()).toEqual(['retire_superseded', ...stops.map(([id]) => id)].sort());

    // The command itself: one POST, to the run it is part of.
    const dir = mkdtempSync(join(tmpdir(), 'stop-run-'));
    try {
      const calls = join(dir, 'calls');
      const run = (exit: number) => {
        writeFileSync(join(dir, 'gh'), `#!/bin/sh\necho "$@" >> "${calls}"\nexit ${exit}\n`);
        chmodSync(join(dir, 'gh'), 0o755);
        return spawnSync('bash', ['-e', '-c', [...bodies][0]], {
          encoding: 'utf8',
          env: {
            PATH: `${dir}:${process.env.PATH}`,
            GITHUB_REPOSITORY: 'o/r',
            GITHUB_RUN_ID: '42',
            FAILED_JOB: 'x',
          },
        });
      };
      expect(run(0).status).toBe(0);
      expect(readFileSync(calls, 'utf8')).toBe(
        'api --method POST repos/o/r/actions/runs/42/cancel\n'
      );
      const refused = run(1);
      expect(refused.status).toBe(0);
      expect(refused.stdout).toContain('::warning title=RUN NOT ENDED::');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('nothing but a reporting check outlives the cancellation', () => {
    // A job on always() ignores the cancellation of its run. Only short checks may.
    for (const [id, job] of Object.entries(jobs)) {
      if (!oneLine(job.if).includes('always()')) continue;
      // Judged without the room a second checkout needs.
      expect(checkedOutOnce(ci).jobs[id]['timeout-minutes'], id).toBeLessThanOrEqual(5);
    }
    for (const id of [
      'build',
      'unit_shards',
      'accounting_postgres',
      'server_shards',
      'css-beats-e2e',
    ])
      expect(oneLine(jobs[id].if), id).toMatch(/^!cancelled\(\) && /);
  });
});

describe('an ended run is still red', () => {
  const verdict = (script: string, env: Record<string, string>) =>
    spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH!, ...env },
    }).status;

  it('Production Build reads the client build, and still reports when no client file changed', () => {
    expect(checkName(jobs.build_gate.name)).toBe('Production Build');
    expect(jobs.build_gate.needs).toEqual(['changes', 'build']);
    // It stands aside only when the build of a simple change answered under this very name
    // (tests/a-simple-change-waits-for-few-machines.law.test.ts). When `src == 'false'`, a
    // skipped job with a `${{ ... }}` name would publish the raw unread expression instead of
    // `Production Build`, so `build_gate` stays admitted just like `unit`.
    const aside =
      " && !(needs.changes.result == 'success' && needs.changes.outputs.tier == 'simple' && " +
      "(needs.build.result == 'success' || needs.build.result == 'failure'))";
    expect(oneLine(jobs.build_gate.if)).toContain(aside);
    expect(admission(jobs.build_gate.if).replace('always() && ', '').replace(aside, '')).toBe(
      "(github.event_name == 'pull_request' || github.event_name == 'merge_group') && " +
        "needs.changes.outputs.head_current != 'false'"
    );
    const [step] = jobs.build_gate.steps;
    expect(step.env.BUILD_RESULT).toBe('${{ needs.build.result }}');
    expect(step.env.CHANGES_RESULT).toBe('${{ needs.changes.result }}');
    expect(step.env.SRC_CHANGED).toBe('${{ needs.changes.outputs.src }}');
    expect(verdict(step.run, { BUILD_RESULT: 'success' })).toBe(0);
    expect(
      verdict(step.run, {
        BUILD_RESULT: 'skipped',
        CHANGES_RESULT: 'success',
        SRC_CHANGED: 'false',
      })
    ).toBe(0);
    for (const BUILD_RESULT of ['failure', 'cancelled', 'skipped', ''])
      expect(
        verdict(step.run, { BUILD_RESULT, CHANGES_RESULT: 'success', SRC_CHANGED: 'true' }),
        BUILD_RESULT
      ).toBe(1);
    expect(
      verdict(step.run, {
        BUILD_RESULT: 'skipped',
        CHANGES_RESULT: 'failure',
        SRC_CHANGED: 'false',
      })
    ).toBe(1);
  });

  it('the browser and client suites refuse a cancelled suite', () => {
    const [browser] = jobs['css-beats-gate'].steps;
    const both = {
      BEATS_RESULT: 'success',
      COMPONENTS_RESULT: 'success',
      PLAYFIELD_RESULT: 'success',
    };
    expect(verdict(browser.run, both)).toBe(0);
    for (const result of ['cancelled', 'skipped'])
      expect(verdict(browser.run, { ...both, BEATS_RESULT: result }), result).toBe(1);
    const unit = jobs.unit.steps[0].run
      .replace('${{ needs.unit_shards.result }}', 'cancelled')
      .replace(/\$\{\{[^}]*\}\}/g, 'x');
    expect(verdict(unit, { GITHUB_STEP_SUMMARY: '/dev/null' })).toBe(1);
  });
});

describe('a checkout cannot hold a job open', () => {
  it('every checkout has its own time limit', () => {
    const checkouts = Object.entries(jobs).flatMap(([id, job]) =>
      (job.steps ?? [])
        .filter((step: any) => String(step.uses ?? '').startsWith('actions/checkout@'))
        .map((step: any) => [id, step['timeout-minutes']])
    );
    expect(checkouts.length).toBeGreaterThan(20);
    for (const [id, limit] of checkouts) {
      // Three minutes, then a second step of five (2026-12-26). The slowest of
      // 1,998 good checkouts took 111 seconds, but for one of 304.
      expect([3, 5], id).toContain(limit);
    }
  });

  it('git gives up on a silent connection soon enough for the checkout to ask again', () => {
    expect(ci.env).toEqual({ GIT_HTTP_LOW_SPEED_LIMIT: '1024', GIT_HTTP_LOW_SPEED_TIME: '120' });
  });
});
